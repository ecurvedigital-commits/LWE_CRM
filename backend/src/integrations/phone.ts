import twilio, { type Twilio } from "twilio";
import { env } from "../config/env.js";
import { hmacSha256Hex, safeEqual } from "../utils/crypto.js";
import type { ChannelAdapter, InboundMessage } from "./types.js";

export interface TwilioCallTarget {
  to: string;
  agentPhone: string;
  messageId: string;
  statusCallbackUrl: string;
  recordingCallbackUrl: string;
}

export interface TwilioCallResult {
  externalId: string;
}

const E164 = /^\+[1-9]\d{6,14}$/;
const clientFor = (credentials: Record<string, string>): Twilio =>
  twilio(credentials.accountSid, credentials.authToken);

/**
 * Legacy signed relay webhook kept for installations that still use /api/webhooks/phone.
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
  label: "Twilio Programmable Voice",
  webhookPath: "/api/webhooks/phone/twilio/voice",
  docsUrl: "https://www.twilio.com/docs/voice",
  credentialFields: [
    { key: "accountSid", label: "Twilio Account SID", secret: false, envVar: "TWILIO_ACCOUNT_SID" },
    { key: "authToken", label: "Twilio Auth Token", secret: true, envVar: "TWILIO_AUTH_TOKEN" },
    { key: "businessNumber", label: "Twilio business phone number (E.164)", secret: false, envVar: "TWILIO_PHONE_NUMBER" },
    { key: "forwardToNumber", label: "Inbound IVR transfer number (E.164)", secret: false, envVar: "TWILIO_FORWARD_TO_NUMBER", optional: true },
    { key: "ivrGreeting", label: "Inbound IVR greeting", secret: false, envVar: "TWILIO_IVR_GREETING", optional: true, help: "Keep it concise; if blank, a default greeting is used." },
    { key: "recordCalls", label: "Record calls (obtain legally required consent)", secret: false, envVar: "TWILIO_RECORD_CALLS", optional: true, type: "boolean", defaultValue: "false" },
    { key: "webhookSecret", label: "Legacy relay webhook signing secret", secret: true, envVar: "PHONE_WEBHOOK_SECRET", optional: true },
  ],
  async verify(c) {
    if (!c.accountSid || !c.authToken || !c.businessNumber) return { ok: false, error: "Twilio Account SID, Auth Token, and business phone number are required" };
    if (!/^AC[0-9a-f]{32}$/i.test(c.accountSid)) return { ok: false, error: "Twilio Account SID must start with AC and contain 32 hexadecimal characters" };
    if (!E164.test(c.businessNumber)) return { ok: false, error: "Business phone number must use E.164 format, for example +15551234567" };
    if (c.forwardToNumber && !E164.test(c.forwardToNumber)) return { ok: false, error: "IVR transfer number must use E.164 format" };
    try {
      const client = clientFor(c);
      const account = await client.api.accounts(c.accountSid).fetch();
      if (account.status !== "active") return { ok: false, error: `Twilio account is ${account.status}` };
      const numbers = await client.incomingPhoneNumbers.list({ phoneNumber: c.businessNumber, limit: 1 });
      if (!numbers.length) return { ok: false, error: "The business number is not an active phone number on this Twilio account" };
      if (!numbers[0].capabilities?.voice) return { ok: false, error: "The configured Twilio number does not support Voice" };
      return { ok: true, accountId: c.accountSid, displayName: `Twilio Voice (${c.businessNumber})` };
    } catch {
      return { ok: false, error: "Twilio verification failed. Check the Account SID, Auth Token, and Voice-enabled number." };
    }
  },
};

export function verifyTwilioSignature(
  authToken: string | undefined,
  signature: string | undefined,
  requestUrl: string,
  params: Record<string, unknown>,
) {
  return !!authToken && !!signature && twilio.validateRequest(authToken, signature, requestUrl, params);
}

export async function createTwilioCall(credentials: Record<string, string>, target: TwilioCallTarget): Promise<TwilioCallResult> {
  if (!E164.test(target.to) || !E164.test(target.agentPhone)) {
    throw new Error("The patient and your team member must have valid E.164 phone numbers in their profiles");
  }
  const voice = new twilio.twiml.VoiceResponse();
  const dial = voice.dial({
    callerId: credentials.businessNumber,
    ...(credentials.recordCalls === "true" ? {
      record: "record-from-answer",
      recordingStatusCallback: target.recordingCallbackUrl,
      recordingStatusCallbackMethod: "POST",
    } : {}),
  });
  dial.number(target.to);

  const call = await clientFor(credentials).calls.create({
    to: target.agentPhone,
    from: credentials.businessNumber,
    twiml: voice.toString(),
    statusCallback: target.statusCallbackUrl,
    statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
    statusCallbackMethod: "POST",
  });
  return { externalId: call.sid };
}

export function twilioPublicUrl(path: string) {
  return `${env.PUBLIC_API_URL.replace(/\/$/, "")}${path}`;
}
