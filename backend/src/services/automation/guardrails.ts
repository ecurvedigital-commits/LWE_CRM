import type { Channel, MessagingConsent } from "@prisma/client";
import { messagingDecision, type SendPurpose } from "../consent.service.js";

/**
 * The single decision every automated patient message goes through. Pure (inputs are gathered by send.ts),
 * so each rule is unit-tested. Order matters: the first reason that applies is the one reported.
 */

export const WINDOW_MS = 24 * 60 * 60_000;
export const META_CHANNELS: Channel[] = ["WHATSAPP", "INSTAGRAM", "FACEBOOK"];

export type SkipReason =
  | "PAUSED" | "AUTOMATION_DISABLED" | "RULE_OFF" | "OPTED_OUT" | "CONSENT_REQUIRED" | "SENSITIVE_CASE" | "AUTOMATION_OFF_FOR_LEAD"
  | "CHANNEL_NOT_CONNECTED" | "NO_CHANNEL" | "OUTSIDE_24H_NO_TEMPLATE" | "OUTSIDE_24H_WINDOW" | "NO_TEMPLATE" | "OUTSIDE_SEND_WINDOW"
  | "RATE_CAPPED" | "GLOBAL_RATE_CAPPED" | "LEAD_CLOSED" | "STALE" | "ALREADY_DONE" | "PERSONAL_GREETING" | `MISSING_DATA:${string}`;

export type LeadGate = {
  paused: boolean;
  enabled: boolean;
  consent: MessagingConsent;
  purpose: SendPurpose;
  marketing: boolean;
  sensitiveCase: boolean;
  automationOffForLead: boolean;
};

export type Gate = { ok: true } | { ok: false; reason: SkipReason; deferMs?: number };

/** Checks that do not depend on the channel. Pause defers (the job runs later); everything else is a skip. */
export function checkLead(g: LeadGate): Gate {
  if (g.paused) return { ok: false, reason: "PAUSED", deferMs: 15 * 60_000 };
  if (!g.enabled) return { ok: false, reason: "AUTOMATION_DISABLED" };
  const consent = messagingDecision(g.consent, g.purpose === "TRANSACTIONAL" ? "REPLY" : g.purpose);
  if (!consent.allowed) return { ok: false, reason: g.consent === "OPTED_OUT" ? "OPTED_OUT" : "CONSENT_REQUIRED" };
  if (g.marketing && g.sensitiveCase) return { ok: false, reason: "SENSITIVE_CASE" };
  if (g.automationOffForLead) return { ok: false, reason: "AUTOMATION_OFF_FOR_LEAD" };
  return { ok: true };
}

export type ChannelGate = {
  channel: Channel;
  connected: boolean;
  dryRun: boolean;
  lastInboundAt: Date | null;
  now: Date;
  /** A template (any channel copy) whose text can be sent as a normal message. */
  hasText: boolean;
  /** WhatsApp only: a Meta-approved template for this touchpoint. */
  hasApprovedTemplate: boolean;
};

export type ChannelDecision = { ok: true; mode: "FREE_TEXT" | "TEMPLATE" } | { ok: false; reason: SkipReason };

/** Can this channel carry the message, and how (free text inside the 24-hour window, or a Meta template)? */
export function checkChannel(c: ChannelGate): ChannelDecision {
  if (!c.connected && !c.dryRun) return { ok: false, reason: "CHANNEL_NOT_CONNECTED" };
  if (!META_CHANNELS.includes(c.channel)) return c.hasText ? { ok: true, mode: "FREE_TEXT" } : { ok: false, reason: "NO_TEMPLATE" };
  const insideWindow = !!c.lastInboundAt && c.now.getTime() - c.lastInboundAt.getTime() < WINDOW_MS;
  if (insideWindow && c.hasText) return { ok: true, mode: "FREE_TEXT" };
  if (c.channel === "WHATSAPP") return c.hasApprovedTemplate ? { ok: true, mode: "TEMPLATE" } : { ok: false, reason: insideWindow ? "NO_TEMPLATE" : "OUTSIDE_24H_NO_TEMPLATE" };
  return { ok: false, reason: insideWindow ? "NO_TEMPLATE" : "OUTSIDE_24H_WINDOW" };
}

export type CapGate = { urgent: boolean; sentToPatientLast24h: number; maxPerPatient: number; channel: Channel; globalWhatsAppLastHour: number; maxGlobalWhatsApp: number };

/** Rate caps protect patients from too many messages and the WhatsApp number from being flagged. Over the cap = later, not never. */
export function checkCaps(c: CapGate): Gate {
  if (c.urgent) return { ok: true };
  if (c.sentToPatientLast24h >= c.maxPerPatient) return { ok: false, reason: "RATE_CAPPED", deferMs: 3 * 60 * 60_000 };
  if (c.channel === "WHATSAPP" && c.globalWhatsAppLastHour >= c.maxGlobalWhatsApp) return { ok: false, reason: "GLOBAL_RATE_CAPPED", deferMs: 10 * 60_000 };
  return { ok: true };
}

/** Placeholders still unfilled after rendering (the message is not sent half-filled). */
export function unfilledPlaceholders(text: string) {
  return [...text.matchAll(/\{\s*(\w+)\s*\}/g)].map((m) => m[1]);
}

/** Human explanation of a skip reason, shown in logs and on the lead. */
export function describeReason(reason: string) {
  if (reason.startsWith("MISSING_DATA:")) return `Missing information: ${reason.slice(13)}`;
  return ({
    PAUSED: "Automation is paused", AUTOMATION_DISABLED: "Automations are switched off", RULE_OFF: "This automation is switched off",
    OPTED_OUT: "The patient opted out of messages", CONSENT_REQUIRED: "The patient has not opted in to proactive messages",
    SENSITIVE_CASE: "Sensitive case: feedback, greetings and marketing are not sent", AUTOMATION_OFF_FOR_LEAD: "Automation is off for this lead",
    CHANNEL_NOT_CONNECTED: "No connected channel can reach the patient", NO_CHANNEL: "The patient has no WhatsApp, email or social conversation",
    OUTSIDE_24H_NO_TEMPLATE: "WhatsApp 24-hour window closed and no Meta-approved template exists",
    OUTSIDE_24H_WINDOW: "Instagram/Messenger 24-hour window closed", NO_TEMPLATE: "No active template for this message",
    OUTSIDE_SEND_WINDOW: "Outside the patient's send window", RATE_CAPPED: "Daily message limit for this patient reached",
    GLOBAL_RATE_CAPPED: "Hourly WhatsApp limit reached", LEAD_CLOSED: "The lead is closed or deleted", STALE: "Too late to send (the moment has passed)",
    ALREADY_DONE: "Already done", PERSONAL_GREETING: "Only a greeting: left for a person to answer",
  } as Record<string, string>)[reason] ?? reason;
}
