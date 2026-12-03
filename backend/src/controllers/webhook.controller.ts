import type { Request, Response } from "express";
import type { Channel } from "@prisma/client";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { getCredentials, handleGmailPush, handleLeadgen, applyStatusUpdates, processInboundMessage, recordInbound, runLogged } from "../services/integration.service.js";
import { parseLeadgenWebhook, parseMessagingWebhook, parseWhatsAppWebhook, verifyMetaSignature } from "../integrations/meta.js";
import { parsePhoneEvent, verifyPhoneSignature } from "../integrations/phone.js";
import type { InboundMessage } from "../integrations/types.js";
import { safeEqual } from "../utils/crypto.js";
import { ApiError } from "../utils/errors.js";
import { ok } from "../utils/response.js";

/** GET handshake used by Meta when the webhook URL is registered. */
export function metaVerify(req: Request, res: Response) {
  const token = env.blank(env.META_WEBHOOK_VERIFY_TOKEN);
  const mode = req.query["hub.mode"];
  const given = String(req.query["hub.verify_token"] ?? "");
  if (mode === "subscribe" && token && safeEqual(given, token)) return res.status(200).type("text/plain").send(String(req.query["hub.challenge"] ?? ""));
  res.sendStatus(403);
}

function requireMetaSignature(req: Request) {
  if (!env.blank(env.META_APP_SECRET)) throw new ApiError(503, "Webhook not configured: META_APP_SECRET missing", "NOT_CONFIGURED");
  if (!verifyMetaSignature(req.rawBody, req.get("x-hub-signature-256"), env.META_APP_SECRET)) throw new ApiError(401, "Invalid webhook signature", "BAD_SIGNATURE");
}

async function ingestMessages(messages: InboundMessage[]) {
  let processed = 0;
  for (const m of messages) {
    const log = await recordInbound(m.channel, "message", m.externalEventId, m);
    if (!log) continue; // duplicate delivery
    await runLogged(log.id, () => processInboundMessage({ ...m, timestamp: new Date(m.timestamp) }));
    processed++;
  }
  return processed;
}

export async function whatsapp(req: Request, res: Response) {
  requireMetaSignature(req);
  const { messages, statuses } = parseWhatsAppWebhook(req.body);
  const processed = await ingestMessages(messages);
  await applyStatusUpdates(statuses);
  ok(res, { received: messages.length, processed, statuses: statuses.length });
}

export function messaging(channel: "INSTAGRAM" | "FACEBOOK") {
  return async (req: Request, res: Response) => {
    requireMetaSignature(req);
    const messages = parseMessagingWebhook(req.body, channel);
    const processed = await ingestMessages(messages);
    let leads = 0;
    if (channel === "FACEBOOK") {
      for (const item of parseLeadgenWebhook(req.body)) {
        const log = await recordInbound("FACEBOOK", "leadgen", `leadgen:${item.leadgenId}`, item);
        if (!log) continue;
        await runLogged(log.id, () => handleLeadgen([item]));
        leads++;
      }
    }
    ok(res, { received: messages.length, processed, leads });
  };
}

/** Gmail push via Google Cloud Pub/Sub. Configure the push subscription URL with ?token=<GMAIL_PUBSUB_VERIFY_TOKEN>. */
export async function gmail(req: Request, res: Response) {
  const token = env.blank(env.GMAIL_PUBSUB_VERIFY_TOKEN);
  if (!token) throw new ApiError(503, "Webhook not configured: GMAIL_PUBSUB_VERIFY_TOKEN missing", "NOT_CONFIGURED");
  if (!safeEqual(String(req.query.token ?? ""), token)) throw new ApiError(401, "Invalid token", "BAD_SIGNATURE");
  const msg = req.body?.message;
  if (!msg?.data) throw ApiError.badRequest("Missing Pub/Sub message");
  const data = JSON.parse(Buffer.from(msg.data, "base64").toString("utf8"));
  const log = await recordInbound("GMAIL", "history", msg.messageId ?? msg.message_id, data);
  if (log) await runLogged(log.id, () => handleGmailPush(String(data.historyId)));
  ok(res, { accepted: true });
}

export async function phone(req: Request, res: Response) {
  const { creds } = await getCredentials("PHONE");
  if (!creds.webhookSecret) throw new ApiError(503, "Webhook not configured: phone webhook secret missing", "NOT_CONFIGURED");
  if (!verifyPhoneSignature(req.rawBody, req.get("x-lwe-signature"), creds.webhookSecret)) throw new ApiError(401, "Invalid webhook signature", "BAD_SIGNATURE");
  const event = parsePhoneEvent(req.body);
  if (!event) throw ApiError.badRequest("Payload must include eventId/callId and from");
  const processed = await ingestMessages([event]);
  ok(res, { processed });
}

/** Re-runs a FAILED inbound event from its stored payload. */
export async function retryEvent(req: Request, res: Response) {
  const log = await prisma.integrationLog.findUnique({ where: { id: req.params.id as string } });
  if (!log || log.direction !== "INBOUND") throw ApiError.notFound("Integration event");
  if (log.status !== "FAILED") throw ApiError.badRequest("Only failed events can be retried");
  await prisma.integrationLog.update({ where: { id: log.id }, data: { attempts: { increment: 1 }, status: "RECEIVED", error: null } });
  const p = log.payload as any;
  await runLogged(log.id, async () => {
    if (log.eventType === "message") await processInboundMessage({ ...p, channel: log.channel as Channel, timestamp: new Date(p.timestamp) });
    else if (log.eventType === "leadgen") await handleLeadgen([p]);
    else if (log.eventType === "history") await handleGmailPush(String(p.historyId));
  });
  ok(res, await prisma.integrationLog.findUnique({ where: { id: log.id }, select: { id: true, status: true, error: true, attempts: true } }));
}
