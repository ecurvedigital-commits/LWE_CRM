import { Prisma, type Channel } from "@prisma/client";
import { env } from "../config/env.js";
import { logger } from "../config/logger.js";
import { prisma } from "../config/prisma.js";
import type { EmailBlocks } from "../integrations/branded-email.js";
import { brandedEmail } from "./email-brand.service.js";
import { getAdapter, INTEGRATED_CHANNELS } from "../integrations/registry.js";
import { fetchLeadgen, graphGet, WITHHELD_MESSAGE, type WhatsAppAccountEvent } from "../integrations/meta.js";
import { fetchGmailHistory, gmailCurrentHistoryId, startGmailWatch, stopGmailWatch } from "../integrations/gmail.js";
import { pollImapInbox, usesAppPassword } from "../integrations/email-imap.js";
import type { FormLead } from "../integrations/form-lead-email.js";
import { createTwilioCall, twilioPublicUrl } from "../integrations/phone.js";
import { IntegrationError, type Credentials, type InboundLead, type InboundMessage, type OutboundAttachment, type StatusUpdate } from "../integrations/types.js";
import type { AuthUser } from "../models/types.js";
import { realtime } from "../realtime/socket.js";
import { decryptJson, encryptJson } from "../utils/crypto.js";
import { ApiError } from "../utils/errors.js";
import { isRealName, normalizeEmail, normalizePhone } from "../utils/phone.js";
import { nextCode } from "../utils/sequence.js";
import { queueInboundForAi } from "./ai-assistant.service.js";
import { signedFileUrl } from "./assistant-files.service.js";
import { isStopMessage, optOutPatient } from "./consent.service.js";
import { onPatientReply } from "./followup-engine.service.js";
import { CLOSED_LOST, createLead, logActivity } from "./lead.service.js";
import { emitAutomationEvent } from "./automation/events.js";
import { notifyPermissionHolders } from "./notification.service.js";

// ───────────────────────── Credentials & connection status ─────────────────────────

const META_CHANNELS: Channel[] = ["FACEBOOK", "INSTAGRAM", "WHATSAPP"];
/** One Meta app serves Facebook, Instagram and WhatsApp, so these values can be shared between them. */
const SHARED_META_KEYS = ["appSecret", "verifyToken"];

async function storedCredentials(channel: Channel): Promise<Credentials> {
  const conn = await prisma.channelConnection.findUnique({ where: { channel } });
  const decoded = decryptJson<Credentials>(conn?.credentialsEncrypted);
  if (conn?.credentialsEncrypted && !decoded) {
    throw new IntegrationError("Saved channel credentials cannot be decrypted. Confirm CREDENTIALS_ENCRYPTION_KEY is unchanged; the encrypted values have not been deleted.");
  }
  return decoded ?? {};
}

export type CredentialSource = "db" | "env" | `shared:${string}`;

/**
 * DB-stored (encrypted) credentials take precedence over environment variables. A Meta channel with no
 * App Secret or verify token of its own uses the one saved on another Meta channel (same Meta app).
 */
export async function getCredentials(channel: Channel): Promise<{ creds: Credentials; source: Record<string, CredentialSource> }> {
  const adapter = getAdapter(channel);
  const stored = await storedCredentials(channel);
  const creds: Credentials = {};
  const source: Record<string, CredentialSource> = {};
  let others: { channel: Channel; creds: Credentials }[] | null = null;
  for (const f of adapter?.credentialFields ?? []) {
    const fromDb = stored[f.key];
    const fromEnv = env.blank(process.env[f.envVar]);
    if (fromDb) { creds[f.key] = fromDb; source[f.key] = "db"; continue; }
    if (fromEnv) { creds[f.key] = fromEnv; source[f.key] = "env"; continue; }
    if (META_CHANNELS.includes(channel) && SHARED_META_KEYS.includes(f.key)) {
      others ??= await Promise.all(META_CHANNELS.filter((c) => c !== channel).map(async (c) => ({ channel: c, creds: await storedCredentials(c).catch(() => ({} as Credentials)) })));
      const donor = others.find((o) => o.creds[f.key]);
      if (donor) { creds[f.key] = donor.creds[f.key]; source[f.key] = `shared:${donor.channel}`; continue; }
    }
    if (f.defaultValue !== undefined) creds[f.key] = f.defaultValue;
  }
  return { creds, source };
}

export const isComplete = (channel: Channel, creds: Credentials) => {
  const adapter = getAdapter(channel);
  if (adapter?.isComplete) return adapter.isComplete(creds);
  return (adapter?.credentialFields ?? []).filter((f) => !f.optional).every((f) => !!creds[f.key]);
};

/** Shows only the last 4 characters of a saved secret so admins can recognise which value is stored. */
const maskSecret = (v?: string) => (!v ? null : v.length >= 12 ? `••••••••${v.slice(-4)}` : "••••••••");

export async function ensureConnectionRows() {
  for (const channel of INTEGRATED_CHANNELS) {
    await prisma.channelConnection.upsert({ where: { channel }, update: {}, create: { channel } });
  }
}

function webhookWarnings(channel: Channel, creds: Credentials): string[] {
  const w: string[] = [];
  if (["WHATSAPP", "INSTAGRAM", "FACEBOOK"].includes(channel)) {
    if (!creds.appSecret) w.push("Meta App Secret is not set – incoming messages will be rejected (webhook signature cannot be verified).");
    if (!creds.verifyToken) w.push("Webhook verify token is not set – Meta cannot verify the webhook URL.");
    w.push("Subscribe this app to the required messaging events in Meta Webhooks and complete App Review/Advanced Access before serving external customers.");
  }
  if (channel === "GMAIL" && creds.appPassword) w.push("App password mode (IMAP/SMTP): the CRM checks the inbox for new mail about once a minute.");
  else if (channel === "GMAIL" && !creds.pubsubTopic) w.push("No Pub/Sub topic set: the CRM checks Gmail for new mail about once a minute. Add a topic for instant delivery.");
  if (channel === "GMAIL" && creds.pubsubTopic && !creds.pubsubServiceAccountEmail) w.push("Set the Pub/Sub push service-account email so notifications can be authenticated.");
  if (channel === "FACEBOOK") w.push("Subscribe the Page to Messenger message events and Lead Ads leadgen events in Meta.");
  return w;
}

/** Meta webhook secrets for one channel (DB value first, then env). */
export async function getWebhookSecrets(channel: Channel) {
  const { creds } = await getCredentials(channel);
  return { appSecret: creds.appSecret, verifyToken: creds.verifyToken, pubsubToken: creds.pubsubToken, webhookSecret: creds.webhookSecret };
}

/** Leads per incoming path, so Settings shows whether each one really works. */
async function leadIntake() {
  const since = new Date(Date.now() - 30 * 24 * 3600_000);
  const google: Prisma.LeadWhereInput = { channel: "WEBSITE", source: { is: { name: "Google Ads" } } };
  const paths: [string, Prisma.LeadWhereInput][] = [
    ["website", { channel: "WEBSITE", NOT: google }],
    ["googleAds", google],
    ["metaAds", { channel: { in: ["FACEBOOK", "INSTAGRAM"] }, externalRef: { not: null } }],
  ];
  return Object.fromEntries(await Promise.all(paths.map(async ([key, path]) => {
    const where: Prisma.LeadWhereInput = { AND: [path, { deletedAt: null, isDemo: false }] };
    const [last, recent] = await Promise.all([
      prisma.lead.findFirst({ where, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
      prisma.lead.count({ where: { AND: [where, { createdAt: { gte: since } }] } }),
    ]);
    return [key, { lastAt: last?.createdAt ?? null, last30Days: recent }] as const;
  })));
}

export async function listConnections() {
  await ensureConnectionRows();
  const rows = await prisma.channelConnection.findMany({ where: { channel: { in: INTEGRATED_CHANNELS } } });
  return Promise.all(
    INTEGRATED_CHANNELS.map(async (channel) => {
      const row = rows.find((r) => r.channel === channel)!;
      const adapter = getAdapter(channel)!;
      // One unreadable channel (e.g. saved under a different CREDENTIALS_ENCRYPTION_KEY) must not hide the
      // others: report it as an error so it can be disconnected and reconnected from Settings › Channels.
      let unreadable: string | null = null;
      const { creds, source } = await getCredentials(channel).catch((e: unknown) => {
        if (!(e instanceof IntegrationError)) throw e;
        unreadable = e.message;
        logger.error({ channel }, e.message);
        return { creds: {} as Credentials, source: {} as Record<string, CredentialSource> };
      });
      const configured = !unreadable && isComplete(channel, creds);
      return {
        channel,
        label: adapter.label,
        // No provider to verify for website leads: a key is all it takes, also one set in .env.
        status: unreadable ? "ERROR" : configured ? (channel === "WEBSITE" ? "CONNECTED" : row.status) : row.status === "DISCONNECTED" ? "DISCONNECTED" : "NOT_CONFIGURED",
        displayName: row.displayName,
        accountId: row.accountId,
        lastVerifiedAt: row.lastVerifiedAt,
        lastSyncAt: row.lastSyncAt,
        lastError: unreadable ?? row.lastError,
        configured,
        webhookUrl: `${env.PUBLIC_API_URL.replace(/\/$/, "")}${adapter.webhookPath}`,
        oauthCallbackUrl: channel === "GMAIL" ? `${env.PUBLIC_API_URL.replace(/\/$/, "")}/api/channels/gmail/oauth/callback` : undefined,
        docsUrl: adapter.docsUrl,
        ...(channel === "WEBSITE" ? { googleAdsUrl: `${env.PUBLIC_API_URL.replace(/\/$/, "")}/api/webhooks/google-ads`, intake: await leadIntake() } : {}),
        warnings: webhookWarnings(channel, creds),
        fields: adapter.credentialFields.map((f) => ({
          key: f.key,
          label: f.label,
          secret: f.secret,
          envVar: f.envVar,
          optional: !!f.optional,
          type: f.type ?? "text",
          help: f.help,
          hasValue: !!creds[f.key] && !!source[f.key],
          source: source[f.key] ?? null,
          value: f.secret ? undefined : creds[f.key] ?? "",
          preview: f.secret ? maskSecret(creds[f.key]) : null,
        })),
      };
    }),
  );
}

export async function verifyConnection(channel: Channel) {
  const adapter = getAdapter(channel);
  if (!adapter) throw ApiError.badRequest("This channel has no integration");
  const { creds } = await getCredentials(channel);
  if (!isComplete(channel, creds)) {
    await prisma.channelConnection.update({ where: { channel }, data: { status: "NOT_CONFIGURED", lastError: "Credentials are missing" } });
    return { ok: false, error: "Credentials are missing" };
  }
  let result = await adapter.verify(creds);
  let connectionConfig: Record<string, unknown> | undefined;
  if (result.ok && channel === "GMAIL" && creds.pubsubTopic && !usesAppPassword(creds)) {
    try {
      const watch = await startGmailWatch(creds);
      if (watch) {
        const row = await prisma.channelConnection.findUniqueOrThrow({ where: { channel } });
        const previous = (row.config ?? {}) as { lastHistoryId?: string };
        connectionConfig = {
          ...previous,
          lastHistoryId: previous.lastHistoryId ?? watch.historyId,
          watchExpiration: watch.expiration,
        };
      }
    } catch (e) {
      result = { ...result, ok: false, error: `Gmail authentication succeeded but mailbox notifications could not be enabled: ${(e as Error).message}` };
    }
  }
  await prisma.channelConnection.update({
    where: { channel },
    data: result.ok
      ? { status: "CONNECTED", lastVerifiedAt: new Date(), lastError: null, displayName: result.displayName, accountId: result.accountId ?? creds.address ?? null, ...(connectionConfig ? { config: connectionConfig as Prisma.InputJsonValue } : {}) }
      : { status: "ERROR", lastError: result.error ?? "Verification failed" },
  });
  await prisma.integrationLog.create({ data: { channel, direction: "OUTBOUND", eventType: "connection.verify", status: result.ok ? "PROCESSED" : "FAILED", error: result.error, processedAt: new Date() } });
  return result;
}

/** values: string = set, "" / missing = keep the saved value, null = remove the saved value. */
export async function saveCredentials(channel: Channel, values: Record<string, string | null>) {
  const adapter = getAdapter(channel);
  if (!adapter) throw ApiError.badRequest("This channel has no integration");
  await ensureConnectionRows();
  const conn = await prisma.channelConnection.findUniqueOrThrow({ where: { channel } });
  const decoded = decryptJson<Credentials>(conn.credentialsEncrypted);
  if (conn.credentialsEncrypted && !decoded) {
    throw new IntegrationError("Saved channel credentials cannot be decrypted. Confirm CREDENTIALS_ENCRYPTION_KEY is unchanged; the encrypted values have not been deleted.");
  }
  const stored = decoded ?? {};
  for (const f of adapter.credentialFields) {
    const v = values[f.key];
    if (v === null) delete stored[f.key];
    else if (typeof v === "string" && v.trim()) stored[f.key] = v.trim(); // blank = keep existing
  }
  await prisma.channelConnection.update({ where: { channel }, data: { credentialsEncrypted: encryptJson(stored), status: "PENDING" } });
  return verifyConnection(channel);
}

export async function disconnect(channel: Channel) {
  let warning: string | undefined;
  if (channel === "GMAIL") {
    const { creds } = await getCredentials(channel);
    if (creds.refreshToken && creds.pubsubTopic) {
      try {
        await stopGmailWatch(creds);
      } catch {
        warning = "Gmail was disconnected locally, but Google could not confirm that mailbox notifications were stopped.";
        logger.warn({ channel }, "Gmail watch stop failed during disconnect");
      }
    }
    await prisma.oAuthState.deleteMany({});
  }
  await prisma.channelConnection.update({
    where: { channel },
    data: { credentialsEncrypted: null, config: Prisma.DbNull, status: "DISCONNECTED", lastError: warning ?? null, displayName: null },
  });
  return { disconnected: true, ...(warning ? { warning } : {}) };
}

const DISCONNECT_REASON: Record<string, string> = {
  ACCOUNT_DISCONNECTED: "it was disconnected in the WhatsApp Business app",
  PRIMARY_INACTIVITY: "WhatsApp Business was not opened on the phone for about 14 days",
  COMPANION_INACTIVITY: "the linked device was inactive for too long",
  CHANGE_NUMBER: "the phone number was changed in the app",
  USER_RE_REGISTERED: "the number was registered again on a phone",
  BUSINESS_DOWNGRADE: "the number moved from WhatsApp Business to the ordinary WhatsApp app",
};

/** Shows in Settings, and tells channel admins, when the connected WhatsApp account leaves or returns. */
export async function applyWhatsAppAccountEvent(e: WhatsAppAccountEvent) {
  const { creds } = await getCredentials("WHATSAPP");
  if (!creds.wabaId || e.wabaId !== creds.wabaId) return false;
  const row = await prisma.channelConnection.findUnique({ where: { channel: "WHATSAPP" } });
  const config = (row?.config ?? {}) as { connectedAt?: string; displayPhoneNumber?: string };
  const own = config.displayPhoneNumber?.replace(/\D/g, "");
  if (e.phone && own && e.phone !== own) return false;
  if (e.event === "ACCOUNT_RECONNECTED") {
    await verifyConnection("WHATSAPP");
    return true;
  }
  if (!["PARTNER_REMOVED", "ACCOUNT_OFFBOARDED"].includes(e.event)) return false;
  // A late event from before the number was connected again.
  if (e.time && config.connectedAt && e.time * 1000 < new Date(config.connectedAt).getTime()) return false;
  const lastError = `WhatsApp was disconnected${DISCONNECT_REASON[e.reason ?? ""] ? `: ${DISCONNECT_REASON[e.reason!]}` : ""}. Connect the number again with Connect with Meta.`;
  await prisma.channelConnection.update({ where: { channel: "WHATSAPP" }, data: { status: "ERROR", lastError } });
  await notifyPermissionHolders("channels.manage", { type: "channel.disconnected", title: "WhatsApp disconnected", body: lastError, link: "/settings" });
  return true;
}

export async function isConnected(channel: Channel) {
  const row = await prisma.channelConnection.findUnique({ where: { channel } });
  return row?.status === "CONNECTED";
}

// ───────────────────────── Event log & dedupe ─────────────────────────

/** Returns null when this (channel, eventId) was already processed – webhooks are delivered at-least-once. */
export async function recordInbound(channel: Channel, eventType: string, externalEventId: string | undefined, payload: unknown) {
  try {
    return await prisma.integrationLog.create({
      data: { channel, direction: "INBOUND", eventType, externalEventId, payload: payload as Prisma.InputJsonValue },
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const existing = await prisma.integrationLog.findUnique({ where: { channel_externalEventId: { channel, externalEventId: externalEventId! } } });
      if (existing?.status === "FAILED") {
        return prisma.integrationLog.update({ where: { id: existing.id }, data: { attempts: { increment: 1 }, status: "RECEIVED", error: null } });
      }
      return null;
    }
    throw e;
  }
}

const markLog = (id: string, status: "PROCESSED" | "FAILED" | "IGNORED", error?: string) =>
  prisma.integrationLog.update({ where: { id }, data: { status, error: error?.slice(0, 1000), processedAt: new Date() } });

async function touchSync(channel: Channel) {
  await prisma.channelConnection.updateMany({ where: { channel }, data: { lastSyncAt: new Date() } });
}

// ───────────────────────── Inbound processing ─────────────────────────

async function findOrCreatePatient(m: Pick<InboundMessage, "contactName" | "phone" | "email" | "facebookPsid" | "instagramHandle">) {
  const phone = normalizePhone(m.phone);
  const email = normalizeEmail(m.email);
  const OR: Prisma.PatientWhereInput[] = [];
  if (phone) OR.push({ phone }, { whatsappNumber: phone });
  if (email) OR.push({ email });
  if (m.facebookPsid) OR.push({ facebookPsid: m.facebookPsid });
  if (OR.length) {
    const p = await prisma.patient.findFirst({ where: { OR } });
    if (p) return p;
  }
  return prisma.$transaction(async (tx) =>
    tx.patient.create({ data: { code: await nextCode(tx, "patient"), fullName: m.contactName, phone, whatsappNumber: phone, email, facebookPsid: m.facebookPsid } }),
  );
}

async function ensureOpenLead(patientId: string, channel: Channel, enquiry: string) {
  const open = await prisma.lead.findFirst({ where: { patientId, deletedAt: null, status: { notIn: [...CLOSED_LOST, "TREATMENT_DONE"] } }, orderBy: { createdAt: "desc" } });
  if (open) return { lead: open, created: false };
  const lead = await createLead(null, { patientId, channel, enquiry: enquiry.slice(0, 2000), allowDuplicate: true });
  await notifyPermissionHolders("leads.assign", { type: "lead.new", title: `New ${channel.toLowerCase()} lead`, body: `${lead.patient.fullName} (${lead.code})`, link: `/leads/${lead.id}` });
  return { lead, created: true };
}

/**
 * Stores one message of imported chat history (WhatsApp coexistence, Facebook/Instagram backfill). History never creates patients or
 * leads, never raises unread counts or notifications, and never moves a conversation's latest-message
 * pointer backwards. New history-only threads are filed as RESOLVED so they do not flood the open queue;
 * a later live message reopens them and links the patient and lead as usual.
 */
const PLACEHOLDER_BODY = /^\[[^\]\n]{1,200}\]$/; // "[image]": the text was withheld when the message was stored

/**
 * Returns true when the message was stored, "upgraded" when it was already stored without its text (Meta
 * withheld it, e.g. before Advanced Access) and the text is now filled in, false when it was already there.
 */
export async function storeHistoricalMessage(m: InboundMessage): Promise<boolean | "upgraded"> {
  let conv = await prisma.conversation.findUnique({ where: { channel_externalThreadId: { channel: m.channel, externalThreadId: m.threadId } } });
  if (!conv) {
    const phone = normalizePhone(m.phone);
    const OR: Prisma.PatientWhereInput[] = phone ? [{ phone }, { whatsappNumber: phone }] : [];
    if (m.facebookPsid) OR.push({ facebookPsid: m.facebookPsid });
    if (m.email) OR.push({ email: { equals: m.email, mode: "insensitive" } });
    const patient = OR.length ? await prisma.patient.findFirst({ where: { OR }, select: { id: true, fullName: true } }) : null;
    try {
      conv = await prisma.conversation.create({
        data: {
          channel: m.channel, externalThreadId: m.threadId, patientId: patient?.id ?? null,
          contactName: patient?.fullName ?? m.contactName, contactHandle: m.contactHandle, status: "RESOLVED",
          lastMessageAt: m.timestamp, lastMessagePreview: m.body.slice(0, 160),
        },
      });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
      conv = await prisma.conversation.findUniqueOrThrow({ where: { channel_externalThreadId: { channel: m.channel, externalThreadId: m.threadId } } });
    }
  }
  const direction = m.direction ?? "INBOUND";
  // Marks the email as genuine for the inbox list, also when an earlier import already stored it.
  if (m.channel === "GMAIL" && direction === "INBOUND") {
    await prisma.conversation.updateMany({
      where: { id: conv.id, OR: [{ lastInboundAt: null }, { lastInboundAt: { lt: m.timestamp } }] },
      data: { lastInboundAt: m.timestamp, ...(m.subject && !conv.subject ? { subject: m.subject } : {}) },
    });
  }
  try {
    await prisma.message.create({
      data: {
        conversationId: conv.id, direction, kind: m.kind ?? "TEXT", body: m.body,
        attachments: m.attachments as Prisma.InputJsonValue | undefined, status: direction === "INBOUND" ? "RECEIVED" : "LOGGED", externalId: m.externalEventId, createdAt: m.timestamp,
      },
    });
  } catch (e) {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
    // Same message id: never a second copy. Fill in text that Meta withheld the first time.
    if (PLACEHOLDER_BODY.test(m.body)) return false;
    const old = await prisma.message.findUnique({ where: { conversationId_externalId: { conversationId: conv.id, externalId: m.externalEventId } }, select: { id: true, body: true } });
    if (!old || !PLACEHOLDER_BODY.test(old.body)) return false;
    await prisma.message.update({ where: { id: old.id }, data: { body: m.body, kind: m.kind ?? "TEXT" } });
    return "upgraded";
  }
  if (conv.lastMessageAt < m.timestamp) {
    await prisma.conversation.updateMany({
      where: { id: conv.id, lastMessageAt: { lt: m.timestamp } },
      data: { lastMessageAt: m.timestamp, lastMessagePreview: m.body.slice(0, 160) },
    });
  }
  return true;
}

/**
 * Gives every imported chat (FB / IG / WhatsApp history) that has a message from the contact a patient and a lead, so earlier
 * enquiries count as leads. The lead keeps the date of the contact's first message; no notifications are sent.
 * Returns how many new leads were created.
 */
const AUTOMATED_SENDER = /(^|[._+-])(no-?reply|do-?not-?reply|notifications?|notify|mailer-daemon|postmaster|bounce[s]?|newsletter|news|updates?|alerts?|marketing|promo(tions)?|info@.*(google|facebook|meta|linkedin|amazon)|billing|invoice|receipts?|support@.*(google|microsoft|apple|render|github|supabase|hostinger))[@._+-]/i;

export async function createLeadsForImportedChats(channel: Channel, opts: { includeEmail?: boolean } = {}) {
  // Old mailboxes are full of newsletters: e-mail leads from history only when asked for, and never from automated senders.
  if (channel === "GMAIL" && !opts.includeEmail) return 0;
  const convs = await prisma.conversation.findMany({
    where: { channel, leadId: null, messages: { some: { direction: "INBOUND" } } },
    select: { id: true, contactName: true, contactHandle: true, patientId: true },
    take: 5000,
  });
  let created = 0;
  for (const c of convs) {
    if (channel === "GMAIL" && (!c.contactHandle || AUTOMATED_SENDER.test(c.contactHandle))) continue;
    const first = await prisma.message.findFirst({ where: { conversationId: c.id, direction: "INBOUND" }, orderBy: { createdAt: "asc" }, select: { body: true, createdAt: true } });
    if (!first) continue;
    const patientId = c.patientId ?? (await findOrCreatePatient({
      contactName: c.contactName || `${channel.charAt(0)}${channel.slice(1).toLowerCase()} contact`,
      facebookPsid: channel === "FACEBOOK" ? c.contactHandle ?? undefined : undefined,
      phone: channel === "WHATSAPP" ? c.contactHandle ?? undefined : undefined,
      email: channel === "GMAIL" ? c.contactHandle ?? undefined : undefined,
    })).id;
    const open = await prisma.lead.findFirst({ where: { patientId, deletedAt: null, status: { notIn: [...CLOSED_LOST, "TREATMENT_DONE"] } }, orderBy: { createdAt: "desc" }, select: { id: true } });
    let leadId = open?.id;
    if (!leadId) {
      const lead = await createLead(null, { patientId, channel, enquiry: (first.body || "Earlier chat").slice(0, 2000), allowDuplicate: true, suppressAutomation: true });
      await prisma.lead.update({ where: { id: lead.id }, data: { createdAt: first.createdAt } });
      leadId = lead.id;
      created++;
    }
    await prisma.conversation.update({ where: { id: c.id }, data: { patientId, leadId } });
  }
  if (created) await touchSync(channel);
  return created;
}

/** Imports one chunk of WhatsApp chat history. Returns how many new messages were stored. */
export async function importWhatsAppHistory(messages: InboundMessage[]) {
  let stored = 0;
  for (const m of messages) {
    if ((await storeHistoricalMessage({ ...m, timestamp: new Date(m.timestamp), historical: true })) === true) stored++;
  }
  if (messages.length) await touchSync("WHATSAPP");
  if (stored) await createLeadsForImportedChats("WHATSAPP");
  return stored;
}

const META_PLACEHOLDER_NAME = /^(Facebook|Instagram) user \w{1,4}$/;

/**
 * Messenger / Instagram webhooks carry only the sender's id. Looks up the person's real name: first the
 * profile endpoint, then the Page's conversation with them (participants carry the name). Null if unknown.
 */
async function lookupMetaName(channel: "FACEBOOK" | "INSTAGRAM", userId: string): Promise<string | null> {
  const { creds } = await getCredentials(channel);
  const token = channel === "FACEBOOK" ? creds.pageAccessToken : creds.accessToken;
  if (!token) return null;
  const id = encodeURIComponent(userId);
  try {
    const profile = await graphGet(`${id}?fields=${channel === "FACEBOOK" ? "name,first_name,last_name" : "name,username"}`, token);
    const name = profile?.name || [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || (profile?.username ? `@${profile.username}` : "");
    if (name) return String(name).slice(0, 120);
  } catch { /* profile access can be withheld; try the conversation */ }
  try {
    const platform = channel === "FACEBOOK" ? "messenger" : "instagram";
    const res = await graphGet(`me/conversations?platform=${platform}&user_id=${id}&fields=participants`, token);
    const p = (res?.data?.[0]?.participants?.data ?? []).find((x: any) => String(x.id) === userId);
    const name = p?.name || (p?.username ? `@${p.username}` : "");
    return name ? String(name).slice(0, 120) : null;
  } catch {
    return null;
  }
}

/** Replaces a "Facebook user 1234" placeholder with the real name in the message and the stored records. */
async function withRealMetaName(m: InboundMessage, conv: { id: string; contactName: string | null; patientId: string | null } | null): Promise<InboundMessage> {
  if ((m.channel !== "FACEBOOK" && m.channel !== "INSTAGRAM") || !m.contactHandle) return m;
  const placeholder = conv ? META_PLACEHOLDER_NAME.test(conv.contactName ?? "") : META_PLACEHOLDER_NAME.test(m.contactName);
  if (!placeholder) return m;
  const name = await lookupMetaName(m.channel, m.contactHandle).catch(() => null);
  if (!name) return m;
  if (conv) {
    await prisma.conversation.update({ where: { id: conv.id }, data: { contactName: name } });
    if (conv.patientId) await prisma.patient.updateMany({ where: { id: conv.patientId, fullName: { startsWith: m.channel === "FACEBOOK" ? "Facebook user " : "Instagram user " } }, data: { fullName: name } });
  }
  return { ...m, contactName: name };
}

/** Puts a name on a patient and their chats that are still stored under the phone number. A real name is never replaced. */
export async function fillMissingName(patientId: string, name: string) {
  if (!isRealName(name)) return;
  const patient = await prisma.patient.findUnique({ where: { id: patientId }, select: { fullName: true, conversations: { select: { id: true, contactName: true } } } });
  if (!patient) return;
  if (!isRealName(patient.fullName)) await prisma.patient.update({ where: { id: patientId }, data: { fullName: name } });
  const ids = patient.conversations.filter((c) => !isRealName(c.contactName)).map((c) => c.id);
  if (ids.length) await prisma.conversation.updateMany({ where: { id: { in: ids } }, data: { contactName: isRealName(patient.fullName) ? patient.fullName : name } });
}

/** Names from the phone's address book, for numbers already in the CRM. Other contacts are not stored. */
export async function applyWhatsAppContacts(contacts: { phone: string; name: string }[]) {
  let matched = 0;
  for (const c of contacts) {
    const phone = normalizePhone(c.phone);
    if (!phone) continue;
    const patients = await prisma.patient.findMany({ where: { OR: [{ phone }, { whatsappNumber: phone }] }, select: { id: true } });
    for (const p of patients) await fillMissingName(p.id, c.name);
    matched += patients.length;
  }
  return matched;
}

/**
 * WhatsApp can first deliver a message as "currently unavailable" and send it again with its content. Puts the real
 * content into the stored message. Returns false when there is nothing to fill in (an ordinary repeated delivery).
 */
export async function fillWithheldMessage(m: InboundMessage) {
  if (m.channel !== "WHATSAPP" || m.withheld || !m.body.trim()) return false;
  const old = await prisma.message.findFirst({
    where: { externalId: m.externalEventId, conversation: { channel: "WHATSAPP", externalThreadId: m.threadId } },
    select: { id: true, body: true, conversation: { select: { id: true, assignedToId: true, lastMessagePreview: true, lead: { select: { ownerId: true } } } } },
  });
  if (!old || !WITHHELD_MESSAGE.test(old.body)) return false;
  // Only while it is still the notice: text a person typed in meanwhile is kept.
  const { count } = await prisma.message.updateMany({ where: { id: old.id, body: old.body }, data: { body: m.body, kind: m.kind ?? "TEXT", attachments: m.attachments as Prisma.InputJsonValue | undefined } });
  if (!count) return false;
  const conv = old.conversation;
  if (conv.lastMessagePreview === old.body.slice(0, 160)) await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessagePreview: m.body.slice(0, 160) } });
  realtime.conversationEvent("conversation:updated", { id: conv.id, assignedToId: conv.assignedToId, leadOwnerId: conv.lead?.ownerId }, { messageStatus: true });
  return true;
}

export async function processInboundMessage(m: InboundMessage) {
  if (m.historical) {
    const stored = await storeHistoricalMessage(m);
    return { duplicate: !stored };
  }
  let conv = await prisma.conversation.findUnique({ where: { channel_externalThreadId: { channel: m.channel, externalThreadId: m.threadId } } });
  if ((m.direction ?? "INBOUND") === "INBOUND") m = await withRealMetaName(m, conv);
  // Echo of a reply the CRM is still sending (its message id is saved right after the API call returns): skip it.
  if (m.direction === "OUTBOUND" && conv && (m.channel === "FACEBOOK" || m.channel === "INSTAGRAM")) {
    const pending = await prisma.message.findFirst({
      where: { conversationId: conv.id, direction: "OUTBOUND", externalId: null, body: m.body, status: { in: ["QUEUED", "SENT"] }, createdAt: { gte: new Date(Date.now() - 2 * 60_000) } },
      select: { id: true },
    });
    if (pending) return { duplicate: true, conversationId: conv.id };
  }
  // A reply from a hospital's or doctor's email goes to the hospital request, never into a new patient or lead.
  if (m.channel === "GMAIL" && !conv?.patientId) {
    const { handleHospitalEmail } = await import("./automation/workflows/care.js");
    const hospitalReply = await handleHospitalEmail(m, conv);
    if (hospitalReply) return hospitalReply;
  }
  const isNewConversation = !conv;
  let patientId = conv?.patientId ?? null;
  if (!patientId) patientId = (await findOrCreatePatient(m)).id;

  // The number may already have a name in the CRM, or WhatsApp may only now have sent one.
  if (isRealName(m.contactName) && (m.channel === "WHATSAPP" || m.channel === "PHONE")) await fillMissingName(patientId, m.contactName);
  else if (!isRealName(m.contactName)) m = { ...m, contactName: (await prisma.patient.findUnique({ where: { id: patientId }, select: { fullName: true } }))?.fullName ?? m.contactName };

  const { lead } = await ensureOpenLead(patientId, m.channel, m.body);

  if (!conv) {
    conv = await prisma.conversation.create({
      data: {
        channel: m.channel, externalThreadId: m.threadId, patientId, leadId: lead.id,
        contactName: m.contactName, contactHandle: m.contactHandle, subject: m.subject, assignedToId: lead.ownerId,
      },
    });
  }
  const direction = m.direction ?? "INBOUND";
  let messageId: string;
  try {
    ({ id: messageId } = await prisma.message.create({
      select: { id: true },
      data: {
        conversationId: conv.id, direction, kind: m.kind ?? "TEXT", body: m.body,
        attachments: m.attachments as Prisma.InputJsonValue | undefined, status: direction === "INBOUND" ? "RECEIVED" : "LOGGED", externalId: m.externalEventId, createdAt: m.timestamp,
      },
    }));
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { duplicate: true, conversationId: conv.id };
    throw e;
  }
  conv = await prisma.conversation.update({
    where: { id: conv.id },
    data: {
      ...(direction === "INBOUND" ? { unreadCount: { increment: 1 }, lastInboundAt: m.timestamp } : {}),
      lastMessageAt: m.timestamp, lastMessagePreview: m.body.slice(0, 160),
      ...(direction === "INBOUND" ? { status: conv.status === "RESOLVED" || conv.status === "CLOSED" ? "OPEN" : conv.status } : {}),
      leadId: conv.leadId ?? lead.id, ...(m.subject ? { subject: m.subject } : {}),
      // A thread first seen through imported history has no patient yet: link it on the first live message.
      ...(!conv.patientId ? { patientId, assignedToId: conv.assignedToId ?? lead.ownerId } : {}),
    },
  });
  await logActivity(prisma, lead.id, null, m.kind === "CALL_LOG" ? "CALL" : "MESSAGE", `${m.kind === "CALL_LOG" ? "Call" : "Message"} ${direction === "INBOUND" ? "received" : "recorded"} via ${m.channel.toLowerCase()}`, { metadata: { conversationId: conv.id } });
  // "STOP" (and its equivalents) from the patient is a permanent opt-out of automated messages.
  if (m.noReply) { /* shown in the chat, nothing to answer */ }
  else if (direction === "INBOUND" && isStopMessage(m.body)) await optOutPatient(patientId, `inbound ${m.channel.toLowerCase()}: "${m.body.trim().slice(0, 40)}"`);
  else if (direction === "INBOUND" && m.kind !== "CALL_LOG") {
    // Any reply stops automatic follow-ups and reopens a Dormant/Dead lead; then the AI reads the message.
    await onPatientReply(lead).catch((err) => logger.error({ error: (err as Error).message }, "Follow-up cancellation failed"));
    const fresh = await prisma.lead.findUnique({ where: { id: lead.id }, select: { id: true, patientId: true, aiMode: true, aiPausedAt: true } });
    // Content WhatsApp held back often follows within seconds: give it a moment so the AI answers the real message.
    if (fresh) await queueInboundForAi(messageId, fresh, m.withheld ? 60_000 : 0);
    emitAutomationEvent("MESSAGE_RECEIVED", { leadId: lead.id, patientId, entityType: "Lead", entityId: lead.id, eventId: messageId, data: { messageId, conversationId: conv.id, channel: m.channel, kind: m.kind ?? "TEXT" } });
  }
  await touchSync(m.channel);

  realtime.conversationEvent(isNewConversation ? "conversation:new" : "message:new", { id: conv.id, assignedToId: conv.assignedToId, leadOwnerId: lead.ownerId });
  return { duplicate: false, conversationId: conv.id, leadId: lead.id };
}

/** Lead sources for Lead Ads, by placement: Instagram placements are "Instagram Ads". Created when missing. */
export const AD_SOURCE_NAME: Record<"FACEBOOK" | "INSTAGRAM", string> = { FACEBOOK: "Facebook / Meta Ads", INSTAGRAM: "Instagram Ads" };
const META_AUTO_SOURCES = ["Facebook / Meta Ads", "Instagram Ads", "Instagram", "Facebook"];

async function adSourceId(channel: Channel) {
  if (channel !== "FACEBOOK" && channel !== "INSTAGRAM") return undefined;
  const src = await prisma.leadSource.upsert({ where: { name: AD_SOURCE_NAME[channel] }, update: {}, create: { name: AD_SOURCE_NAME[channel], channel } });
  return src.id;
}

/**
 * Files an existing Lead Ads lead under the placement Meta reports (fb / ig). A source someone set by hand
 * (anything other than the automatic Meta sources) is kept. Returns true when the lead was changed.
 */
export async function applyLeadPlacement(leadId: string, channel: "FACEBOOK" | "INSTAGRAM") {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, select: { channel: true, source: { select: { id: true, name: true } } } });
  if (!lead || !["FACEBOOK", "INSTAGRAM"].includes(lead.channel)) return false;
  if (lead.source && !META_AUTO_SOURCES.includes(lead.source.name)) return false;
  const sourceId = await adSourceId(channel);
  if (lead.channel === channel && lead.source?.id === sourceId) return false;
  await prisma.lead.update({ where: { id: leadId }, data: { channel, sourceId } });
  return true;
}

/** silent: imported earlier leads – no "new lead" notification, and the lead keeps its submission date. */
export async function processInboundLead(l: InboundLead, opts: { silent?: boolean } = {}) {
  const isAd = l.externalRef.startsWith("fb-leadgen:") && (l.channel === "FACEBOOK" || l.channel === "INSTAGRAM");
  const existing = await prisma.lead.findUnique({ where: { externalRef: l.externalRef } });
  if (existing) {
    // Earlier imports filed every ad lead under Facebook: file it under the placement Meta reports.
    const updated = isAd ? await applyLeadPlacement(existing.id, l.channel as "FACEBOOK" | "INSTAGRAM") : false;
    return { duplicate: true, leadId: existing.id, updated };
  }
  let campaignId: string | null = null;
  if (l.campaignExternalId) {
    const c = await prisma.campaign.upsert({
      where: { externalId: l.campaignExternalId },
      update: {},
      create: { externalId: l.campaignExternalId, name: l.campaignName ?? `Meta campaign ${l.campaignExternalId}`, channel: l.channel },
    });
    campaignId = c.id;
  }
  const patient = await findOrCreatePatient({ contactName: l.fullName, phone: l.phone, email: l.email });
  if (l.country && !patient.country) await prisma.patient.update({ where: { id: patient.id }, data: { country: l.country } });
  const sourceId = isAd ? await adSourceId(l.channel) : undefined;
  const lead = await createLead(null, { patientId: patient.id, channel: l.channel, ...(sourceId ? { sourceId } : {}), campaignId, enquiry: l.enquiry, allowDuplicate: true, externalRef: l.externalRef, suppressAutomation: !!opts.silent });
  if (opts.silent) {
    if (l.submittedAt) await prisma.lead.update({ where: { id: lead.id }, data: { createdAt: l.submittedAt } });
  } else {
    await notifyPermissionHolders("leads.assign", { type: "lead.new", title: l.channel === "INSTAGRAM" ? "New Instagram Ads lead" : "New Meta Lead Ad submission", body: `${lead.patient.fullName} (${lead.code})`, link: `/leads/${lead.id}` });
  }
  await touchSync(l.channel);
  return { duplicate: false, leadId: lead.id, updated: false };
}

// Meta does not deliver status webhooks in order (a late "sent" can arrive after "delivered"), so a status only moves forward.
const EARLIER_STATUSES: Record<StatusUpdate["status"], ("QUEUED" | "SENT" | "DELIVERED" | "FAILED")[]> = {
  SENT: ["QUEUED"],
  DELIVERED: ["QUEUED", "SENT", "FAILED"],
  READ: ["QUEUED", "SENT", "DELIVERED", "FAILED"],
  FAILED: ["QUEUED", "SENT"],
};

export async function applyStatusUpdates(updates: StatusUpdate[]) {
  const changed = new Set<string>();
  for (const u of updates) {
    if (u.externalId) {
      const targets = await prisma.message.findMany({
        where: { externalId: u.externalId, direction: "OUTBOUND", status: { in: EARLIER_STATUSES[u.status] }, ...(u.channel ? { conversation: { channel: u.channel } } : {}) },
        select: { id: true, conversationId: true },
      });
      if (targets.length) {
        await prisma.message.updateMany({
          where: { id: { in: targets.map((t) => t.id) } },
          data: {
            status: u.status,
            ...(u.status === "FAILED" ? { errorMessage: u.error ?? "Not delivered" } : u.status === "DELIVERED" || u.status === "READ" ? { errorMessage: null } : {}),
            ...(u.status === "READ" ? { readAt: new Date() } : {}),
          },
        });
        targets.forEach((t) => changed.add(t.conversationId));
      }
    }
    if (u.threadId && ["FACEBOOK", "INSTAGRAM"].includes(u.channel ?? "") && u.status === "READ" && u.timestamp) {
      const where = { conversation: { channel: u.channel, externalThreadId: u.threadId }, direction: "OUTBOUND" as const, createdAt: { lte: u.timestamp }, status: { in: ["SENT" as const, "DELIVERED" as const] } };
      const targets = await prisma.message.findMany({ where, select: { conversationId: true }, distinct: ["conversationId"] });
      if (targets.length) {
        await prisma.message.updateMany({ where, data: { status: "READ", readAt: new Date() } });
        targets.forEach((t) => changed.add(t.conversationId));
      }
    }
  }
  // Refresh the open chat so the ticks change without a page reload.
  if (!changed.size) return;
  const convs = await prisma.conversation.findMany({ where: { id: { in: [...changed] } }, select: { id: true, assignedToId: true, lead: { select: { ownerId: true } } } });
  for (const c of convs) realtime.conversationEvent("conversation:updated", { id: c.id, assignedToId: c.assignedToId, leadOwnerId: c.lead?.ownerId }, { messageStatus: true });
}

/** Runs a handler for a logged event, recording success / failure for retry. */
export async function runLogged(logId: string, fn: () => Promise<unknown>) {
  try {
    await fn();
    await markLog(logId, "PROCESSED");
  } catch (e) {
    logger.error({ logId, error: e instanceof Error ? e.message.slice(0, 500) : "Unknown integration error" }, "Integration event failed");
    await markLog(logId, "FAILED", (e as Error).message);
  }
}

export async function handleLeadgen(items: { leadgenId: string; campaignId?: string; pageId?: string }[]) {
  const { creds } = await getCredentials("FACEBOOK");
  if (!creds.pageAccessToken) throw new IntegrationError("Facebook page access token not configured – cannot fetch lead details");
  for (const it of items) {
    if (it.pageId && creds.pageId && it.pageId !== creds.pageId) {
      throw new IntegrationError("Lead Ads event came from a different Facebook Page than the configured Page");
    }
    const lead = await fetchLeadgen(it.leadgenId, creds.pageAccessToken, it.campaignId);
    await processInboundLead(lead);
  }
}

export interface WebsiteLeadInput {
  fullName: string;
  email?: string;
  phone?: string;
  country?: string;
  city?: string;
  enquiry?: string;
  notes?: string;
  externalRef?: string;
  /** Lead source name when it is known ("Google Ads"); otherwise the lead is filed under Website. */
  sourceName?: string;
}

const SAME_FORM_MS = 10 * 60_000;

/** Creates a patient (or matches an existing one by phone/email) and opens a WEBSITE lead. */
export async function handleWebsiteLead(input: WebsiteLeadInput & Pick<FormLead, "source">, opts: { silent?: boolean } = {}) {
  if (input.externalRef) {
    const existing = await prisma.lead.findUnique({ where: { externalRef: input.externalRef } });
    if (existing) return { duplicate: true, leadId: existing.id, code: existing.code };
  }
  const patient = await findOrCreatePatient({ contactName: input.fullName, phone: input.phone, email: input.email });
  const updates: Prisma.PatientUpdateInput = {};
  if (input.country && !patient.country) updates.country = input.country;
  if (input.city && !patient.city) updates.city = input.city;
  if (Object.keys(updates).length) await prisma.patient.update({ where: { id: patient.id }, data: updates });
  // One form can reach the CRM twice (webhook and email): the second copy joins the first lead.
  const at = input.source ? new Date(input.source.timestamp).getTime() : Date.now();
  const twin = await prisma.lead.findFirst({
    where: { patientId: patient.id, channel: "WEBSITE", deletedAt: null, createdAt: { gte: new Date(at - SAME_FORM_MS), lte: new Date(at + SAME_FORM_MS) } },
    orderBy: { createdAt: "desc" }, select: { id: true, code: true },
  });
  if (twin) {
    await showWebsiteLeadInInbox(twin.id, input, opts);
    return { duplicate: true, leadId: twin.id, code: twin.code };
  }
  const source = input.sourceName
    ? await prisma.leadSource.upsert({ where: { name: input.sourceName }, update: {}, create: { name: input.sourceName, channel: "WEBSITE" } })
    : null;
  const lead = await createLead(null, {
    patientId: patient.id,
    channel: "WEBSITE",
    ...(source ? { sourceId: source.id } : {}),
    enquiry: input.enquiry?.slice(0, 2000),
    notes: input.notes?.slice(0, 5000),
    allowDuplicate: true,
    ...(input.externalRef ? { externalRef: input.externalRef } : {}),
    suppressAutomation: !!opts.silent,
  });
  if (!opts.silent) {
    await notifyPermissionHolders("leads.assign", {
      type: "lead.new",
      title: source ? `New ${source.name} lead` : "New website enquiry",
      body: `${lead.patient.fullName} (${lead.code})`,
      link: `/leads/${lead.id}`,
    });
  }
  // The enquiry also shows in the inbox. A problem there must not lose the lead.
  await showWebsiteLeadInInbox(lead.id, input, opts).catch((e) => logger.error({ leadId: lead.id, error: (e as Error).message }, "Website lead not shown in the inbox"));
  await touchSync("WEBSITE");
  return { duplicate: false, leadId: lead.id, code: lead.code };
}

/**
 * A website-form email (subject "[New Lead] …") read from the connected inbox becomes a WEBSITE lead. The email's
 * Message-ID is the lead's externalRef, so the same email never creates two leads (inbox and sent copies included).
 * Returns true when a new lead was created.
 */
export async function importFormLeadEmail(l: FormLead, opts: { silent?: boolean } = {}) {
  if (await prisma.lead.findUnique({ where: { externalRef: l.externalRef }, select: { id: true } })) return false;
  const log = await recordInbound("WEBSITE", "website.lead", l.externalRef, l);
  if (!log) return false;
  let created = false;
  await runLogged(log.id, async () => {
    const r = await handleWebsiteLead(l, opts);
    created = !r.duplicate;
  });
  return created;
}

/**
 * Files a website or Google Ads enquiry in the inbox as a conversation with the patient, linked to the new lead:
 * under Gmail when an email address was given, otherwise under WhatsApp with the phone number.
 */
async function showWebsiteLeadInInbox(leadId: string, l: WebsiteLeadInput & Pick<FormLead, "source">, opts: { silent?: boolean }) {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, include: { patient: { select: { fullName: true, email: true, phone: true, whatsappNumber: true } } } });
  if (!lead) return;
  const email = lead.patient.email || normalizeEmail(l.email);
  const phone = lead.patient.whatsappNumber || lead.patient.phone;
  const handle = email || phone;
  if (!handle) return;
  const channel: Channel = email ? "GMAIL" : "WHATSAPP";
  const timestamp = l.source ? new Date(l.source.timestamp) : new Date();
  const details = l.source?.body || [
    `Name: ${l.fullName}`, l.phone && `Phone: ${l.phone}`, l.email && `Email: ${l.email}`, l.country && `Country: ${l.country}`, l.city && `City: ${l.city}`,
    l.enquiry && `\n${l.enquiry}`, l.notes && `\n${l.notes}`,
  ].filter(Boolean).join("\n");
  const title = l.sourceName ? `${l.sourceName} enquiry` : "Website enquiry";
  const subject = (l.source?.subject ?? "").replace(/^\W*\[\s*new\s+(lead|enquiry|inquiry)\s*\]\s*/i, "").trim() || `Your enquiry with LWE (${lead.code})`;
  const latest = { lastMessageAt: timestamp, lastMessagePreview: `${title}: ${details}`.slice(0, 160) };
  const unread = opts.silent ? 0 : 1;
  const where = { channel_externalThreadId: { channel, externalThreadId: email ? `new:${email}:${lead.code}` : handle.replace(/^\+/, "") } };
  const existing = await prisma.conversation.findUnique({ where });
  const conv = existing ?? await prisma.conversation.create({
    data: {
      ...where.channel_externalThreadId, patientId: lead.patientId, leadId: lead.id, contactName: lead.patient.fullName, contactHandle: handle,
      subject: email ? subject : null, assignedToId: lead.ownerId, status: opts.silent ? "RESOLVED" : "OPEN", unreadCount: unread, ...latest,
      // WhatsApp's 24-hour window opens only when the patient writes on WhatsApp, not by a form.
      ...(email ? { lastInboundAt: timestamp } : {}),
    },
  });
  await prisma.message.create({
    data: { conversationId: conv.id, direction: "INBOUND", kind: email ? "EMAIL" : "TEXT", body: `${title} form\n\n${details}`, status: "RECEIVED", externalId: l.externalRef ?? `web-lead:${lead.id}`, createdAt: timestamp },
  }).catch((e) => { if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e; });
  if (existing && !opts.silent) await prisma.conversation.update({ where: { id: conv.id }, data: { ...latest, unreadCount: { increment: 1 }, status: "OPEN", leadId: existing.leadId ?? lead.id, patientId: existing.patientId ?? lead.patientId } });
  await touchSync(channel);
  if (!opts.silent) realtime.conversationEvent(existing ? "message:new" : "conversation:new", { id: conv.id, assignedToId: conv.assignedToId, leadOwnerId: lead.ownerId });
}

/** One email that cannot be stored is logged as a failed event (it can be retried) and never holds up the others. */
async function importEmail(m: InboundMessage) {
  try {
    await processInboundMessage(m);
  } catch (e) {
    logger.error({ error: (e as Error).message }, "Email could not be stored");
    const log = await recordInbound("GMAIL", "message", m.externalEventId, m);
    if (log) await markLog(log.id, "FAILED", (e as Error).message);
  }
}

export async function handleGmailPush(historyId: string) {
  if (!(await isConnected("GMAIL"))) throw new IntegrationError("Gmail is disconnected");
  const { creds } = await getCredentials("GMAIL");
  if (!isComplete("GMAIL", creds)) throw new IntegrationError("Gmail credentials are not configured");
  const conn = await prisma.channelConnection.findUniqueOrThrow({ where: { channel: "GMAIL" } });
  const cfg = (conn.config ?? {}) as { lastHistoryId?: string };
  const start = cfg.lastHistoryId ?? historyId;
  const { messages, formLeads, latestHistoryId } = await fetchGmailHistory(creds, start);
  for (const m of messages) await importEmail(m);
  for (const l of formLeads) await importFormLeadEmail(l);
  await prisma.channelConnection.update({ where: { channel: "GMAIL" }, data: { config: { ...cfg, lastHistoryId: latestHistoryId } } });
}

let gmailPoll: Promise<void> | undefined;

/**
 * Without a Pub/Sub topic Gmail cannot push new mail, so the scheduler polls the mailbox history instead
 * (about once a minute). The first run only records the current position; older mail is not imported.
 */
export async function pollGmailIfNeeded() {
  if (gmailPoll) return gmailPoll;
  gmailPoll = (async () => {
    const row = await prisma.channelConnection.findUnique({ where: { channel: "GMAIL" } });
    if (row?.status !== "CONNECTED") return;
    const { creds } = await getCredentials("GMAIL");
    if (!isComplete("GMAIL", creds)) return;
    if (usesAppPassword(creds)) {
      const cfg = (row.config ?? {}) as { imapUidValidity?: string; imapLastUid?: number };
      const { messages, formLeads, cursor } = await pollImapInbox(creds, { uidValidity: cfg.imapUidValidity, lastUid: cfg.imapLastUid });
      for (const m of messages) await importEmail(m);
      for (const l of formLeads) await importFormLeadEmail(l);
      if (cursor.lastUid !== cfg.imapLastUid || cursor.uidValidity !== cfg.imapUidValidity) {
        await prisma.channelConnection.update({ where: { channel: "GMAIL" }, data: { config: { ...cfg, imapUidValidity: cursor.uidValidity, imapLastUid: cursor.lastUid } } });
      }
      return;
    }
    if (creds.pubsubTopic || !creds.refreshToken) return;
    const cfg = (row.config ?? {}) as { lastHistoryId?: string };
    const resetTo = async () => {
      const latest = await gmailCurrentHistoryId(creds);
      await prisma.channelConnection.update({ where: { channel: "GMAIL" }, data: { config: { ...cfg, lastHistoryId: latest } } });
    };
    if (!cfg.lastHistoryId) return resetTo();
    try {
      await handleGmailPush(cfg.lastHistoryId);
    } catch (e) {
      // Gmail keeps history for about a week; after a long outage start again from now.
      if (e instanceof IntegrationError && e.status === 404) return resetTo();
      throw e;
    }
  })().finally(() => { gmailPoll = undefined; });
  return gmailPoll;
}

let gmailWatchRenewal: Promise<void> | undefined;

export async function renewGmailWatchIfNeeded() {
  if (gmailWatchRenewal) return gmailWatchRenewal;
  gmailWatchRenewal = (async () => {
    const row = await prisma.channelConnection.findUnique({ where: { channel: "GMAIL" } });
    if (row?.status !== "CONNECTED") return;
    const config = (row.config ?? {}) as { lastHistoryId?: string; watchExpiration?: string };
    if (Number(config.watchExpiration ?? 0) > Date.now() + 24 * 60 * 60_000) return;
    const { creds } = await getCredentials("GMAIL");
    if (!creds.pubsubTopic) return;
    const watch = await startGmailWatch(creds);
    if (watch) {
      await prisma.channelConnection.update({
        where: { channel: "GMAIL" },
        data: { config: { ...config, watchExpiration: watch.expiration } },
      });
    }
  })().finally(() => { gmailWatchRenewal = undefined; });
  return gmailWatchRenewal;
}

// ───────────────────────── Outbound ─────────────────────────

/** user: the employee sending, or null for automatic (scheduled) messages. */
/** What each channel accepts as attachments; checked before anything is sent. */
export function checkAttachments(channel: Channel, files: Pick<OutboundAttachment, "name" | "mimeType" | "size">[]) {
  const mb = (n: number) => n * 1024 * 1024;
  const media = (f: { mimeType: string }) => /^(image|video|audio)\//.test(f.mimeType);
  if (channel === "WHATSAPP") {
    if (files.length > 1) throw ApiError.badRequest("WhatsApp sends one file per message");
    if (!/^(image|application)\//.test(files[0].mimeType)) throw ApiError.badRequest("WhatsApp attachments must be an image or a document (PDF, Word, Excel…)");
    if (files[0].size > mb(files[0].mimeType.startsWith("image/") ? 5 : 100)) throw ApiError.badRequest("This file is too large for WhatsApp (images 5 MB, documents 100 MB)");
  } else if (channel === "INSTAGRAM") {
    if (files.length > 3) throw ApiError.badRequest("Send at most 3 files at once on Instagram");
    const bad = files.find((f) => !media(f));
    if (bad) throw ApiError.badRequest(`Instagram only accepts images, videos and audio, not ${bad.name}. Send documents by WhatsApp or email.`);
    if (files.some((f) => f.size > mb(f.mimeType.startsWith("image/") ? 8 : 25))) throw ApiError.badRequest("This file is too large for Instagram (images 8 MB, video and audio 25 MB)");
  } else if (channel === "FACEBOOK") {
    if (files.length > 3) throw ApiError.badRequest("Send at most 3 files at once on Facebook");
    if (files.some((f) => f.size > mb(25))) throw ApiError.badRequest("Facebook attachments must be 25 MB or less");
  } else if (channel === "GMAIL") {
    if (files.reduce((n, f) => n + f.size, 0) > mb(18)) throw ApiError.badRequest("Email attachments must total 18 MB or less");
  } else {
    throw ApiError.badRequest(`Attachments cannot be sent through ${channel.toLowerCase()}`);
  }
}

export async function sendViaChannel(
  user: Pick<AuthUser, "id"> | null,
  conversationId: string,
  body: string,
  files?: OutboundAttachment[],
  attachmentRefs?: Prisma.InputJsonValue,
  /** Email only: recipient and subject typed by the user instead of the conversation's, and extras around the text. */
  email?: { to?: string; subject?: string; blocks?: EmailBlocks },
) {
  const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
  const emailTo = conv.channel === "GMAIL" ? email?.to?.trim() || conv.contactHandle : conv.contactHandle;
  const emailSubject = conv.channel === "GMAIL" && email?.subject?.trim() ? email.subject.trim() : conv.subject;
  const adapter = getAdapter(conv.channel);
  if (!adapter?.send) throw ApiError.badRequest(`Sending messages is not supported for ${conv.channel.toLowerCase()}`);
  if (files?.length) checkAttachments(conv.channel, files);
  // Instagram downloads attachments from a link instead of taking an upload.
  const outFiles = conv.channel === "INSTAGRAM" ? files?.map((f) => ({ ...f, url: signedFileUrl(f) })) : files;
  if (!(await isConnected(conv.channel))) {
    throw new ApiError(409, `${adapter.label} is not connected. Configure it in Settings › Channels, or add this as an internal note.`, "CHANNEL_NOT_CONNECTED");
  }
  const { creds } = await getCredentials(conv.channel);
  const msg = await prisma.message.create({
    data: {
      conversationId,
      direction: "OUTBOUND",
      kind: conv.channel === "GMAIL" ? "EMAIL" : files?.length ? "MEDIA" : "TEXT",
      body,
      status: "QUEUED",
      senderUserId: user?.id ?? null,
      ...(attachmentRefs ? { attachments: attachmentRefs } : {}),
    },
  });
  const log = await prisma.integrationLog.create({ data: { channel: conv.channel, direction: "OUTBOUND", eventType: "message.send", payload: { messageId: msg.id, conversationId } } });
  try {
    const exactSubject = !!email?.subject?.trim();
    // Every email to a patient or partner passes here, so this is the one place that adds the company layout.
    const branded = conv.channel === "GMAIL"
      ? await brandedEmail({ text: body, subject: emailSubject, fresh: exactSubject || conv.externalThreadId.startsWith("new:"), files, blocks: email?.blocks, mailbox: creds.address })
      : {};
    const r = await adapter.send(creds, { threadId: conv.externalThreadId, contactHandle: emailTo, subject: emailSubject, exactSubject, ...branded }, body, outFiles);
    await markLog(log.id, "PROCESSED");
    try {
      return await prisma.message.update({ where: { id: msg.id }, data: { status: "SENT", externalId: r.externalId ?? null } });
    } catch (e) {
      // The provider's echo of this very message got stored first: drop that copy and keep ours.
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") || !r.externalId) throw e;
      await prisma.message.deleteMany({ where: { conversationId, externalId: r.externalId, id: { not: msg.id }, senderUserId: null } });
      return prisma.message.update({ where: { id: msg.id }, data: { status: "SENT", externalId: r.externalId } });
    }
  } catch (e) {
    await markLog(log.id, "FAILED", (e as Error).message);
    const failed = await prisma.message.update({ where: { id: msg.id }, data: { status: "FAILED", errorMessage: (e as Error).message.slice(0, 500) } });
    // A 4xx from the provider means it was not sent. A network error or 5xx may still have delivered it.
    const uncertain = !(e instanceof IntegrationError && e.status !== undefined && e.status < 500);
    return Object.assign(failed, { uncertain });
  }
}

export async function placeTwilioCall(user: Pick<AuthUser, "id">, conversationId: string, retryOf?: string) {
  const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId }, include: { patient: { select: { phone: true } } } });
  if (conv.channel !== "PHONE") throw ApiError.badRequest("Calls can only be placed from a phone conversation");
  if (!(await isConnected("PHONE"))) throw new ApiError(409, "Twilio Voice is not connected. Configure it in Settings › Channels.", "CHANNEL_NOT_CONNECTED");
  if (retryOf) {
    const failed = await prisma.message.findFirst({ where: { id: retryOf, conversationId, direction: "OUTBOUND", kind: "CALL_LOG", status: "FAILED" } });
    if (!failed) throw ApiError.notFound("Failed call");
  }

  const { creds } = await getCredentials("PHONE");
  const agent = await prisma.user.findUnique({ where: { id: user.id }, select: { phone: true } });
  const patientNumber = conv.contactHandle || conv.patient?.phone;
  if (!patientNumber) throw ApiError.badRequest("The patient does not have a phone number");
  if (!agent?.phone) throw ApiError.badRequest("Add your E.164 phone number to your profile before placing a call");

  const msg = await prisma.message.create({
    data: {
      conversationId,
      direction: "OUTBOUND",
      kind: "CALL_LOG",
      body: `${retryOf ? "Retry call" : "Outbound call"} to ${conv.contactName}\nCall status: queued`,
      status: "QUEUED",
      senderUserId: user.id,
    },
  });
  const log = await prisma.integrationLog.create({
    data: {
      channel: "PHONE",
      direction: "OUTBOUND",
      eventType: "call.create",
      payload: { messageId: msg.id, conversationId, ...(retryOf ? { retryOf } : {}) },
    },
  });
  const callback = (path: string) => twilioPublicUrl(`${path}?messageId=${encodeURIComponent(msg.id)}`);
  try {
    const call = await createTwilioCall(creds, {
      to: patientNumber,
      agentPhone: agent.phone,
      messageId: msg.id,
      statusCallbackUrl: callback("/api/webhooks/phone/twilio/status"),
      recordingCallbackUrl: callback("/api/webhooks/phone/twilio/recording"),
    });
    await markLog(log.id, "PROCESSED");
    const sent = await prisma.message.update({ where: { id: msg.id }, data: { externalId: call.externalId, status: "SENT" } });
    await prisma.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: new Date(), lastMessagePreview: sent.body.slice(0, 160) } });
    return sent;
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : "Twilio call could not be started";
    await markLog(log.id, "FAILED", message);
    return prisma.message.update({ where: { id: msg.id }, data: { status: "FAILED", errorMessage: message } });
  }
}

export async function updateTwilioCallMessage(
  messageId: string,
  update: { status?: string; duration?: string; recordingUrl?: string; error?: string; note?: string },
) {
  const message = await prisma.message.findFirst({
    where: { id: messageId, kind: "CALL_LOG", conversation: { channel: "PHONE" } },
    include: { conversation: { select: { id: true, assignedToId: true, lead: { select: { ownerId: true } } } } },
  });
  if (!message) throw new IntegrationError("Call log is not yet available for this Twilio callback; retry the event", true);
  const lines = message.body.split("\n").filter((line) => !/^(Call status|Duration|Recording):/.test(line));
  if (update.status) lines.push(`Call status: ${update.status}`);
  if (update.duration) lines.push(`Duration: ${update.duration}`);
  if (update.recordingUrl) lines.push(`Recording: ${update.recordingUrl}`);
  if (update.note) lines.push(`IVR selection: ${update.note}`);
  const failed = ["busy", "failed", "no-answer", "canceled"].includes((update.status ?? "").toLowerCase());
  const updated = await prisma.message.update({
    where: { id: message.id },
    data: {
      body: lines.join("\n"),
      ...(failed ? { status: "FAILED" } : update.status ? { status: "LOGGED" } : {}),
      ...(update.error ? { errorMessage: update.error.slice(0, 500) } : {}),
    },
  });
  realtime.conversationEvent("message:new", {
    id: message.conversation.id,
    assignedToId: message.conversation.assignedToId,
    leadOwnerId: message.conversation.lead?.ownerId,
  }, { messageId: updated.id });
}
