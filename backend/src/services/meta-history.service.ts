import { logger } from "../config/logger.js";
import { prisma } from "../config/prisma.js";
import { fetchImapHistory, usesAppPassword } from "../integrations/email-imap.js";
import { graphGet, LEAD_FIELDS, toInboundLead } from "../integrations/meta.js";
import type { InboundMessage } from "../integrations/types.js";
import { ApiError } from "../utils/errors.js";
import { applyLeadPlacement, createLeadsForImportedChats, getCredentials, importFormLeadEmail, isConnected, processInboundLead, storeHistoricalMessage } from "./integration.service.js";

/**
 * Backfills earlier Facebook Messenger / Instagram Direct conversations of the connected Page through the
 * Conversations API. Meta returns full details only for the ~20 most recent messages of each conversation.
 * Imported chats are stored like WhatsApp history: no new leads, unread counts or notifications; the thread
 * is filed as resolved and reopens (and gets a lead) when the person writes again.
 */
export type MetaChannel = "FACEBOOK" | "INSTAGRAM";
export type HistoryChannel = MetaChannel | "GMAIL";

const MAX_PAGES = 40; // 40 × 25 = up to 1,000 conversations per run
export const MESSAGE_FIELDS = "id,created_time,from,to,message,attachments{mime_type,name,image_data{url},video_data{url},file_url}";
const PLACEHOLDER = /^(Facebook|Instagram) user \w{1,4}$/;

const running = new Set<HistoryChannel | "FACEBOOK_LEADS">();

/** Whether an import of old data is reading this channel now. */
export const importRunning = (channel: HistoryChannel) => running.has(channel) || (channel === "FACEBOOK" && running.has("FACEBOOK_LEADS"));

export async function contextFor(channel: MetaChannel) {
  if (!(await isConnected(channel))) throw ApiError.badRequest(`Connect ${channel === "FACEBOOK" ? "Facebook" : "Instagram"} first`);
  if (channel === "FACEBOOK") {
    const { creds } = await getCredentials("FACEBOOK");
    return { token: creds.pageAccessToken, pageId: String(creds.pageId), businessId: String(creds.pageId) };
  }
  const [{ creds: instagram }, { creds: facebook }] = await Promise.all([
    getCredentials("INSTAGRAM"),
    getCredentials("FACEBOOK"),
  ]);
  if (!facebook.pageId || !facebook.pageAccessToken) {
    throw ApiError.badRequest("Connect the Facebook Page linked to this Instagram account before importing Instagram chats");
  }
  const page = await graphGet(`${encodeURIComponent(facebook.pageId)}?fields=instagram_business_account`, facebook.pageAccessToken);
  if (String(page.instagram_business_account?.id ?? "") !== String(instagram.accountId)) {
    throw ApiError.badRequest("The connected Facebook Page is not linked to this Instagram professional account");
  }
  return {
    token: facebook.pageAccessToken,
    pageId: String(facebook.pageId),
    businessId: String(instagram.accountId),
  };
}

export type MetaHistoryContext = Awaited<ReturnType<typeof contextFor>>;

/** The person on the other side of a Conversations API chat. */
export function participantOf(channel: MetaChannel, conv: any, businessId: string) {
  const p = (conv.participants?.data ?? []).find((x: any) => String(x.id) !== businessId);
  if (!p?.id) return null;
  const label = channel === "FACEBOOK" ? "Facebook" : "Instagram";
  return { id: String(p.id), name: String(p.name || (p.username ? `@${p.username}` : `${label} user ${String(p.id).slice(-4)}`)) };
}

export function toMessage(channel: MetaChannel, m: any, customer: { id: string; name: string }, businessId: string): InboundMessage | null {
  if (!m?.id) return null;
  const fromId = String(m.from?.id ?? "");
  const attachments = (m.attachments?.data ?? []).map((a: any) => ({
    name: a.name ?? (a.image_data ? "image" : a.video_data ? "video" : "attachment"),
    mimeType: a.mime_type,
    url: a.image_data?.url ?? a.video_data?.url ?? a.file_url,
  }));
  const text = typeof m.message === "string" ? m.message : "";
  if (!text && !attachments.length) return null;
  return {
    channel,
    direction: fromId === businessId ? "OUTBOUND" : "INBOUND",
    externalEventId: String(m.id),
    threadId: customer.id,
    contactName: customer.name,
    contactHandle: customer.id,
    facebookPsid: channel === "FACEBOOK" ? customer.id : undefined,
    body: text || `[${attachments[0].name}]`,
    kind: attachments.length && !text ? "MEDIA" : "TEXT",
    attachments: attachments.length ? attachments : undefined,
    timestamp: m.created_time ? new Date(m.created_time) : new Date(),
    historical: true,
  };
}

/** Replaces "Facebook user 1234"-style names (webhooks carry no name) with the real profile name. */
async function fixContactName(channel: MetaChannel, threadId: string, name: string) {
  const conv = await prisma.conversation.findUnique({ where: { channel_externalThreadId: { channel, externalThreadId: threadId } }, select: { id: true, contactName: true, patientId: true } });
  if (!conv || !PLACEHOLDER.test(conv.contactName ?? "")) return;
  await prisma.conversation.update({ where: { id: conv.id }, data: { contactName: name } });
  if (conv.patientId) await prisma.patient.updateMany({ where: { id: conv.patientId, fullName: { startsWith: channel === "FACEBOOK" ? "Facebook user " : "Instagram user " } }, data: { fullName: name } });
}

// Messenger keeps chats in folders; the default list is only "inbox". Instagram has no such folders: Meta ignores
// the parameter or rejects it, and either way the run carries on (conversations are de-duplicated by id).
const FOLDERS: Record<MetaChannel, (string | undefined)[]> = {
  FACEBOOK: [undefined, "other", "page_done", "pending"],
  INSTAGRAM: [undefined, "pending", "other"],
};
const MAX_MESSAGE_PAGES = 10; // older messages: Meta gives details only for the ~20 most recent of a chat
const RAW_SAMPLE_CHARS = 4000;

/** A Graph response for the log, cut to size. Access tokens are never part of a response body. */
const rawSample = (v: unknown) => {
  const s = JSON.stringify(v);
  return s.length > RAW_SAMPLE_CHARS ? `${s.slice(0, RAW_SAMPLE_CHARS)}…(+${s.length - RAW_SAMPLE_CHARS} chars)` : s;
};

async function runImport(channel: MetaChannel, logId: string, context?: MetaHistoryContext) {
  const { token, pageId, businessId } = context ?? await contextFor(channel);
  const platform = channel === "FACEBOOK" ? "messenger" : "instagram";
  const label = channel === "FACEBOOK" ? "Facebook" : "Instagram";
  const seenConversations = new Set<string>();
  const warnings: string[] = [];
  const raw: { request: string; response: string }[] = [];
  let conversations = 0;
  let stored = 0;
  let upgraded = 0; // stored earlier as "[image]" while Meta withheld the text; text now filled in
  let seen = 0; // messages Meta listed
  let withoutContent = 0; // listed without text/attachments (Meta withholds details, e.g. Standard Access)
  let graphPages = 0;
  const progress = () => prisma.integrationLog.update({ where: { id: logId }, data: { payload: { conversations, messages: stored, seen, withoutContent, inProgress: true } } });

  const fetchPage = async (path: string) => {
    const res = await graphGet(path, token);
    graphPages++;
    const sample = rawSample(res);
    logger.info({ channel, request: path.replace(/access_token=[^&]+/g, "access_token=…"), conversations: res?.data?.length ?? 0, hasNext: !!res?.paging?.next, raw: sample }, "Meta history import: Graph response");
    if (raw.length < 3) raw.push({ request: path, response: sample });
    return res;
  };

  for (const folder of FOLDERS[channel]) {
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const query = new URLSearchParams({ platform, limit: "25", fields: `participants,updated_time,messages.limit(20){${MESSAGE_FIELDS}}` });
      if (folder) query.set("folder", folder);
      if (after) query.set("after", after);
      let res: any;
      try {
        res = await fetchPage(`${encodeURIComponent(pageId)}/conversations?${query}`);
      } catch (e) {
        if (!folder) throw e; // the main list must work
        logger.warn({ channel, folder, error: (e as Error).message }, "Meta history import: folder not readable");
        warnings.push(`The "${folder}" folder could not be read: ${(e as Error).message.slice(0, 200)}`);
        break;
      }
      for (const conv of res?.data ?? []) {
        if (conv.id && seenConversations.has(String(conv.id))) continue;
        if (conv.id) seenConversations.add(String(conv.id));
        const customer = participantOf(channel, conv, businessId);
        if (!customer) continue;
        conversations++;
        // Every page of the chat's messages (newest first from Meta), then stored oldest first.
        const list: any[] = [...(conv.messages?.data ?? [])];
        let next: string | undefined = conv.messages?.paging?.next ? conv.messages?.paging?.cursors?.after : undefined;
        for (let mp = 0; next && conv.id && mp < MAX_MESSAGE_PAGES; mp++) {
          try {
            const more = await fetchPage(`${encodeURIComponent(String(conv.id))}/messages?${new URLSearchParams({ fields: MESSAGE_FIELDS, limit: "25", after: next })}`);
            list.push(...(more?.data ?? []));
            next = more?.paging?.next ? more?.paging?.cursors?.after : undefined;
          } catch (e) {
            logger.warn({ channel, conversation: conv.id, error: (e as Error).message }, "Meta history import: older messages not readable");
            break;
          }
        }
        for (const rawMsg of list.reverse()) {
          seen++;
          const msg = toMessage(channel, rawMsg, customer, businessId);
          if (!msg) { withoutContent++; continue; }
          const r = await storeHistoricalMessage(msg);
          if (r === true) stored++;
          else if (r === "upgraded") upgraded++;
        }
        await fixContactName(channel, customer.id, customer.name);
      }
      after = res?.paging?.next ? res?.paging?.cursors?.after : undefined;
      if (!after) break;
      await progress();
    }
  }
  await prisma.channelConnection.updateMany({ where: { channel }, data: { lastSyncAt: new Date() } });
  await progress();
  const leadsCreated = await createLeadsForImportedChats(channel);

  if (withoutContent) {
    warnings.unshift(
      `Meta withheld the text of ${withoutContent} message${withoutContent === 1 ? "" : "s"}. Reading ${label} message content for people who have no role on the Meta app needs Advanced Access (App Review). Run the import again after approval: messages already in the CRM are not copied twice.`,
      `With Standard Access Meta lists only chats with people who have a role on the Meta app (admins, developers, testers), so ${conversations} chat${conversations === 1 ? " was" : "s were"} found. All other chats appear after App Review approves Advanced Access.`,
    );
  } else if (conversations <= 3) {
    warnings.push(`Meta returned only ${conversations} chat${conversations === 1 ? "" : "s"}. If you expected more, check that the app has Advanced Access for ${channel === "FACEBOOK" ? "pages_messaging" : "instagram_manage_messages"} and that "Allow access to messages" is on in the Instagram app (Settings › Messages).`);
  }
  return {
    conversations, messages: stored, upgraded, seen, withoutContent, alreadyInCrm: seen - withoutContent - stored - upgraded, leadsCreated,
    graphPages, folders: FOLDERS[channel].map((f) => f ?? "inbox"), warnings, raw,
  };
}

async function gmailContext() {
  if (!(await isConnected("GMAIL"))) throw ApiError.badRequest("Connect Gmail first");
  const { creds } = await getCredentials("GMAIL");
  if (!usesAppPassword(creds)) throw ApiError.badRequest("Importing old emails needs the App password (IMAP) connection");
  return creds;
}

/** Earlier emails (last 90 days: genuine inbox and sent mail) over IMAP, stored as history. */
async function runGmailImport(logId: string) {
  const creds = await gmailContext();
  const threads = new Set<string>();
  let stored = 0;
  let found = 0;
  let websiteLeads = 0;
  const { seen } = await fetchImapHistory(creds, 90, 5000, async (m) => {
    found++;
    threads.add(m.threadId);
    if ((await storeHistoricalMessage(m)) === true) stored++;
    if (found % 50 === 0) {
      await prisma.integrationLog.update({ where: { id: logId }, data: { payload: { conversations: threads.size, messages: stored, seen: found, withoutContent: 0, websiteLeads, inProgress: true } } });
    }
  }, async (l) => {
    // Website-form emails ("[New Lead] …") become leads, without a notification for each old one.
    if (await importFormLeadEmail(l, { silent: true })) websiteLeads++;
  });
  await prisma.channelConnection.updateMany({ where: { channel: "GMAIL" }, data: { lastSyncAt: new Date() } });
  // Genuine senders become leads too; newsletters and no-reply senders do not.
  const leadsCreated = await createLeadsForImportedChats("GMAIL", { includeEmail: true });
  return { conversations: threads.size, messages: stored, seen: found, withoutContent: 0, skipped: seen - found, alreadyInCrm: found - stored, websiteLeads, leadsCreated };
}

const MAX_LEADS = 5000;

/**
 * Earlier Lead Ads submissions of the connected Page: every lead form, every lead Meta still keeps (about
 * 90 days). Needs a Page token with leads_retrieval. Leads already in the CRM are skipped (same lead id).
 */
async function runLeadImport(logId: string) {
  const { token, businessId: pageId } = await contextFor("FACEBOOK");
  const forms: { id: string; name?: string }[] = [];
  let next: string | undefined = `${pageId}/leadgen_forms?fields=id,name&limit=50`;
  try {
    while (next && forms.length < 500) {
      const res: any = await graphGet(next, token);
      forms.push(...(res?.data ?? []));
      next = res?.paging?.next ? `${pageId}/leadgen_forms?fields=id,name&limit=50&after=${encodeURIComponent(res.paging.cursors.after)}` : undefined;
    }
  } catch (e) {
    throw new Error(`Lead forms could not be read. Reconnect Facebook with a Page token that has leads_retrieval. (${(e as Error).message})`);
  }
  let found = 0;
  let imported = 0;
  let instagram = 0; // leads from Instagram placements (platform "ig")
  let sourceFixed = 0; // leads already in the CRM moved to their real placement / source
  const seenRefs = new Set<string>();
  const warnings: string[] = [];
  for (const form of forms) {
    let after: string | undefined;
    do {
      const query = new URLSearchParams({ fields: LEAD_FIELDS, limit: "100" });
      if (after) query.set("after", after);
      const res: any = await graphGet(`${form.id}/leads?${query}`, token);
      for (const raw of res?.data ?? []) {
        found++;
        const lead = toInboundLead(raw);
        seenRefs.add(lead.externalRef);
        if (lead.channel === "INSTAGRAM") instagram++;
        const r = await processInboundLead(lead, { silent: true });
        if (!r.duplicate) imported++;
        else if (r.updated) sourceFixed++;
        if (found >= MAX_LEADS) break;
      }
      after = res?.paging?.next && found < MAX_LEADS ? res.paging.cursors?.after : undefined;
      await prisma.integrationLog.update({ where: { id: logId }, data: { payload: { kind: "leads", forms: forms.length, leads: found, imported, inProgress: true } } });
    } while (after);
    if (found >= MAX_LEADS) break;
  }

  // Backfill: ad leads in the CRM that the form lists no longer return (older, or from a form since deleted).
  // Each is looked up by its lead id for its placement; nothing new is created.
  const older = await prisma.lead.findMany({ where: { externalRef: { startsWith: "fb-leadgen:" }, deletedAt: null }, select: { id: true, externalRef: true }, take: MAX_LEADS });
  let backfillUnavailable = 0;
  for (const l of older) {
    if (!l.externalRef || seenRefs.has(l.externalRef)) continue;
    try {
      const data = await graphGet(`${encodeURIComponent(l.externalRef.slice("fb-leadgen:".length))}?fields=platform`, token);
      if (await applyLeadPlacement(l.id, String(data?.platform ?? "").toLowerCase() === "ig" ? "INSTAGRAM" : "FACEBOOK")) sourceFixed++;
    } catch {
      backfillUnavailable++; // Meta keeps leads for about 90 days
    }
  }
  if (backfillUnavailable) warnings.push(`${backfillUnavailable} older lead${backfillUnavailable === 1 ? "" : "s"} could not be looked up (Meta keeps Lead Ads data for about 90 days), so their source was left as it is.`);
  if (!forms.length) warnings.push("No lead forms were found on the connected Page. Check that the Page token has leads_retrieval.");
  return { kind: "leads", forms: forms.length, leads: found, imported, instagram, sourceFixed, alreadyInCrm: found - imported, backfillUnavailable, warnings };
}

/** Imports earlier Lead Ads leads in the background; returns its log entry id. */
export async function startLeadImport() {
  await contextFor("FACEBOOK");
  if (running.has("FACEBOOK_LEADS")) throw ApiError.conflict("A lead import is already running");
  const log = await prisma.integrationLog.create({ data: { channel: "FACEBOOK", direction: "INBOUND", eventType: "history.import", status: "RECEIVED", payload: { kind: "leads" } } });
  running.add("FACEBOOK_LEADS");
  runLeadImport(log.id)
    .then((r) => prisma.integrationLog.update({ where: { id: log.id }, data: { status: "PROCESSED", payload: r, processedAt: new Date() } }))
    .catch(async (e) => {
      logger.error({ error: (e as Error).message?.slice(0, 500) }, "Lead Ads import failed");
      await prisma.integrationLog.update({ where: { id: log.id }, data: { status: "FAILED", error: (e as Error).message?.slice(0, 1000), processedAt: new Date() } }).catch(() => undefined);
    })
    .finally(() => running.delete("FACEBOOK_LEADS"));
  return { logId: log.id };
}

/** Starts the import in the background (it can outlast the proxy timeout) and returns its log entry id. */
export async function startMetaHistoryImport(channel: HistoryChannel) {
  let context: MetaHistoryContext | undefined;
  if (channel === "GMAIL") await gmailContext();
  else context = await contextFor(channel);
  if (running.has(channel)) throw ApiError.conflict("An import is already running for this channel");
  const log = await prisma.integrationLog.create({ data: { channel, direction: "INBOUND", eventType: "history.import", status: "RECEIVED" } });
  running.add(channel);
  (channel === "GMAIL" ? runGmailImport(log.id) : runImport(channel, log.id, context))
    .then((r) => prisma.integrationLog.update({ where: { id: log.id }, data: { status: "PROCESSED", payload: r, processedAt: new Date() } }))
    .catch(async (e) => {
      logger.error({ channel, error: (e as Error).message?.slice(0, 500) }, "History import failed");
      await prisma.integrationLog.update({ where: { id: log.id }, data: { status: "FAILED", error: (e as Error).message?.slice(0, 1000), processedAt: new Date() } }).catch(() => undefined);
    })
    .finally(() => running.delete(channel));
  return { logId: log.id };
}

/** "Import old data": starts every import the connected channels allow. One that cannot start does not stop the others. */
export async function startOldDataImport() {
  const jobs: { channel: HistoryChannel; kind: "chats" | "leads"; start: () => Promise<{ logId: string }> }[] = [
    { channel: "FACEBOOK", kind: "chats", start: () => startMetaHistoryImport("FACEBOOK") },
    { channel: "FACEBOOK", kind: "leads", start: startLeadImport },
    { channel: "INSTAGRAM", kind: "chats", start: () => startMetaHistoryImport("INSTAGRAM") },
    { channel: "GMAIL", kind: "chats", start: () => startMetaHistoryImport("GMAIL") },
  ];
  const started: { channel: HistoryChannel; kind: string; logId: string }[] = [];
  const failed: { channel: HistoryChannel; kind: string; error: string }[] = [];
  for (const j of jobs) {
    if (!(await isConnected(j.channel))) continue;
    try {
      started.push({ channel: j.channel, kind: j.kind, ...(await j.start()) });
    } catch (e) {
      failed.push({ channel: j.channel, kind: j.kind, error: (e as Error).message.slice(0, 300) });
    }
  }
  if (!started.length && !failed.length) throw ApiError.badRequest("Connect Facebook, Instagram or Gmail first");
  return { started, failed };
}
