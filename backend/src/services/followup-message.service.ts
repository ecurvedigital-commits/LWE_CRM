import type { Channel } from "@prisma/client";
import { logger } from "../config/logger.js";
import { prisma } from "../config/prisma.js";
import { realtime } from "../realtime/socket.js";
import { ApiError } from "../utils/errors.js";
import { languageCode } from "../utils/language.js";
import { isRealName } from "../utils/phone.js";
import { automationState } from "./ai-settings.service.js";
import { messagingDecision } from "./consent.service.js";
import type { OutboundAttachment } from "../integrations/types.js";
import { copyToPatientDocuments } from "./assistant-files.service.js";
import { sendViaChannel } from "./integration.service.js";
import { logActivity, syncNextFollowUp } from "./lead.service.js";
import { notify } from "./notification.service.js";

/** Automatic sends are retried this many times (5, 10 min apart) before a person has to step in. */
export const MAX_AUTO_SEND_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5 * 60_000;

type LeadForConversation = {
  id: string;
  code: string;
  ownerId: string | null;
  patient: { id: string; fullName: string; email: string | null; phone: string | null; whatsappNumber: string | null };
};

/**
 * Opens (or reuses) the conversation used to message a lead's patient on a channel.
 * WhatsApp / Gmail / Phone can start a new thread from the patient's phone or email;
 * Instagram and Facebook can only reply to a patient who has messaged the page before.
 */
export async function conversationForLead(lead: LeadForConversation, channel: Channel, fallbackAssigneeId: string | null) {
  const p = lead.patient;
  if (channel === "INSTAGRAM" || channel === "FACEBOOK") {
    const conv = await prisma.conversation.findFirst({ where: { channel, OR: [{ leadId: lead.id }, { patientId: p.id }] }, orderBy: { lastMessageAt: "desc" } });
    if (!conv) throw ApiError.badRequest(`${p.fullName} has not messaged you on ${channel === "INSTAGRAM" ? "Instagram" : "Facebook"} yet, so a message cannot be started there. Use WhatsApp or Email instead.`);
    return conv;
  }
  if (!["WHATSAPP", "GMAIL", "PHONE"].includes(channel)) throw ApiError.badRequest(`Messages cannot be sent through ${channel.toLowerCase()}`);
  const handle = channel === "GMAIL" ? p.email : p.whatsappNumber ?? p.phone;
  if (!handle) throw ApiError.badRequest(channel === "GMAIL" ? `${p.fullName} has no email address` : `${p.fullName} has no phone / WhatsApp number`);
  const threadId = channel === "WHATSAPP" ? handle.replace(/^\+/, "") : channel === "GMAIL" ? `new:${handle}` : handle;
  const existing = await prisma.conversation.findFirst({ where: { channel, OR: [{ externalThreadId: threadId }, { leadId: lead.id }] } });
  if (existing) return existing;
  return prisma.conversation.create({
    data: {
      channel, externalThreadId: threadId, patientId: p.id, leadId: lead.id, contactName: p.fullName, contactHandle: handle,
      assignedToId: lead.ownerId ?? fallbackAssigneeId, subject: channel === "GMAIL" ? `Your enquiry with LWE (${lead.code})` : null,
    },
  });
}

/** Stands in for the treatment name when it is not known yet. */
const TREATMENT_WORD: Record<string, string> = { hi: "इलाज", "hi-latn": "ilaaj", bn: "চিকিৎসা", mr: "उपचार", gu: "સારવાર", ta: "சிகிச்சை", te: "చికిత్స", ur: "علاج", ne: "उपचार", ar: "العلاج", fa: "درمان", ru: "лечение", fr: "traitement", es: "tratamiento", pt: "tratamento", sw: "matibabu" };

/**
 * Fills {name}, {firstName}, {leadCode} and {treatment} in a message, plus any `extra` values an automation
 * provides ({hospital}, {arrivalDate}, {balance}…). Unknown or empty placeholders are left as they are.
 */
export function renderMessage(text: string, lead: { code: string; patient: { fullName: string }; treatment?: { name: string } | null }, extra: Record<string, string | null | undefined> = {}, language?: string) {
  // A contact without a profile name is stored under the phone number: greet with "Hello there", not the number.
  const fullName = lead.patient.fullName.trim();
  const name = isRealName(fullName) ? fullName : "there";
  const code = languageCode(language)?.split("-")[0] ?? "en";
  // "there" only reads well in English: elsewhere greet a contact without a name with no name at all.
  if (code !== "en" && !isRealName(fullName)) text = text.replace(/\s*\{\s*(firstName|name)\s*\}/gi, "");
  const vars: Record<string, string> = {
    name,
    firstname: name.replace(/^(dr|mr|mrs|ms|miss)\.?\s+/i, "").split(/\s+/)[0] ?? name,
    leadcode: lead.code,
    treatment: lead.treatment?.name ?? (code === "en" ? "your treatment" : TREATMENT_WORD[languageCode(language)!] ?? "treatment"),
  };
  // An explicit "" fills the placeholder with nothing (optional text); null/undefined leaves it unfilled.
  for (const [k, v] of Object.entries(extra)) if (v !== null && v !== undefined) vars[k.toLowerCase()] = v;
  const out = text.replace(/\{\s*(\w+)\s*\}/g, (m, k: string) => vars[k.toLowerCase()] ?? m);
  // Automation text with an empty optional value would show a double space; staff-written text is left untouched.
  return Object.keys(extra).length ? out.replace(/[ \t]{2,}/g, " ").trim() : out;
}

/** The ids in a follow-up's attachments JSON ([{ assistantFileId }]). */
export function attachmentIds(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.map((a) => (a as { assistantFileId?: unknown })?.assistantFileId).filter((v): v is string => typeof v === "string") : [];
}

async function templateForFollowUp(templateId: string) {
  const t = await prisma.messageTemplate.findUnique({ where: { id: templateId }, include: { versions: true } });
  if (!t || !t.active) throw ApiError.badRequest("The message template is no longer available");
  return { template: t, body: t.versions.find((v) => v.version === t.currentVersion)?.body ?? "" };
}

/** Copies a follow-up's files into the patient's documents and returns them ready to send. */
async function filesForSend(raw: unknown, target: { patientId: string; leadId: string; userId: string | null }) {
  const ids = attachmentIds(raw);
  const outbound: OutboundAttachment[] = [];
  const refs: { name: string; mimeType: string; size: number; documentId: string }[] = [];
  if (!ids.length) return { outbound, refs };
  const rows = await prisma.assistantFile.findMany({ where: { id: { in: ids } } });
  for (const id of ids) {
    const f = rows.find((r) => r.id === id);
    if (!f) throw new Error("An attached file was deleted, so the message was not sent");
    const copy = await copyToPatientDocuments(f, target);
    outbound.push(copy.outbound);
    refs.push(copy.ref);
  }
  return { outbound, refs };
}

const WHATSAPP_WINDOW_MS = 24 * 60 * 60_000;
/** Follow-ups the patient asked for ("message me in two days"). A later reply does not cancel them. */
export const PATIENT_REQUEST = "PATIENT";

const CHANNEL_LABEL: Record<string, string> = { WHATSAPP: "WhatsApp", GMAIL: "Email", INSTAGRAM: "Instagram", FACEBOOK: "Facebook" };

/**
 * Sends a follow-up's message to the patient now. On success the follow-up is completed;
 * on failure the error and attempt count are stored and the assignee is told after the last attempt.
 */
export async function sendFollowUpMessage(followUpId: string, actorUserId: string | null) {
  const fu = await prisma.followUp.findUnique({
    where: { id: followUpId },
    include: { lead: { include: { patient: true, treatment: { select: { name: true } } } } },
  });
  if (!fu) throw ApiError.notFound("Follow-up");
  if (fu.status !== "PENDING") throw ApiError.badRequest("This follow-up is already closed");
  if (!fu.sendChannel || (!fu.message?.trim() && !fu.templateId && !attachmentIds(fu.attachments).length)) throw ApiError.badRequest("This follow-up has no message or channel to send");
  if (fu.lead.deletedAt) throw ApiError.badRequest("The lead has been deleted");
  // Staff-scheduled messages are sent to anyone who has not opted out (the existing behaviour).
  const decision = messagingDecision(fu.lead.patient.messagingConsent, "REPLY");
  if (!decision.allowed) {
    await prisma.followUp.update({ where: { id: fu.id }, data: { status: "CANCELLED", outcome: decision.reason, completedAt: new Date() } });
    await syncNextFollowUp(prisma, fu.leadId);
    throw ApiError.badRequest(`Not sent: ${decision.reason.toLowerCase()}`);
  }

  // Messages the AI scheduled at the patient's request follow the AI switches, unless a person sends them.
  if (!actorUserId && fu.source === PATIENT_REQUEST) {
    if (fu.lead.aiMode === "OFF" || fu.lead.aiPausedAt) {
      const row = await prisma.followUp.update({ where: { id: fu.id }, data: { autoSend: false } });
      return { ok: false as const, error: "Automation is off for this lead: left as a reminder for staff", followUp: row };
    }
    if ((await automationState()).dryRun) {
      const row = await prisma.followUp.update({ where: { id: fu.id }, data: { status: "COMPLETED", completedAt: new Date(), outcome: "Recorded in dry-run (not sent)" } });
      await logActivity(prisma, fu.leadId, null, "MESSAGE", `Message the patient asked for recorded in dry-run (not sent): ${(fu.message ?? "").slice(0, 120)}`, { metadata: { followUpId: fu.id, dryRun: true } });
      await syncNextFollowUp(prisma, fu.leadId);
      return { ok: true as const, followUp: row };
    }
  }

  const sender = actorUserId ?? fu.createdById ?? fu.assignedToId;
  const label = CHANNEL_LABEL[fu.sendChannel] ?? fu.sendChannel;
  try {
    const conv = await conversationForLead(fu.lead, fu.sendChannel, fu.assignedToId);
    let msg;
    let template = fu.templateId ? await templateForFollowUp(fu.templateId) : null;
    const approved = (t: typeof template) => t?.template.metaStatus === "APPROVED" && !!t.template.metaTemplateName;
    // Outside 24 hours WhatsApp accepts free text and files but never delivers them, so an automatic
    // message must not be reported as sent. A person sending now decides for themselves, as in the inbox.
    if (!actorUserId && fu.sendChannel === "WHATSAPP" && !approved(template) && (!conv.lastInboundAt || Date.now() - conv.lastInboundAt.getTime() > WHATSAPP_WINDOW_MS)) {
      const { pickAutomationTemplate } = await import("./template.service.js");
      const { patientLanguage } = await import("./template-language.service.js");
      template = fu.source === PATIENT_REQUEST ? await pickAutomationTemplate("requested_message", "WHATSAPP", await patientLanguage(fu.leadId, fu.lead.patient.preferredLanguage, "WHATSAPP"), true) : null;
      if (!template) throw new Error("The patient's last WhatsApp message is more than 24 hours old, so WhatsApp only allows a template approved by Meta. Use email, or approve a template in Templates.");
    }
    if (template && fu.sendChannel === "WHATSAPP" && approved(template)) {
      // A Meta-approved WhatsApp template also reaches patients outside the 24-hour window.
      const { sendTemplateToLead } = await import("./template.service.js");
      msg = await sendTemplateToLead(fu.lead, template, sender);
    } else {
      const text = renderMessage(template?.body ?? fu.message ?? "", fu.lead);
      const files = await filesForSend(fu.attachments, { patientId: fu.lead.patientId, leadId: fu.leadId, userId: sender });
      msg = await sendViaChannel(sender ? { id: sender } : null, conv.id, text, files.outbound.length ? files.outbound : undefined, files.refs.length ? files.refs : undefined);
    }
    const body = msg.body;
    await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: new Date(), lastMessagePreview: msg.body.slice(0, 160), ...(conv.leadId ? {} : { leadId: fu.leadId, patientId: fu.lead.patientId }) } });
    realtime.conversationEvent("message:new", { id: conv.id, assignedToId: conv.assignedToId, leadOwnerId: fu.lead.ownerId }, { messageId: msg.id });
    if (msg.status === "FAILED") throw new Error(msg.errorMessage ?? `${label} rejected the message`);

    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.followUp.update({
        where: { id: fu.id },
        data: { status: "COMPLETED", completedAt: new Date(), autoSentAt: new Date(), autoSendError: null, autoSendAttempts: { increment: 1 }, outcome: `${actorUserId ? "Message" : "Automatic message"} sent via ${label}` },
      });
      await logActivity(tx, fu.leadId, sender, "MESSAGE", `${actorUserId ? "Follow-up message" : "Automatic follow-up message"} sent via ${label}: ${body.slice(0, 120)}`, { metadata: { followUpId: fu.id, messageId: msg.id } });
      await syncNextFollowUp(tx, fu.leadId);
      return row;
    });
    realtime.leadEvent("lead:updated", { id: fu.leadId, ownerId: fu.lead.ownerId });
    return { ok: true as const, followUp: updated };
  } catch (e) {
    const error = ((e as Error).message || "Sending failed").replace(", or add this as an internal note.", " to send follow-up messages.").slice(0, 500);
    const row = await prisma.followUp.update({ where: { id: fu.id }, data: { autoSendError: error, autoSendAttempts: { increment: 1 } } });
    const recipient = fu.assignedToId ?? fu.lead.ownerId;
    if (!actorUserId && row.autoSendAttempts >= MAX_AUTO_SEND_ATTEMPTS && recipient) {
      await notify(recipient, { type: "followup.autosend_failed", title: "Automatic follow-up not sent", body: `${fu.lead.patient.fullName} (${fu.lead.code}) – ${label}: ${error}`, link: "/follow-ups" });
    }
    logger.warn({ followUpId: fu.id, channel: fu.sendChannel, error }, "Follow-up message failed");
    return { ok: false as const, error, followUp: row };
  }
}

let running = false;

/** Scheduler job: sends every automatic follow-up message whose time has come. */
export async function sendDueAutoMessages() {
  if (running) return 0;
  // The global AI pause is an emergency stop for every automatic message, including scheduled follow-ups.
  if ((await automationState()).paused) return 0;
  running = true;
  try {
    const now = Date.now();
    const due = await prisma.followUp.findMany({
      where: { autoSend: true, status: "PENDING", autoSentAt: null, dueAt: { lte: new Date(now) }, autoSendAttempts: { lt: MAX_AUTO_SEND_ATTEMPTS }, lead: { deletedAt: null } },
      orderBy: { dueAt: "asc" },
      select: { id: true, autoSendAttempts: true, updatedAt: true },
      take: 50,
    });
    let sent = 0;
    for (const fu of due) {
      // Back off between retries so a temporary provider problem can clear.
      if (fu.autoSendAttempts > 0 && now - fu.updatedAt.getTime() < RETRY_DELAY_MS * fu.autoSendAttempts) continue;
      const r = await sendFollowUpMessage(fu.id, null).catch((err) => ({ ok: false as const, error: (err as Error).message }));
      if (r.ok) sent++;
    }
    return sent;
  } finally {
    running = false;
  }
}
