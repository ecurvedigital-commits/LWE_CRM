import { hmacSha256Hex, safeEqual } from "../utils/crypto.js";
import type { ChannelAdapter, InboundMessage } from "./types.js";

/**
 * Provider-agnostic telephony webhook (Exotel, Knowlarity, Twilio via a small relay…).
 * Expected JSON: { eventId, callId, from, to, direction: "inbound"|"outbound", status, durationSec, callerName?, recordingUrl?, startedAt? }
 * Signed with header X-LWE-Signature: hex(HMAC-SHA256(PHONE_WEBHOOK_SECRET, rawBody)).
 */
export function verifyPhoneSignature(rawBody: Buffer | undefined, header: string | undefined, secret: string | undefined) {
  if (!secret || !rawBody || !header) return false;
  return safeEqual(header.replace(/^sha256=/, ""), hmacSha256Hex(secret, rawBody));
}

export function parsePhoneEvent(p: any): InboundMessage | null {
  if (!p?.from || !(p.eventId || p.callId)) return null;
  const inbound = (p.direction ?? "inbound") === "inbound";
  const number = String(inbound ? p.from : p.to);
  const mins = p.durationSec ? `${Math.floor(p.durationSec / 60)}m ${p.durationSec % 60}s` : "0s";
  return {
    channel: "PHONE",
    externalEventId: String(p.eventId ?? p.callId),
    threadId: number,
    contactName: p.callerName || number,
    contactHandle: number,
    phone: number,
    body: `${inbound ? "Incoming" : "Outgoing"} call · ${p.status ?? "completed"} · ${mins}${p.recordingUrl ? `\nRecording: ${p.recordingUrl}` : ""}`,
    kind: "CALL_LOG",
    timestamp: p.startedAt ? new Date(p.startedAt) : new Date(),
  };
}

export const phoneAdapter: ChannelAdapter = {
  channel: "PHONE",
  label: "Telephony / IVR webhook",
  webhookPath: "/api/webhooks/phone",
  docsUrl: "",
  credentialFields: [{ key: "webhookSecret", label: "Webhook signing secret", secret: true, envVar: "PHONE_WEBHOOK_SECRET" }],
  async verify(c) {
    // There is no provider API to call – the channel is "connected" once a signing secret exists;
    // the first signed webhook received confirms it end-to-end (lastSyncAt).
    if (!c.webhookSecret || c.webhookSecret.length < 16) return { ok: false, error: "Webhook secret must be at least 16 characters" };
    return { ok: true, displayName: "Telephony webhook" };
  },
};
