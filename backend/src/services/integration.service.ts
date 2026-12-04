import { Prisma, type Channel } from "@prisma/client";
import { env } from "../config/env.js";
import { logger } from "../config/logger.js";
import { prisma } from "../config/prisma.js";
import { getAdapter, INTEGRATED_CHANNELS } from "../integrations/registry.js";
import { fetchLeadgen } from "../integrations/meta.js";
import { fetchGmailHistory } from "../integrations/gmail.js";
import { IntegrationError, type Credentials, type InboundLead, type InboundMessage, type StatusUpdate } from "../integrations/types.js";
import type { AuthUser } from "../models/types.js";
import { realtime } from "../realtime/socket.js";
import { decryptJson, encryptJson } from "../utils/crypto.js";
import { ApiError } from "../utils/errors.js";
import { normalizeEmail, normalizePhone } from "../utils/phone.js";
import { nextCode } from "../utils/sequence.js";
import { CLOSED_LOST, createLead, logActivity } from "./lead.service.js";
import { notifyPermissionHolders } from "./notification.service.js";

// ───────────────────────── Credentials & connection status ─────────────────────────

/** DB-stored (encrypted) credentials take precedence over environment variables. */
export async function getCredentials(channel: Channel): Promise<{ creds: Credentials; source: Record<string, "db" | "env"> }> {
  const adapter = getAdapter(channel);
  const conn = await prisma.channelConnection.findUnique({ where: { channel } });
  const stored = decryptJson<Credentials>(conn?.credentialsEncrypted) ?? {};
  const creds: Credentials = {};
  const source: Record<string, "db" | "env"> = {};
  for (const f of adapter?.credentialFields ?? []) {
    const fromDb = stored[f.key];
    const fromEnv = env.blank(process.env[f.envVar]);
    if (fromDb) { creds[f.key] = fromDb; source[f.key] = "db"; }
    else if (fromEnv) { creds[f.key] = fromEnv; source[f.key] = "env"; }
  }
  return { creds, source };
}

const isComplete = (channel: Channel, creds: Credentials) =>
  (getAdapter(channel)?.credentialFields ?? []).filter((f) => !f.optional).every((f) => !!creds[f.key]);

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
  }
  if (channel === "GMAIL" && !creds.pubsubToken) w.push("Pub/Sub verify token is not set – incoming Gmail push requests will be rejected.");
  return w;
}

/** Meta webhook secrets for one channel (DB value first, then env). */
export async function getWebhookSecrets(channel: Channel) {
  const { creds } = await getCredentials(channel);
  return { appSecret: creds.appSecret, verifyToken: creds.verifyToken, pubsubToken: creds.pubsubToken, webhookSecret: creds.webhookSecret };
}

export async function listConnections() {
  await ensureConnectionRows();
  const rows = await prisma.channelConnection.findMany({ where: { channel: { in: INTEGRATED_CHANNELS } } });
  return Promise.all(
    INTEGRATED_CHANNELS.map(async (channel) => {
      const row = rows.find((r) => r.channel === channel)!;
      const adapter = getAdapter(channel)!;
      const { creds, source } = await getCredentials(channel);
      const configured = isComplete(channel, creds);
      return {
        channel,
        label: adapter.label,
        status: configured ? row.status : row.status === "DISCONNECTED" ? "DISCONNECTED" : "NOT_CONFIGURED",
        displayName: row.displayName,
        accountId: row.accountId,
        lastVerifiedAt: row.lastVerifiedAt,
        lastSyncAt: row.lastSyncAt,
        lastError: row.lastError,
        configured,
        webhookUrl: `${env.PUBLIC_API_URL.replace(/\/$/, "")}${adapter.webhookPath}`,
        docsUrl: adapter.docsUrl,
        warnings: webhookWarnings(channel, creds),
        fields: adapter.credentialFields.map((f) => ({
          key: f.key,
          label: f.label,
          secret: f.secret,
          envVar: f.envVar,
          optional: !!f.optional,
          hasValue: !!creds[f.key],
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
  const result = await adapter.verify(creds);
  await prisma.channelConnection.update({
    where: { channel },
    data: result.ok
      ? { status: "CONNECTED", lastVerifiedAt: new Date(), lastError: null, displayName: result.displayName, accountId: result.accountId ?? creds.address ?? null }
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
  const stored = decryptJson<Credentials>(conn.credentialsEncrypted) ?? {};
  for (const f of adapter.credentialFields) {
    const v = values[f.key];
    if (v === null) delete stored[f.key];
    else if (typeof v === "string" && v.trim()) stored[f.key] = v.trim(); // blank = keep existing
  }
  await prisma.channelConnection.update({ where: { channel }, data: { credentialsEncrypted: encryptJson(stored), status: "PENDING" } });
  return verifyConnection(channel);
}

export async function disconnect(channel: Channel) {
  await prisma.channelConnection.update({ where: { channel }, data: { credentialsEncrypted: null, status: "DISCONNECTED", lastError: null, displayName: null } });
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

export async function processInboundMessage(m: InboundMessage) {
  let conv = await prisma.conversation.findUnique({ where: { channel_externalThreadId: { channel: m.channel, externalThreadId: m.threadId } } });
  const isNewConversation = !conv;
  let patientId = conv?.patientId ?? null;
  if (!patientId) patientId = (await findOrCreatePatient(m)).id;

  const { lead } = await ensureOpenLead(patientId, m.channel, m.body);

  if (!conv) {
    conv = await prisma.conversation.create({
      data: {
        channel: m.channel, externalThreadId: m.threadId, patientId, leadId: lead.id,
        contactName: m.contactName, contactHandle: m.contactHandle, subject: m.subject, assignedToId: lead.ownerId,
      },
    });
  }
  try {
    await prisma.message.create({
      data: {
        conversationId: conv.id, direction: "INBOUND", kind: m.kind ?? "TEXT", body: m.body,
        attachments: m.attachments as Prisma.InputJsonValue | undefined, status: "RECEIVED", externalId: m.externalEventId, createdAt: m.timestamp,
      },
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { duplicate: true, conversationId: conv.id };
    throw e;
  }
  conv = await prisma.conversation.update({
    where: { id: conv.id },
    data: {
      unreadCount: { increment: 1 }, lastMessageAt: m.timestamp, lastMessagePreview: m.body.slice(0, 160),
      status: conv.status === "RESOLVED" || conv.status === "CLOSED" ? "OPEN" : conv.status,
      leadId: conv.leadId ?? lead.id, ...(m.subject ? { subject: m.subject } : {}),
    },
  });
  await logActivity(prisma, lead.id, null, m.kind === "CALL_LOG" ? "CALL" : "MESSAGE", `${m.kind === "CALL_LOG" ? "Call" : "Message"} received via ${m.channel.toLowerCase()}`, { metadata: { conversationId: conv.id } });
  await touchSync(m.channel);

  realtime.conversationEvent(isNewConversation ? "conversation:new" : "message:new", { id: conv.id, assignedToId: conv.assignedToId, leadOwnerId: lead.ownerId });
  return { duplicate: false, conversationId: conv.id, leadId: lead.id };
}

export async function processInboundLead(l: InboundLead) {
  const existing = await prisma.lead.findUnique({ where: { externalRef: l.externalRef } });
  if (existing) return { duplicate: true, leadId: existing.id };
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
  const lead = await createLead(null, { patientId: patient.id, channel: l.channel, campaignId, enquiry: l.enquiry, allowDuplicate: true, externalRef: l.externalRef });
  await notifyPermissionHolders("leads.assign", { type: "lead.new", title: "New Meta Lead Ad submission", body: `${lead.patient.fullName} (${lead.code})`, link: `/leads/${lead.id}` });
  await touchSync(l.channel);
  return { duplicate: false, leadId: lead.id };
}

export async function applyStatusUpdates(updates: StatusUpdate[]) {
  for (const u of updates) {
    await prisma.message.updateMany({ where: { externalId: u.externalId, direction: "OUTBOUND" }, data: { status: u.status, ...(u.error ? { errorMessage: u.error } : {}) } });
  }
}

/** Runs a handler for a logged event, recording success / failure for retry. */
export async function runLogged(logId: string, fn: () => Promise<unknown>) {
  try {
    await fn();
    await markLog(logId, "PROCESSED");
  } catch (e) {
    logger.error({ err: e, logId }, "Integration event failed");
    await markLog(logId, "FAILED", (e as Error).message);
  }
}

export async function handleLeadgen(items: { leadgenId: string; campaignId?: string }[]) {
  const { creds } = await getCredentials("FACEBOOK");
  if (!creds.pageAccessToken) throw new IntegrationError("Facebook page access token not configured – cannot fetch lead details");
  for (const it of items) {
    const lead = await fetchLeadgen(it.leadgenId, creds.pageAccessToken, it.campaignId);
    await processInboundLead(lead);
  }
}

export async function handleGmailPush(historyId: string) {
  const { creds } = await getCredentials("GMAIL");
  if (!isComplete("GMAIL", creds)) throw new IntegrationError("Gmail credentials are not configured");
  const conn = await prisma.channelConnection.findUniqueOrThrow({ where: { channel: "GMAIL" } });
  const cfg = (conn.config ?? {}) as { lastHistoryId?: string };
  const start = cfg.lastHistoryId ?? historyId;
  const { messages, latestHistoryId } = await fetchGmailHistory(creds, start);
  for (const m of messages) await processInboundMessage(m);
  await prisma.channelConnection.update({ where: { channel: "GMAIL" }, data: { config: { ...cfg, lastHistoryId: latestHistoryId } } });
}

// ───────────────────────── Outbound ─────────────────────────

/** user: the employee sending, or null for automatic (scheduled) messages. */
export async function sendViaChannel(user: Pick<AuthUser, "id"> | null, conversationId: string, body: string) {
  const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
  const adapter = getAdapter(conv.channel);
  if (!adapter?.send) throw ApiError.badRequest(`Sending messages is not supported for ${conv.channel.toLowerCase()}`);
  if (!(await isConnected(conv.channel))) {
    throw new ApiError(409, `${adapter.label} is not connected. Configure it in Settings › Channels, or add this as an internal note.`, "CHANNEL_NOT_CONNECTED");
  }
  const { creds } = await getCredentials(conv.channel);
  const msg = await prisma.message.create({ data: { conversationId, direction: "OUTBOUND", kind: conv.channel === "GMAIL" ? "EMAIL" : "TEXT", body, status: "QUEUED", senderUserId: user?.id ?? null } });
  const log = await prisma.integrationLog.create({ data: { channel: conv.channel, direction: "OUTBOUND", eventType: "message.send", payload: { messageId: msg.id, conversationId } } });
  try {
    const r = await adapter.send(creds, { threadId: conv.externalThreadId, contactHandle: conv.contactHandle, subject: conv.subject }, body);
    await markLog(log.id, "PROCESSED");
    return prisma.message.update({ where: { id: msg.id }, data: { status: "SENT", externalId: r.externalId ?? null } });
  } catch (e) {
    await markLog(log.id, "FAILED", (e as Error).message);
    return prisma.message.update({ where: { id: msg.id }, data: { status: "FAILED", errorMessage: (e as Error).message.slice(0, 500) } });
  }
}
