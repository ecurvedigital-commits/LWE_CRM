import type { Request, Response } from "express";
import type { Channel } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { getCredentials, getWebhookSecrets, handleGmailPush, handleLeadgen, applyStatusUpdates, processInboundMessage, recordInbound, runLogged } from "../services/integration.service.js";
import { parseLeadgenWebhook, parseMessagingWebhook, parseWhatsAppWebhook, verifyMetaSignature } from "../integrations/meta.js";
import { parsePhoneEvent, verifyPhoneSignature } from "../integrations/phone.js";
import type { InboundMessage } from "../integrations/types.js";
import { safeEqual } from "../utils/crypto.js";
import { ApiError } from "../utils/errors.js";
import { ok } from "../utils/response.js";

type MetaChannel = "WHATSAPP" | "INSTAGRAM" | "FACEBOOK";
const META_CHANNELS: MetaChannel[] = ["WHATSAPP", "INSTAGRAM", "FACEBOOK"];
const META_PATH: Record<string, MetaChannel> = { "/whatsapp": "WHATSAPP", "/instagram": "INSTAGRAM", "/facebook": "FACEBOOK" };

/** GET handshake used by Meta when the webhook URL is registered. /meta accepts the token of any Meta channel. */
export async function metaVerify(req: Request, res: Response) {
  const channel = META_PATH[req.path];
  const tokens = (await Promise.all((channel ? [channel] : META_CHANNELS).map(async (c) => (await getWebhookSecrets(c)).verifyToken))).filter((t): t is string => !!t);
  const mode = req.query["hub.mode"];
  const given = String(req.query["hub.verify_token"] ?? "");
  if (mode === "subscribe" && tokens.some((t) => safeEqual(given, t))) return res.status(200).type("text/plain").send(String(req.query["hub.challenge"] ?? ""));
  res.sendStatus(403);
}

async function requireMetaSignature(req: Request, channel: MetaChannel) {
  const { appSecret } = await getWebhookSecrets(channel);
  if (!appSecret) throw new ApiError(503, "Webhook not configured: Meta App Secret missing (Settings › Channels or META_APP_SECRET)", "NOT_CONFIGURED");
  if (!verifyMetaSignature(req.rawBody, req.get("x-hub-signature-256"), appSecret)) throw new ApiError(401, "Invalid webhook signature", "BAD_SIGNATURE");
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
  await requireMetaSignature(req, "WHATSAPP");
  const { messages, statuses } = parseWhatsAppWebhook(req.body);
  const processed = await ingestMessages(messages);
  await applyStatusUpdates(statuses);
  ok(res, { received: messages.length, processed, statuses: statuses.length });
}

export function messaging(channel: "INSTAGRAM" | "FACEBOOK") {
  return async (req: Request, res: Response) => {
    await requireMetaSignature(req, channel);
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
  const token = (await getWebhookSecrets("GMAIL")).pubsubToken;
  if (!token) throw new ApiError(503, "Webhook not configured: Pub/Sub verify token missing (Settings › Channels or GMAIL_PUBSUB_VERIFY_TOKEN)", "NOT_CONFIGURED");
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
