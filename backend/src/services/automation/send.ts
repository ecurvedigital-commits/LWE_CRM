import type { Channel, Message } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { emailBlocksFor } from "../../integrations/branded-email.js";
import type { OutboundAttachment } from "../../integrations/types.js";
import { languageCode } from "../../utils/language.js";
import { nextSendTime, patientTimeZone } from "../../utils/timezone.js";
import { automationState } from "../ai-settings.service.js";
import type { SendPurpose } from "../consent.service.js";
import { conversationForLead, renderMessage } from "../followup-message.service.js";
import { isConnected, sendViaChannel } from "../integration.service.js";
import { DeferJobError, PermanentJobError, UncertainOutcomeError } from "../job-queue.service.js";
import { logActivity } from "../lead.service.js";
import { localised, patientLanguage, wrongForEnglish } from "../template-language.service.js";
import { pickAutomationTemplate, sendTemplateToLead } from "../template.service.js";
import { checkCaps, checkChannel, checkLead, describeReason, unfilledPlaceholders, type SkipReason } from "./guardrails.js";
import { leadFacts } from "./events.js";
import { ruleAllows } from "./rules.js";
import { recordRun } from "./run-log.js";
import { getAutomationSettings } from "./settings.js";
import { touchpoint } from "./touchpoints.js";

/**
 * Sends one automated message to a lead's patient, honestly:
 *  - every guardrail (pause, consent, sensitive case, 24-hour window, send window, rate caps) is checked first;
 *  - a message is only recorded as sent when the provider accepted it;
 *  - dry-run renders and logs the message but sends nothing;
 *  - a possibly-delivered failure becomes NEEDS_REVIEW (never resent automatically).
 * Called from job handlers: deferrals throw DeferJobError, final failures throw so the job shows them.
 */

export type SendRequest = {
  leadId: string;
  /** Touchpoint (template automationKey). */
  key: string;
  /** Approved WhatsApp message to use outside the 24-hour window when `key` has none approved by Meta. */
  approvedFallbackKey?: string;
  /** Built-in rule that must be on (and whose conditions must match). */
  ruleKey: string;
  /** Idempotency key of the work (the job key): the run log has one row per key. */
  runKey: string;
  trigger: string;
  jobId?: string;
  entityType?: string;
  entityId?: string;
  vars?: Record<string, string | null | undefined>;
  /** Bypasses the send window and rate caps (urgent advisories, an off-hours reply to a message just received). */
  urgent?: boolean;
  /** Text to send instead of the template (broadcast custom text). Still needs a WhatsApp template outside 24h. */
  freeText?: string;
  preferChannel?: Channel;
  attachments?: OutboundAttachment[];
  purposeOverride?: SendPurpose;
};

export type SendResult = { status: "SENT" | "DRY_RUN" | "SKIPPED"; reason?: SkipReason | string; messageId?: string; channel?: Channel; text?: string };

const CHANNEL_LABEL: Record<string, string> = { WHATSAPP: "WhatsApp", GMAIL: "email", INSTAGRAM: "Instagram", FACEBOOK: "Messenger" };
const SENDABLE: Channel[] = ["WHATSAPP", "INSTAGRAM", "FACEBOOK", "GMAIL"];

const loadLead = (id: string) => prisma.lead.findUnique({
  where: { id },
  include: {
    patient: true, treatment: { select: { name: true } },
    conversations: { where: { channel: { in: SENDABLE } }, orderBy: { lastMessageAt: "desc" }, select: { id: true, channel: true, lastInboundAt: true } },
  },
});

/** Automated messages sent to this patient in the last 24 hours (all automations, including follow-ups and AI auto-replies). */
export async function automatedSentLast24h(patientId: string, now = new Date()) {
  return prisma.message.count({
    where: { direction: "OUTBOUND", automationSource: { not: null }, status: { not: "FAILED" }, createdAt: { gte: new Date(now.getTime() - 86_400_000) }, conversation: { patientId } },
  });
}

async function globalWhatsAppLastHour(now = new Date()) {
  return prisma.message.count({ where: { direction: "OUTBOUND", automationSource: { not: null }, status: { not: "FAILED" }, createdAt: { gte: new Date(now.getTime() - 3_600_000) }, conversation: { channel: "WHATSAPP" } } });
}

/** Template text for free-text sending on a channel: that channel's copy, else the email/WhatsApp copy. */
async function textTemplate(key: string, channel: Channel, language: string | null) {
  return (await pickAutomationTemplate(key, channel, language, false))
    ?? (channel !== "GMAIL" ? await pickAutomationTemplate(key, "GMAIL", language, false) : null)
    ?? (channel !== "WHATSAPP" ? await pickAutomationTemplate(key, "WHATSAPP", language, false) : null);
}

export async function sendAutomated(req: SendRequest): Promise<SendResult> {
  const startedAt = Date.now();
  const tp = touchpoint(req.key);
  const purpose = req.purposeOverride ?? tp.consent;
  const base = { key: req.runKey, trigger: req.trigger, jobId: req.jobId, entityType: req.entityType ?? "Lead", entityId: req.entityId ?? req.leadId, leadId: req.leadId, startedAt };
  const skip = async (reason: SkipReason | string, details?: Record<string, unknown>): Promise<SendResult> => {
    await recordRun({ ...base, status: "SKIPPED", reason, summary: `${tp.label}: not sent – ${describeReason(reason)}`, details });
    return { status: "SKIPPED", reason };
  };

  const lead = await loadLead(req.leadId);
  if (!lead || lead.deletedAt) return skip("LEAD_CLOSED");
  const rule = await ruleAllows(req.ruleKey, await leadFacts(lead.id));
  if (!rule.allowed) return skip("RULE_OFF");
  const [state, cfg] = await Promise.all([automationState(), getAutomationSettings()]);

  const gate = checkLead({
    paused: state.paused, enabled: cfg.enabled, consent: lead.patient.messagingConsent, purpose, marketing: !!tp.marketing,
    sensitiveCase: lead.sensitiveCase, automationOffForLead: lead.aiMode === "OFF" || !!lead.aiPausedAt,
  });
  if (!gate.ok) {
    if (gate.deferMs) throw new DeferJobError(new Date(Date.now() + gate.deferMs), describeReason(gate.reason));
    return skip(gate.reason);
  }

  // Candidate channels: requested, then the patient's recent threads, then WhatsApp / email from their details.
  const candidates = [...new Set([
    req.preferChannel,
    ...lead.conversations.map((c) => c.channel),
    lead.patient.whatsappNumber || lead.patient.phone ? "WHATSAPP" : null,
    lead.patient.email ? "GMAIL" : null,
  ].filter((c): c is Channel => !!c && SENDABLE.includes(c as Channel)))];
  if (!candidates.length) return skip("NO_CHANNEL");

  const now = new Date();
  let chosen: { channel: Channel; mode: "FREE_TEXT" | "TEMPLATE"; text: string; picked: NonNullable<Awaited<ReturnType<typeof pickAutomationTemplate>>> | null } | null = null;
  let firstReason: SkipReason | null = null;
  for (const channel of candidates) {
    const lang = await patientLanguage(lead.id, lead.patient.preferredLanguage, channel);
    const free = req.freeText ? null : await textTemplate(req.key, channel, lang);
    const approved = channel === "WHATSAPP" ? await pickAutomationTemplate(req.key, "WHATSAPP", lang, true) ?? (req.approvedFallbackKey ? await pickAutomationTemplate(req.approvedFallbackKey, "WHATSAPP", lang, true) : null) : null;
    const lastInboundAt = lead.conversations.find((c) => c.channel === channel)?.lastInboundAt ?? null;
    const d = checkChannel({ channel, connected: await isConnected(channel), dryRun: state.dryRun, lastInboundAt, now, hasText: !!req.freeText || !!free, hasApprovedTemplate: !!approved });
    if (!d.ok) {
      firstReason ??= d.reason;
      continue;
    }
    // Meta only accepts the approved wording; everywhere else the patient gets their own language.
    const picked = d.mode === "TEMPLATE" ? approved : free && (await localised(free, lang));
    // Someone who writes English never gets another language, not even when the translation failed.
    if (picked && wrongForEnglish(picked, lang)) {
      firstReason ??= "NO_TEMPLATE";
      continue;
    }
    const useTemplate = d.mode === "TEMPLATE" || !req.freeText;
    const text = renderMessage(useTemplate ? picked!.body : req.freeText!, lead, req.vars ?? {}, useTemplate && d.mode !== "TEMPLATE" ? picked!.template.language : undefined);
    const missing = unfilledPlaceholders(text);
    if (missing.length) return skip(`MISSING_DATA:${missing.join(",")}`);
    chosen = { channel, mode: d.mode, text, picked };
    break;
  }
  if (!chosen) return skip(firstReason ?? "NO_CHANNEL");

  if (!req.urgent) {
    const tz = patientTimeZone(lead.patient);
    const at = nextSendTime(now, tz, state.window.start, state.window.end);
    if (at.getTime() > now.getTime()) throw new DeferJobError(at, `${describeReason("OUTSIDE_SEND_WINDOW")} (${state.window.start}:00–${state.window.end}:00 ${tz})`);
    const caps = checkCaps({
      urgent: false, channel: chosen.channel, sentToPatientLast24h: await automatedSentLast24h(lead.patientId, now), maxPerPatient: cfg.rateLimits.maxAutomatedPerPatientPer24h,
      globalWhatsAppLastHour: chosen.channel === "WHATSAPP" ? await globalWhatsAppLastHour(now) : 0, maxGlobalWhatsApp: cfg.rateLimits.maxGlobalWhatsAppPerHour,
    });
    if (!caps.ok) throw new DeferJobError(new Date(now.getTime() + (caps.deferMs ?? 3_600_000)), describeReason(caps.reason));
  }

  const source = `auto:${req.key}`;
  const via = CHANNEL_LABEL[chosen.channel] ?? chosen.channel.toLowerCase();
  if (state.dryRun) {
    await logActivity(prisma, lead.id, null, "MESSAGE", `Automatic ${tp.label} recorded in dry-run (not sent) via ${via}`, { metadata: { automation: req.key, dryRun: true, channel: chosen.channel } });
    await recordRun({ ...base, status: "DRY_RUN", dryRun: true, summary: `${tp.label}: recorded in dry-run via ${via}`, details: { channel: chosen.channel, mode: chosen.mode, preview: chosen.text.slice(0, 500) } });
    return { status: "DRY_RUN", channel: chosen.channel, text: chosen.text };
  }

  let msg: Message & { uncertain?: boolean };
  if (chosen.mode === "TEMPLATE") {
    msg = await sendTemplateToLead(lead, chosen.picked!, null, { vars: req.vars, automationSource: source });
  } else {
    const conv = await conversationForLead(lead, chosen.channel, lead.ownerId);
    // Files go only where the channel supports them (WhatsApp, email); elsewhere the text is sent without them.
    msg = await sendViaChannel(null, conv.id, chosen.text, ["WHATSAPP", "GMAIL"].includes(chosen.channel) ? req.attachments : undefined, undefined, {
      blocks: emailBlocksFor(req.key, req.vars, { leadCode: lead.code, treatment: lead.treatment?.name, english: !chosen.picked || languageCode(chosen.picked.template.language) === "en" }),
    });
    if (msg.status !== "FAILED") {
      await prisma.message.update({ where: { id: msg.id }, data: { automationSource: source } });
      await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: new Date(), lastMessagePreview: chosen.text.slice(0, 160) } });
    }
  }
  if (msg.status === "FAILED") {
    await recordRun({ ...base, status: "FAILED", reason: msg.uncertain ? "DELIVERY_UNCERTAIN" : "PROVIDER_REJECTED", summary: `${tp.label}: ${via} send failed`, error: msg.errorMessage, details: { channel: chosen.channel, messageId: msg.id } });
    if (msg.uncertain) throw new UncertainOutcomeError(`Delivery uncertain: ${msg.errorMessage ?? "network error"}`);
    throw new PermanentJobError(msg.errorMessage ?? "The provider rejected the message");
  }
  await logActivity(prisma, lead.id, null, "MESSAGE", `Automatic ${tp.label} sent via ${via}`, { metadata: { automation: req.key, messageId: msg.id, channel: chosen.channel } });
  await recordRun({ ...base, status: "SUCCESS", summary: `${tp.label}: sent via ${via}`, details: { channel: chosen.channel, mode: chosen.mode, messageId: msg.id } });
  return { status: "SENT", messageId: msg.id, channel: chosen.channel, text: chosen.text };
}
