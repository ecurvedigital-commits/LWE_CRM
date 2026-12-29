import type { Request, Response } from "express";
import type { Channel } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { applyWhatsAppAccountEvent, applyWhatsAppContacts, fillWithheldMessage, getCredentials, getWebhookSecrets, handleGmailPush, handleLeadgen, handleWebsiteLead, applyStatusUpdates, importWhatsAppHistory, processInboundMessage, recordInbound, runLogged, updateTwilioCallMessage } from "../services/integration.service.js";
import { onlyWhatsAppNumber, parseLeadgenWebhook, parseMessagingWebhook, parseWhatsAppAccountEvents, parseWhatsAppWebhook, verifyMetaSignature } from "../integrations/meta.js";
import twilio from "twilio";
import { parsePhoneEvent, twilioPublicUrl, verifyPhoneSignature, verifyTwilioSignature } from "../integrations/phone.js";
import { adSourceName } from "../integrations/form-lead-email.js";
import { normalizeFormFields } from "../integrations/website.js";
import { verifyGooglePubSubToken } from "../integrations/google-pubsub.js";
import { env } from "../config/env.js";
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
    if (!log) {
      // Delivered before. The first delivery may have come without its content, which this one now has.
      if (await fillWithheldMessage(m)) processed++;
      continue;
    }
    await runLogged(log.id, () => processInboundMessage({ ...m, timestamp: new Date(m.timestamp) }));
    processed++;
  }
  return processed;
}

async function ingestStatuses(channel: MetaChannel, statuses: Awaited<ReturnType<typeof parseWhatsAppWebhook>>["statuses"]) {
  for (const status of statuses) {
    const identity = status.externalId ?? `${status.threadId}:${status.timestamp?.getTime() ?? "latest"}`;
    const log = await recordInbound(channel, "message.status", `${identity}:${status.status}`, status);
    if (log) await runLogged(log.id, () => applyStatusUpdates([status]));
  }
}

export async function whatsapp(req: Request, res: Response) {
  await requireMetaSignature(req, "WHATSAPP");
  const { creds } = await getCredentials("WHATSAPP");
  const { payload, otherNumbers } = onlyWhatsAppNumber(req.body, creds.phoneNumberId);
  for (const id of otherNumbers) {
    // Visible in the integration log once a day per number, without the other business's message content.
    const log = await recordInbound("WHATSAPP", "other_number", `other-number:${id}:${new Date().toISOString().slice(0, 10)}`, { phoneNumberId: id });
    if (log) await prisma.integrationLog.update({ where: { id: log.id }, data: { status: "IGNORED", error: "Event for a WhatsApp number this CRM is not connected to", processedAt: new Date() } });
  }
  for (const event of parseWhatsAppAccountEvents(payload)) {
    const log = await recordInbound("WHATSAPP", "account_update", `account:${event.wabaId}:${event.event}:${event.phone ?? ""}:${event.time ?? new Date().toISOString().slice(0, 10)}`, event);
    if (log) await runLogged(log.id, () => applyWhatsAppAccountEvent(event));
  }
  const { messages, statuses, history, contacts } = parseWhatsAppWebhook(payload);
  const processed = await ingestMessages(messages);
  await ingestStatuses("WHATSAPP", statuses);
  await applyWhatsAppContacts(contacts);
  // Coexistence chat history arrives in chunks of many messages: one log entry per chunk, messages dedupe on their WhatsApp id.
  let historyMessages = 0;
  for (const chunk of history) {
    const log = await recordInbound("WHATSAPP", "history", `history:${chunk.key}`, chunk);
    if (!log) continue;
    if (chunk.error) {
      await prisma.integrationLog.update({ where: { id: log.id }, data: { status: "IGNORED", error: `Chat history not imported: ${chunk.error}`.slice(0, 500), processedAt: new Date() } });
      continue;
    }
    await runLogged(log.id, () => importWhatsAppHistory(chunk.messages));
    historyMessages += chunk.messages.length;
  }
  ok(res, { received: messages.length, processed, statuses: statuses.length, historyMessages });
}

export function messaging(channel: "INSTAGRAM" | "FACEBOOK") {
  return async (req: Request, res: Response) => {
    await requireMetaSignature(req, channel);
    const ownAppId = env.META_APP_ID || (await getCredentials("WHATSAPP").catch(() => null))?.creds?.appId || undefined;
    const { messages, statuses } = parseMessagingWebhook(req.body, channel, ownAppId);
    const processed = await ingestMessages(messages);
    await ingestStatuses(channel, statuses);
    let leads = 0;
    if (channel === "FACEBOOK") {
      for (const item of parseLeadgenWebhook(req.body)) {
        const log = await recordInbound("FACEBOOK", "leadgen", `leadgen:${item.leadgenId}`, item);
        if (!log) continue;
        await runLogged(log.id, () => handleLeadgen([item]));
        leads++;
      }
    }
    ok(res, { received: messages.length, processed, statuses: statuses.length, leads });
  };
}

/** Gmail push via Google Cloud Pub/Sub. The subscription must use an authenticated OIDC push identity. */
export async function gmail(req: Request, res: Response) {
  const { creds } = await getCredentials("GMAIL");
  if (!creds.pubsubServiceAccountEmail) {
    throw new ApiError(503, "Webhook not configured: set the Pub/Sub push service-account email in Settings › Channels", "NOT_CONFIGURED");
  }
  const bearer = req.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!bearer) throw new ApiError(401, "Authenticated Pub/Sub push token required", "BAD_SIGNATURE");
  const audience = `${env.PUBLIC_API_URL.replace(/\/$/, "")}/api/webhooks/gmail`;
  if (!(await verifyGooglePubSubToken(bearer, audience, creds.pubsubServiceAccountEmail))) {
    throw new ApiError(401, "Invalid Pub/Sub identity token", "BAD_SIGNATURE");
  }
  const msg = req.body?.message;
  if (!msg?.data) throw ApiError.badRequest("Missing Pub/Sub message");
  const data = JSON.parse(Buffer.from(msg.data, "base64").toString("utf8"));
  if (!data?.historyId) throw ApiError.badRequest("Missing Gmail history ID");
  const log = await recordInbound("GMAIL", "history", msg.messageId ?? msg.message_id, data);
  if (log) await runLogged(log.id, () => handleGmailPush(String(data.historyId)));
  ok(res, { accepted: true });
}

const websiteLeadSchema = z.object({
  fullName: z.string().trim().min(1).max(120).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  email: z.string().trim().email().max(200).optional().or(z.literal("")),
  phone: z.string().trim().max(50).optional(),
  whatsapp: z.string().trim().max(50).optional(),
  country: z.string().trim().max(100).optional(),
  city: z.string().trim().max(100).optional(),
  treatment: z.string().trim().max(200).optional(),
  enquiry: z.string().trim().max(2000).optional(),
  message: z.string().trim().max(2000).optional(),
  notes: z.string().trim().max(5000).optional(),
  pageUrl: z.string().trim().max(500).optional(),
  utmCampaign: z.string().trim().max(200).optional(),
  externalId: z.string().trim().max(200).optional(),
});

const googleLeadSchema = z.object({
  lead_id: z.string().trim().min(1).max(200),
  google_key: z.string().max(200).optional(),
  is_test: z.boolean().optional(),
  campaign_id: z.union([z.string(), z.number()]).optional(),
  form_id: z.union([z.string(), z.number()]).optional(),
  user_column_data: z.array(z.object({ column_id: z.string().max(200).optional(), column_name: z.string().max(200).optional(), string_value: z.string().max(3000).optional() })).max(100).default([]),
});

/**
 * Leads from Google Ads lead forms (Google Ads › lead form › Webhook integration). The "Key" set there must be
 * the Google Ads key from Settings › Channels (or GOOGLE_ADS_WEBHOOK_KEY). "Send test data" is accepted but creates no lead.
 */
export async function googleAds(req: Request, res: Response) {
  const { googleAdsKey } = (await getCredentials("WEBSITE")).creds;
  if (!googleAdsKey) throw new ApiError(503, "Google Ads webhook not configured: create a key in Settings › Channels", "NOT_CONFIGURED");
  const key = typeof req.body?.google_key === "string" ? req.body.google_key : "";
  if (!key || !safeEqual(key, googleAdsKey)) throw new ApiError(401, "Invalid Google Ads webhook key", "BAD_SIGNATURE");
  const parsed = googleLeadSchema.safeParse(req.body);
  if (!parsed.success) throw ApiError.badRequest(parsed.error.issues[0]?.message ?? "Invalid Google Ads lead payload");
  const d = parsed.data;
  if (d.is_test) return ok(res, { accepted: true, test: true });

  const used = new Set<string>();
  const col = (...ids: string[]) => {
    for (const id of ids) {
      used.add(id);
      const v = d.user_column_data.find((c) => c.column_id === id)?.string_value?.trim();
      if (v) return v;
    }
    return undefined;
  };
  const first = col("FIRST_NAME");
  const last = col("LAST_NAME");
  const phone = col("PHONE_NUMBER", "WORK_PHONE")?.slice(0, 50);
  const email = col("EMAIL", "WORK_EMAIL")?.slice(0, 200);
  const fullName = (col("FULL_NAME") ?? [first, last].filter(Boolean).join(" ")) || phone || email;
  if (!fullName) throw ApiError.badRequest("The lead has no name, phone or email");
  const country = col("COUNTRY")?.slice(0, 100);
  const city = col("CITY")?.slice(0, 100);
  // The form's own questions become the enquiry.
  const answers = d.user_column_data.filter((c) => c.string_value?.trim() && !used.has(c.column_id ?? ""))
    .map((c) => `${c.column_name || (c.column_id ?? "Answer").replace(/_/g, " ").toLowerCase()}: ${c.string_value!.trim()}`);
  const payload = {
    fullName: fullName.slice(0, 120), email, phone, country, city,
    enquiry: answers.join("\n").slice(0, 2000) || undefined,
    notes: ["Google Ads lead form", d.campaign_id ? `Campaign ID: ${d.campaign_id}` : "", d.form_id ? `Form ID: ${d.form_id}` : ""].filter(Boolean).join("\n"),
    externalRef: `gads:${d.lead_id}`, sourceName: "Google Ads",
  };
  const log = await recordInbound("WEBSITE", "website.lead", payload.externalRef, payload);
  if (!log) return ok(res, { accepted: true, duplicate: true });
  await runLogged(log.id, () => handleWebsiteLead(payload));
  // A stored event that failed can be retried in Settings; an error status makes Google send it again as well.
  const done = await prisma.integrationLog.findUnique({ where: { id: log.id }, select: { status: true } });
  if (done?.status === "FAILED") throw new ApiError(500, "Google Ads lead could not be stored", "LEAD_NOT_STORED");
  ok(res, { accepted: true });
}

/** Public endpoint for website contact/enquiry forms, authenticated by the website key from Settings › Channels (or WEBSITE_WEBHOOK_SECRET). */
export async function website(req: Request, res: Response) {
  const { webhookSecret } = (await getCredentials("WEBSITE")).creds;
  if (!webhookSecret) {
    throw new ApiError(503, "Website webhook not configured: create a key in Settings › Channels", "NOT_CONFIGURED");
  }
  const token = req.get("x-webhook-secret") || req.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] || (typeof req.query.secret === "string" ? req.query.secret : "");
  if (!token || !safeEqual(token, webhookSecret)) throw new ApiError(401, "Invalid website webhook secret", "BAD_SIGNATURE");

  const parsed = websiteLeadSchema.safeParse(normalizeFormFields(req.body));
  if (!parsed.success) throw ApiError.badRequest(parsed.error.issues[0]?.message ?? "Invalid website lead payload");
  const d = parsed.data;
  const fullName = d.fullName || d.name;
  const phone = d.phone || d.whatsapp;
  const email = d.email || undefined;
  const rawEnquiry = [d.treatment ? `Treatment: ${d.treatment}` : "", d.enquiry || d.message || ""].filter(Boolean).join("\n");
  if (!fullName || (!phone && !email && !rawEnquiry)) {
    throw ApiError.badRequest("Payload must include name/fullName and at least one of phone, email, or message/enquiry");
  }
  const metaNotes = [d.notes, d.pageUrl ? `Page: ${d.pageUrl}` : "", d.utmCampaign ? `Campaign: ${d.utmCampaign}` : ""].filter(Boolean).join("\n") || undefined;
  const externalRef = d.externalId ? `web:${d.externalId}` : undefined;
  const payload = {
    fullName,
    email,
    phone,
    country: d.country,
    city: d.city,
    enquiry: rawEnquiry || undefined,
    notes: metaNotes,
    externalRef,
    sourceName: adSourceName(d.pageUrl, d.utmCampaign, d.notes),
  };
  const log = await recordInbound("WEBSITE", "website.lead", d.externalId, payload);
  if (!log) return ok(res, { accepted: true, duplicate: true });
  let outcome: Awaited<ReturnType<typeof handleWebsiteLead>> | undefined;
  await runLogged(log.id, async () => {
    outcome = await handleWebsiteLead(payload);
  });
  if (!outcome) {
    const failed = await prisma.integrationLog.findUnique({ where: { id: log.id }, select: { error: true } });
    throw ApiError.badRequest(failed?.error ?? "Website lead could not be stored");
  }
  ok(res, { accepted: true, ...outcome });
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

async function verifyTwilioWebhook(req: Request) {
  const { creds } = await getCredentials("PHONE");
  const requestUrl = new URL(req.originalUrl, `${env.PUBLIC_API_URL.replace(/\/$/, "")}/`).toString();
  if (!verifyTwilioSignature(creds.authToken, req.get("x-twilio-signature"), requestUrl, req.body ?? {})) {
    throw new ApiError(401, "Invalid Twilio signature", "BAD_SIGNATURE");
  }
  return creds;
}

function twimlResponse(res: Response, voice: twilio.twiml.VoiceResponse) {
  res.status(200).type("text/xml").send(voice.toString());
}

export async function twilioVoice(req: Request, res: Response) {
  const creds = await verifyTwilioWebhook(req);
  const callSid = String(req.body?.CallSid ?? "");
  const from = String(req.body?.From ?? "");
  if (!callSid || !from) throw ApiError.badRequest("Twilio voice request is missing CallSid or From");
  const event: InboundMessage = {
    channel: "PHONE",
    externalEventId: callSid,
    threadId: from,
    contactName: from,
    contactHandle: from,
    phone: from,
    body: "Incoming call · received",
    kind: "CALL_LOG",
    timestamp: new Date(),
  };
  const log = await recordInbound("PHONE", "call.inbound", callSid, event);
  if (log) await runLogged(log.id, () => processInboundMessage(event));
  const message = await prisma.message.findFirst({ where: { externalId: callSid, conversation: { channel: "PHONE" } }, select: { id: true } });
  const action = twilioPublicUrl(`/api/webhooks/phone/twilio/ivr${message ? `?messageId=${encodeURIComponent(message.id)}` : ""}`);
  const voice = new twilio.twiml.VoiceResponse();
  const greeting = creds.ivrGreeting || "Thank you for contacting LWE. Press 1 to speak with our team.";
  const gather = voice.gather({ numDigits: 1, action, method: "POST", timeout: 7 });
  gather.say(greeting);
  voice.say("We did not receive a selection. Please call again later.");
  voice.hangup();
  return twimlResponse(res, voice);
}

export async function twilioIvr(req: Request, res: Response) {
  const creds = await verifyTwilioWebhook(req);
  const messageId = typeof req.query.messageId === "string" ? req.query.messageId : "";
  const callSid = String(req.body?.CallSid ?? "");
  const digit = String(req.body?.Digits ?? "");
  if (!messageId || !callSid) throw ApiError.badRequest("Twilio IVR request is missing call context");
  const eventId = `${callSid}:ivr:${digit || "timeout"}`;
  const log = await recordInbound("PHONE", "call.ivr", eventId, { messageId, callSid, digit: digit || "no input" });
  if (log) await runLogged(log.id, () => updateTwilioCallMessage(messageId, { note: digit || "no input" }));
  const voice = new twilio.twiml.VoiceResponse();
  if (digit === "1" && creds.forwardToNumber) {
    const dial = voice.dial({
      callerId: creds.businessNumber,
      ...(creds.recordCalls === "true" ? {
        record: "record-from-answer",
        recordingStatusCallback: twilioPublicUrl(`/api/webhooks/phone/twilio/recording?messageId=${encodeURIComponent(messageId)}`),
        recordingStatusCallbackMethod: "POST",
      } : {}),
    });
    dial.number(creds.forwardToNumber);
  } else {
    voice.say(digit === "1" ? "Thank you. Our team will call you back shortly." : "Thank you. Goodbye.");
    voice.hangup();
  }
  return twimlResponse(res, voice);
}

export async function twilioStatus(req: Request, res: Response) {
  await verifyTwilioWebhook(req);
  const callSid = String(req.body?.CallSid ?? "");
  const status = String(req.body?.CallStatus ?? "");
  const messageId = typeof req.query.messageId === "string" ? req.query.messageId : "";
  if (!callSid || !status || !messageId) throw ApiError.badRequest("Twilio status request is missing call context");
  const seconds = Number(req.body?.CallDuration);
  const duration = Number.isFinite(seconds) && seconds > 0 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : undefined;
  const log = await recordInbound("PHONE", "call.status", `${callSid}:${status}`, {
    messageId,
    callSid,
    status,
    ...(duration ? { duration } : {}),
    ...(req.body?.ErrorMessage ? { error: String(req.body.ErrorMessage).slice(0, 300) } : {}),
  });
  if (log) {
    await runLogged(log.id, () => updateTwilioCallMessage(messageId, {
      status,
      duration,
      error: req.body?.ErrorMessage ? String(req.body.ErrorMessage) : undefined,
    }));
  }
  return res.sendStatus(204);
}

export async function twilioRecording(req: Request, res: Response) {
  await verifyTwilioWebhook(req);
  const callSid = String(req.body?.CallSid ?? "");
  const recordingSid = String(req.body?.RecordingSid ?? "");
  const messageId = typeof req.query.messageId === "string" ? req.query.messageId : "";
  if (!callSid || !recordingSid || !messageId) throw ApiError.badRequest("Twilio recording callback is missing call context");
  const url = typeof req.body?.RecordingUrl === "string" ? req.body.RecordingUrl : undefined;
  const seconds = Number(req.body?.RecordingDuration);
  const duration = Number.isFinite(seconds) && seconds > 0 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : undefined;
  const log = await recordInbound("PHONE", "call.recording", `${callSid}:${recordingSid}`, {
    messageId,
    callSid,
    recordingSid,
    ...(url ? { recordingUrl: url } : {}),
    ...(duration ? { duration } : {}),
  });
  if (log) await runLogged(log.id, () => updateTwilioCallMessage(messageId, { recordingUrl: url, duration }));
  return res.sendStatus(204);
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
    else if (log.eventType === "account_update") await applyWhatsAppAccountEvent(p);
    else if (log.eventType === "leadgen") await handleLeadgen([p]);
    else if (log.eventType === "history" && log.channel === "WHATSAPP") await importWhatsAppHistory(p.messages ?? []);
    else if (log.eventType === "history") await handleGmailPush(String(p.historyId));
    else if (log.eventType === "message.status") await applyStatusUpdates([p]);
    else if (log.eventType === "call.inbound") await processInboundMessage({ ...p, channel: "PHONE", timestamp: new Date(p.timestamp) });
    else if (log.eventType === "call.ivr") await updateTwilioCallMessage(String(p.messageId), { note: String(p.digit) });
    else if (log.eventType === "call.status") await updateTwilioCallMessage(String(p.messageId), { status: String(p.status), duration: p.duration, error: p.error });
    else if (log.eventType === "call.recording") await updateTwilioCallMessage(String(p.messageId), { recordingUrl: p.recordingUrl, duration: p.duration });
  else if (log.eventType === "website.lead") await handleWebsiteLead(p);
  });
  ok(res, await prisma.integrationLog.findUnique({ where: { id: log.id }, select: { id: true, status: true, error: true, attempts: true } }));
}
