import { logger } from "../config/logger.js";
import { prisma } from "../config/prisma.js";
import { graphGet, LEAD_FIELDS, toInboundLead } from "../integrations/meta.js";
import type { InboundMessage } from "../integrations/types.js";
import { createLeadsForImportedChats, isConnected, processInboundLead, processInboundMessage, storeHistoricalMessage } from "./integration.service.js";
import { contextFor, importRunning, MESSAGE_FIELDS, participantOf, toMessage, type MetaChannel, type MetaHistoryContext } from "./meta-history.service.js";

/**
 * Safety net for the Meta webhooks, run every minute: picks up recent Messenger / Instagram messages and Lead Ads
 * submissions that no webhook delivered. (WhatsApp has no such API; Gmail has its own poll.)
 */
const MINUTE = 60_000;
const FIRST_LOOKBACK = 24 * 60 * MINUTE; // after a restart
const OVERLAP = 10 * MINUTE;
const WEBHOOK_HEAD_START = 2 * MINUTE; // newer items are left to the webhook, so nothing is processed twice
const ANSWER_WITHIN = 60 * MINUTE; // older missed messages are filed without an automatic reply
const NOTIFY_LEADS_WITHIN = 24 * 60 * MINUTE;
const BACKOFF = 15 * MINUTE; // after an error, e.g. Meta's rate limit
const CONTEXT_TTL = 10 * MINUTE;

const syncedAt = new Map<string, number>();
const pausedUntil = new Map<string, number>();
const contexts = new Map<MetaChannel, { at: number; context: MetaHistoryContext }>();
let current: Promise<void> | null = null;

export function resetMetaSync() {
  syncedAt.clear();
  pausedUntil.clear();
  contexts.clear();
}

async function cachedContext(channel: MetaChannel, now: number) {
  const hit = contexts.get(channel);
  if (hit && now - hit.at < CONTEXT_TTL) return hit.context;
  const context = await contextFor(channel);
  contexts.set(channel, { at: now, context });
  return context;
}

/** True when the CRM has this message: by Meta's id, or the same text at the same time (a reply sent from the CRM). */
async function alreadyStored(m: InboundMessage) {
  const conversation = { channel: m.channel, externalThreadId: m.threadId };
  const near = 2 * MINUTE;
  const row = await prisma.message.findFirst({
    where: {
      conversation,
      OR: [
        { externalId: m.externalEventId },
        { direction: m.direction, body: m.body, createdAt: { gte: new Date(m.timestamp.getTime() - near), lte: new Date(m.timestamp.getTime() + near) } },
      ],
    },
    select: { id: true },
  });
  return !!row;
}

async function syncChats(channel: MetaChannel, now: number) {
  const { token, pageId, businessId } = await cachedContext(channel, now);
  const last = syncedAt.get(channel);
  const since = last ? last - OVERLAP : now - FIRST_LOOKBACK;
  const query = new URLSearchParams({
    platform: channel === "FACEBOOK" ? "messenger" : "instagram",
    limit: last ? "10" : "25",
    fields: `participants,updated_time,messages.limit(20){${MESSAGE_FIELDS}}`,
  });
  const res: any = await graphGet(`${encodeURIComponent(pageId)}/conversations?${query}`, token);
  let filed = 0;
  for (const conv of res?.data ?? []) {
    if (conv.updated_time && new Date(conv.updated_time).getTime() < since) continue;
    const customer = participantOf(channel, conv, businessId);
    if (!customer) continue;
    const messages = (conv.messages?.data ?? [])
      .map((raw: unknown) => toMessage(channel, raw, customer, businessId))
      .filter((m: InboundMessage | null): m is InboundMessage => !!m)
      .reverse(); // Meta lists the newest first
    const lastReply = Math.max(0, ...messages.filter((m: InboundMessage) => m.direction === "OUTBOUND").map((m: InboundMessage) => m.timestamp.getTime()));
    for (const m of messages) {
      const at = m.timestamp.getTime();
      if (at < since || at > now - WEBHOOK_HEAD_START || (await alreadyStored(m))) continue;
      const needsAnswer = m.direction === "INBOUND" && at > lastReply && now - at < ANSWER_WITHIN;
      if (needsAnswer) await processInboundMessage({ ...m, historical: false });
      else if ((await storeHistoricalMessage(m)) === true) filed++;
    }
  }
  if (filed) await createLeadsForImportedChats(channel);
}

async function syncAdLeads(now: number) {
  const { token, pageId } = await cachedContext("FACEBOOK", now);
  const last = syncedAt.get("LEADS");
  const since = last ? last - OVERLAP : now - FIRST_LOOKBACK;
  // One request covers every form; each lists its newest leads first.
  const query = new URLSearchParams({ limit: "50", fields: `id,leads.limit(${last ? 10 : 50}){${LEAD_FIELDS}}` });
  const res: any = await graphGet(`${encodeURIComponent(pageId)}/leadgen_forms?${query}`, token);
  for (const raw of (res?.data ?? []).flatMap((f: any) => f.leads?.data ?? [])) {
    const at = new Date(raw.created_time ?? 0).getTime();
    if (at < since || at > now - WEBHOOK_HEAD_START) continue;
    await processInboundLead(toInboundLead(raw), { silent: now - at > NOTIFY_LEADS_WITHIN });
  }
}

async function step(key: string, channel: MetaChannel, now: number, fn: () => Promise<void>) {
  if ((pausedUntil.get(key) ?? 0) > now) return;
  try {
    if (!(await isConnected(channel)) || importRunning(channel)) return;
    await fn();
    syncedAt.set(key, now);
    await prisma.channelConnection.updateMany({ where: { channel }, data: { lastSyncAt: new Date(now) } });
  } catch (e) {
    contexts.delete(channel);
    pausedUntil.set(key, now + BACKOFF);
    logger.warn({ sync: key, error: (e as Error).message?.slice(0, 300) }, "Meta auto sync failed; next try in 15 minutes");
  }
}

/** One pass over Messenger, Instagram and Lead Ads. A pass still running is never started twice. */
export function syncMetaIfNeeded(now = Date.now()) {
  current ??= (async () => {
    await step("FACEBOOK", "FACEBOOK", now, () => syncChats("FACEBOOK", now));
    await step("INSTAGRAM", "INSTAGRAM", now, () => syncChats("INSTAGRAM", now));
    await step("LEADS", "FACEBOOK", now, () => syncAdLeads(now));
  })().finally(() => { current = null; });
  return current;
}
