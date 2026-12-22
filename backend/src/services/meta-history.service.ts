import { logger } from "../config/logger.js";
import { prisma } from "../config/prisma.js";
import { fetchImapHistory, usesAppPassword } from "../integrations/email-imap.js";
import { graphGet, LEAD_FIELDS, toInboundLead } from "../integrations/meta.js";
import type { InboundMessage } from "../integrations/types.js";
import { ApiError } from "../utils/errors.js";
import { createLeadsForImportedChats, getCredentials, importFormLeadEmail, isConnected, processInboundLead, storeHistoricalMessage } from "./integration.service.js";

/**
 * Backfills earlier Facebook Messenger / Instagram Direct conversations of the connected Page through the
 * Conversations API. Meta returns full details only for the ~20 most recent messages of each conversation.
 * Imported chats are stored like WhatsApp history: no new leads, unread counts or notifications; the thread
 * is filed as resolved and reopens (and gets a lead) when the person writes again.
 */
type MetaChannel = "FACEBOOK" | "INSTAGRAM";
export type HistoryChannel = MetaChannel | "GMAIL";

const MAX_PAGES = 40; // 40 × 25 = up to 1,000 conversations per run
const MESSAGE_FIELDS = "id,created_time,from,to,message,attachments{mime_type,name,image_data{url},video_data{url},file_url}";
const PLACEHOLDER = /^(Facebook|Instagram) user \w{1,4}$/;

const running = new Set<HistoryChannel | "FACEBOOK_LEADS">();

async function contextFor(channel: MetaChannel) {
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

type MetaHistoryContext = Awaited<ReturnType<typeof contextFor>>;

function toMessage(channel: MetaChannel, m: any, customer: { id: string; name: string }, businessId: string): InboundMessage | null {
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

async function runImport(channel: MetaChannel, logId: string, context?: MetaHistoryContext) {
  const { token, pageId, businessId } = context ?? await contextFor(channel);
  const platform = channel === "FACEBOOK" ? "messenger" : "instagram";
  let after: string | undefined;
  let conversations = 0;
  let stored = 0;
  let seen = 0; // messages Meta listed
  let withoutContent = 0; // listed without text/attachments (Meta withholds details, e.g. Standard Access)
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ platform, limit: "25", fields: `participants,updated_time,messages.limit(20){${MESSAGE_FIELDS}}` });
    if (after) query.set("after", after);
    const res = await graphGet(`${encodeURIComponent(pageId)}/conversations?${query}`, token);
    for (const conv of res?.data ?? []) {
      const participant = (conv.participants?.data ?? []).find((p: any) => String(p.id) !== businessId);
      if (!participant?.id) continue;
      const customer = { id: String(participant.id), name: participant.name || (participant.username ? `@${participant.username}` : `${channel === "FACEBOOK" ? "Facebook" : "Instagram"} user ${String(participant.id).slice(-4)}`) };
      conversations++;
      // Oldest first so the conversation preview ends on the latest message.
      const messages = [...(conv.messages?.data ?? [])].reverse();
      for (const raw of messages) {
        seen++;
        const msg = toMessage(channel, raw, customer, businessId);
        if (!msg) { withoutContent++; continue; }
        if (await storeHistoricalMessage(msg)) stored++;
      }
      await fixContactName(channel, customer.id, customer.name);
    }
    after = res?.paging?.next ? res?.paging?.cursors?.after : undefined;
    if (!after) break;
    await prisma.integrationLog.update({ where: { id: logId }, data: { payload: { conversations, messages: stored, seen, withoutContent, inProgress: true } } });
  }
  await prisma.channelConnection.updateMany({ where: { channel }, data: { lastSyncAt: new Date() } });
  await prisma.integrationLog.update({ where: { id: logId }, data: { payload: { conversations, messages: stored, seen, withoutContent, inProgress: true } } });
  const leadsCreated = await createLeadsForImportedChats(channel);
  return { conversations, messages: stored, seen, withoutContent, alreadyInCrm: seen - withoutContent - stored, leadsCreated };
}

async function gmailContext() {
  if (!(await isConnected("GMAIL"))) throw ApiError.badRequest("Connect Gmail first");
  const { creds } = await getCredentials("GMAIL");
  if (!usesAppPassword(creds)) throw ApiError.badRequest("Importing old emails needs the App password (IMAP) connection");
  return creds;
}

/** Earlier emails (last 90 days: Primary inbox and sent mail) over IMAP, stored as history. */
async function runGmailImport(logId: string) {
  const creds = await gmailContext();
  const threads = new Set<string>();
  let stored = 0;
  let found = 0;
  let websiteLeads = 0;
  const { seen } = await fetchImapHistory(creds, 90, 2000, async (m) => {
    found++;
    threads.add(m.threadId);
    if (await storeHistoricalMessage(m)) stored++;
    if (found % 50 === 0) {
      await prisma.integrationLog.update({ where: { id: logId }, data: { payload: { conversations: threads.size, messages: stored, seen: found, withoutContent: 0, websiteLeads, inProgress: true } } });
    }
  }, async (l) => {
    // Website-form emails ("[New Lead] …") become leads, without a notification for each old one.
    if (await importFormLeadEmail(l, { silent: true })) websiteLeads++;
  });
  await prisma.channelConnection.updateMany({ where: { channel: "GMAIL" }, data: { lastSyncAt: new Date() } });
  return { conversations: threads.size, messages: stored, seen: found, withoutContent: 0, skipped: seen - found, alreadyInCrm: found - stored, websiteLeads };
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
  for (const form of forms) {
    let after: string | undefined;
    do {
      const query = new URLSearchParams({ fields: LEAD_FIELDS, limit: "100" });
      if (after) query.set("after", after);
      const res: any = await graphGet(`${form.id}/leads?${query}`, token);
      for (const raw of res?.data ?? []) {
        found++;
        if (!(await processInboundLead(toInboundLead(raw), { silent: true })).duplicate) imported++;
        if (found >= MAX_LEADS) break;
      }
      after = res?.paging?.next && found < MAX_LEADS ? res.paging.cursors?.after : undefined;
      await prisma.integrationLog.update({ where: { id: logId }, data: { payload: { forms: forms.length, leads: found, imported, inProgress: true } } });
    } while (after);
    if (found >= MAX_LEADS) break;
  }
  return { forms: forms.length, leads: found, imported, alreadyInCrm: found - imported };
}

/** Imports earlier Lead Ads leads in the background; returns its log entry id. */
export async function startLeadImport() {
  await contextFor("FACEBOOK");
  if (running.has("FACEBOOK_LEADS")) throw ApiError.conflict("A lead import is already running");
  const log = await prisma.integrationLog.create({ data: { channel: "FACEBOOK", direction: "INBOUND", eventType: "history.import", status: "RECEIVED", payload: { kind: "leads" } } });
  running.add("FACEBOOK_LEADS");
  runLeadImport(log.id)
    .then((r) => prisma.integrationLog.update({ where: { id: log.id }, data: { status: "PROCESSED", payload: { kind: "leads", ...r }, processedAt: new Date() } }))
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
