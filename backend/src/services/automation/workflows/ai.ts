import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { Prisma, type Gender, type LeadPriority, type LeadTier } from "@prisma/client";
import * as z4 from "zod/v4";
import { prisma } from "../../../config/prisma.js";
import type { AuthUser } from "../../../models/types.js";
import { realtime } from "../../../realtime/socket.js";
import { ApiError } from "../../../utils/errors.js";
import { normalizePhone } from "../../../utils/phone.js";
import { aiConfigured, aiModels, AiRefusalError, callClaude, describeAiError, matches, textOf } from "../../ai-client.service.js";
import { emergencyNotice, looksLikeEmergency, SAFETY_RULES } from "../../ai-assistant.service.js";
import { contextMessage, firstName, knowledgeBase, leadContext } from "../../ai-context.service.js";
import { DeferJobError, PermanentJobError } from "../../job-queue.service.js";
import { findDuplicatePatient, leadInclude, logActivity } from "../../lead.service.js";
import { createApproval, registerApprovalKind } from "../approvals.js";
import { onAutomationEvent } from "../events.js";
import { enquirySoFar } from "../enquiry.js";
import { defineAutomationJob } from "../jobs.js";
import { GREETING_RULE, TOPIC_RULES } from "../message-topic.js";
import { PLAN_TIERS, TIER_LABELS, basePrice, priceForTier, type PlanTier } from "../plan-pricing.js";
import { scheduleAutomation } from "../queue.js";
import { ruleAllows } from "../rules.js";
import { mask, recordRun } from "../run-log.js";
import { sendAutomated } from "../send.js";
import { getAutomationSettings } from "../settings.js";

/**
 * Phase 2 – the Claude layer. Every call goes through ai-client.service (one key, cost recorded). Without a key the
 * features degrade: extraction is skipped, scoring uses the rule part only, plan drafts use a fixed outline.
 * Claude never sets prices (plan-pricing.ts does), never overwrites what a person entered, and never interprets
 * symptoms or reports. Emergencies keep going through the existing handoff in afterAnalysis.
 */

const HOUR = 3_600_000;

/** Errors that will not fix themselves on retry (key rejected, model missing) stop the job; others are retried. */
function rethrowAi(e: unknown): never {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError || e instanceof Anthropic.NotFoundError || e instanceof Anthropic.BadRequestError) {
    throw new PermanentJobError(describeAiError(e));
  }
  throw e instanceof Error ? new Error(describeAiError(e)) : e;
}

// ───────────────────────── Extraction ─────────────────────────

const ExtractionSchema = z4.object({
  treatment: z4.string().nullable().describe("Exact name from <catalogue> of the treatment the patient asks about, or null if unclear or not in the catalogue"),
  treatment_sought_text: z4.string().nullable().describe("What the patient says they want treated, in a few English words, without interpreting symptoms"),
  patient_age: z4.number().int().nullable(),
  gender: z4.enum(["MALE", "FEMALE", "OTHER"]).nullable(),
  country: z4.string().nullable().describe("Country the patient lives in, English name"),
  city: z4.string().nullable(),
  preferred_hospital: z4.string().nullable().describe("Hospital name the patient prefers, if they named one"),
  preferred_doctor: z4.string().nullable(),
  preferred_city: z4.string().nullable().describe("City in India where they want treatment, if stated"),
  budget_amount: z4.number().nullable(),
  budget_currency: z4.string().nullable().describe("ISO currency code of the budget, e.g. INR, USD"),
  treatment_timing: z4.string().nullable().describe("When they want treatment: YYYY-MM, YYYY-MM-DD, or words like 'as soon as possible'"),
  attendants: z4.number().int().nullable().describe("Number of people travelling or coming with the patient"),
  reports_available: z4.boolean().nullable().describe("True if they say they have or sent medical reports"),
  needs_invitation_letter: z4.boolean().nullable().describe("Only for patients travelling from another country; otherwise null"),
  has_passport: z4.boolean().nullable().describe("Only for patients travelling from another country; otherwise null"),
  language: z4.string().nullable().describe("ISO 639-1 code of the language the patient writes in"),
  urgency: z4.enum(["LOW", "MEDIUM", "HIGH"]).nullable().describe("How soon they want to proceed. Medical emergencies are not handled here."),
  intent_score: z4.number().int().describe("0–100: how likely this patient is to go ahead with treatment through us, from their engagement and details. Never higher because of symptoms or a medical emergency."),
  score_reason: z4.string().describe("One short English sentence for staff explaining the score"),
});
type Extraction = z4.infer<typeof ExtractionSchema>;

const EXTRACT_SYSTEM = `You read a patient's conversation with the care team of a medical CRM and extract the enquiry details staff need. Return only the JSON requested.
Use null for anything the patient did not clearly say. Do not guess and do not infer medical facts: never interpret symptoms, reports or diagnoses.
${SAFETY_RULES}`;

type Provenance = { value: unknown; source: "AI" | "HUMAN"; at: string; previous?: unknown };
type Stored = { fields?: Record<string, Provenance>; details?: Record<string, unknown> };

/**
 * A field may be written by the AI when it is empty, or when it still holds the value the AI wrote last time.
 * Anything else was entered by a person and is never overwritten.
 */
export function mayWrite(current: unknown, prov: Provenance | undefined) {
  if (current === null || current === undefined || current === "") return true;
  return prov?.source === "AI" && String(prov.value) === String(current);
}

const nameMatch = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

async function runExtractionCall(leadId: string) {
  const [{ profile, transcript }, { catalogue }, models] = await Promise.all([leadContext(leadId), knowledgeBase(), aiModels()]);
  const format = zodOutputFormat(ExtractionSchema);
  try {
    const { response, usage } = await callClaude({
      feature: "enquiry_details", model: models.classify, system: EXTRACT_SYSTEM, effort: "low", maxTokens: 2000,
      format: { type: "json_schema", schema: format.schema as Record<string, unknown> },
      messages: [contextMessage({ profile, transcript, catalogue, task: "Extract the enquiry details from the whole conversation." })],
    });
    const parsed = ExtractionSchema.safeParse(JSON.parse(textOf(response) || "null"));
    if (!parsed.success) throw new Error(`Extraction did not match the schema: ${parsed.error.message.slice(0, 200)}`);
    return { data: parsed.data, costUsd: usage.costUsd };
  } catch (e) {
    if (e instanceof AiRefusalError) return null;
    return rethrowAi(e);
  }
}

/** Fills empty lead / patient fields from the extraction and keeps the rest (with provenance) in Lead.aiExtracted. */
async function applyExtraction(leadId: string, x: Extraction) {
  const lead = await prisma.lead.findUniqueOrThrow({ where: { id: leadId }, include: { patient: true } });
  const stored = (lead.aiExtracted ?? {}) as Stored;
  const prov: Record<string, Provenance> = { ...(stored.fields ?? {}) };
  const at = new Date().toISOString();
  const leadData: Prisma.LeadUncheckedUpdateInput = {};
  const patientData: Prisma.PatientUncheckedUpdateInput = {};
  const filled: string[] = [];

  const consider = (field: string, current: unknown, next: unknown, write: () => void, label: string) => {
    if (next === null || next === undefined || next === "") return;
    if (!mayWrite(current, prov[field])) { prov[field] = { value: current, source: "HUMAN", at: prov[field]?.at ?? at }; return; }
    if (String(current ?? "") === String(next)) return;
    write();
    prov[field] = { value: next, source: "AI", at };
    filled.push(label);
  };

  if (x.treatment) {
    const t = (await prisma.treatment.findMany({ where: { isActive: true }, select: { id: true, name: true } })).find((c) => nameMatch(c.name, x.treatment!));
    if (t) consider("treatmentId", lead.treatmentId, t.id, () => { leadData.treatmentId = t.id; }, `treatment (${t.name})`);
  }
  if (x.preferred_hospital) {
    const hospitals = await prisma.hospital.findMany({ where: { status: "ACTIVE" }, select: { id: true, name: true } });
    const h = hospitals.find((c) => c.name.toLowerCase().includes(x.preferred_hospital!.toLowerCase()) || x.preferred_hospital!.toLowerCase().includes(c.name.toLowerCase()));
    if (h) consider("hospitalId", lead.hospitalId, h.id, () => { leadData.hospitalId = h.id; }, `preferred hospital (${h.name})`);
  }
  consider("country", lead.patient.country, x.country, () => { patientData.country = x.country; }, "country");
  consider("city", lead.patient.city, x.city, () => { patientData.city = x.city; }, "city");
  consider("gender", lead.patient.gender, x.gender, () => { patientData.gender = x.gender as Gender; }, "gender");
  consider("preferredLanguage", lead.patient.preferredLanguage, x.language?.slice(0, 10), () => { patientData.preferredLanguage = x.language!.slice(0, 10); }, "language");

  const details = {
    treatmentSought: x.treatment_sought_text, patientAge: x.patient_age, preferredDoctor: x.preferred_doctor, preferredCity: x.preferred_city,
    budget: x.budget_amount ? { amount: x.budget_amount, currency: (x.budget_currency ?? "").toUpperCase().slice(0, 3) || null } : null,
    treatmentTiming: x.treatment_timing, attendants: x.attendants, reportsAvailable: x.reports_available,
    needsInvitationLetter: x.needs_invitation_letter, hasPassport: x.has_passport, urgency: x.urgency,
  };
  await prisma.$transaction(async (tx) => {
    if (Object.keys(patientData).length) await tx.patient.update({ where: { id: lead.patientId }, data: patientData });
    await tx.lead.update({ where: { id: leadId }, data: { ...leadData, aiExtracted: { fields: prov, details } as unknown as Prisma.InputJsonValue, aiExtractedAt: new Date() } });
    if (filled.length) await logActivity(tx, leadId, null, "NOTE", `AI filled from the conversation: ${filled.join(", ")}`, { metadata: { ai: true, automation: "ai_extract" } });
  });
  return { filled, details };
}

// ───────────────────────── Scoring ─────────────────────────

const PROGRESSED = new Set(["REPORTS_RECEIVED", "TP_PENDING", "TP_SHARED", "VIL_PENDING", "VIL_SHARED", "ARRIVAL", "TREATMENT_IN_PROGRESS", "TREATMENT_DONE"]);
export const tierFor = (score: number): LeadTier => (score >= 70 ? "HOT" : score >= 40 ? "WARM" : "COLD");

/** Deterministic half of the score: what we know about the lead and how engaged the patient is. */
export function ruleScore(f: {
  hasTreatment: boolean; hasCountry: boolean; hasPhone: boolean; reportsShared: boolean; hasValue: boolean;
  timingWithin90Days: boolean; inboundCount: number; repliedWithin3Days: boolean; progressed: boolean;
}) {
  let s = 0;
  const why: string[] = [];
  const add = (cond: boolean, pts: number, label: string) => { if (cond) { s += pts; why.push(label); } };
  add(f.hasTreatment, 15, "treatment known");
  add(f.hasCountry, 5, "country known");
  add(f.hasPhone, 10, "phone/WhatsApp");
  add(f.reportsShared, 20, "reports shared");
  add(f.hasValue, 5, "budget/value known");
  add(f.timingWithin90Days, 15, "wants treatment within 3 months");
  add(f.inboundCount >= 3, 10, "several replies");
  add(f.repliedWithin3Days, 10, "replied recently");
  add(f.progressed, 10, "journey progressed");
  return { score: Math.min(100, s), why };
}

function timingWithin90Days(t: string | null | undefined, now = new Date()) {
  if (!t) return false;
  if (/soon|asap|urgent|immediately|this month|next month|next week/i.test(t)) return true;
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(t.trim());
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3] ?? 15)));
  const days = (d.getTime() - now.getTime()) / 86_400_000;
  return days >= -15 && days <= 90;
}

async function scoreLead(leadId: string, aiPart: { score: number; reason: string } | null, details: Record<string, unknown> | null) {
  const lead = await prisma.lead.findUniqueOrThrow({
    where: { id: leadId },
    include: { patient: { select: { phone: true, whatsappNumber: true, country: true, documents: { select: { type: true } } } } },
  });
  const inbound = await prisma.message.findMany({ where: { conversation: { leadId }, direction: "INBOUND", kind: { not: "INTERNAL_NOTE" } }, orderBy: { createdAt: "desc" }, take: 20, select: { createdAt: true, body: true } });
  const rule = ruleScore({
    hasTreatment: !!lead.treatmentId, hasCountry: !!lead.patient.country, hasPhone: !!(lead.patient.phone || lead.patient.whatsappNumber),
    reportsShared: lead.patient.documents.some((d) => d.type === "MEDICAL_REPORT") || details?.reportsAvailable === true,
    hasValue: !!lead.estimatedValueInr || !!details?.budget, timingWithin90Days: timingWithin90Days(details?.treatmentTiming as string | null),
    inboundCount: inbound.length, repliedWithin3Days: !!inbound[0] && Date.now() - inbound[0].createdAt.getTime() < 3 * 24 * HOUR, progressed: PROGRESSED.has(lead.status),
  });
  const score = aiPart ? Math.round(0.5 * rule.score + 0.5 * Math.max(0, Math.min(100, aiPart.score))) : rule.score;
  const tier = tierFor(score);
  const reason = (aiPart?.reason ? `${aiPart.reason} ` : "") + (rule.why.length ? `(${rule.why.join(", ")})` : "(little known yet)");

  // Priority: raised to HIGH for hot leads, only when a person has not chosen it; an AI raise is undone when the lead cools.
  // Emergencies are not sales signals: a lead whose latest message looks like an emergency keeps its priority (handoff covers it).
  const stored = (lead.aiExtracted ?? {}) as Stored;
  const prov = { ...(stored.fields ?? {}) };
  const emergency = !!inbound[0] && looksLikeEmergency(inbound[0].body);
  let priority: LeadPriority | undefined;
  if (!emergency) {
    const now = new Date().toISOString();
    // A priority the AI set that no longer matches was changed by a person since: it is theirs from now on.
    if (prov.priority?.source === "AI" && prov.priority.value !== lead.priority) prov.priority = { value: lead.priority, source: "HUMAN", at: now };
    const p = prov.priority;
    if (p?.source !== "HUMAN" && tier === "HOT" && (lead.priority === "LOW" || lead.priority === "MEDIUM")) {
      priority = "HIGH";
      prov.priority = { value: "HIGH", source: "AI", at: now, previous: lead.priority };
    } else if (p?.source === "AI" && tier !== "HOT" && p.previous) {
      priority = p.previous as LeadPriority; // the lead cooled: undo only the AI's own raise
      delete prov.priority;
    }
  }
  const updated = await prisma.lead.update({
    where: { id: leadId },
    data: { leadScore: score, leadTier: tier, leadScoreReason: reason.slice(0, 500), leadScoredAt: new Date(), ...(priority ? { priority } : {}), aiExtracted: { ...stored, fields: prov } as unknown as Prisma.InputJsonValue },
  });
  if (priority) await logActivity(prisma, leadId, null, "NOTE", `Lead scored ${tier.toLowerCase()} (${score}); priority set to ${priority.toLowerCase()}`, { metadata: { ai: true, automation: "ai_score" } });
  if (lead.leadTier !== tier || priority) realtime.leadEvent("lead:updated", await prisma.lead.findUniqueOrThrow({ where: { id: leadId }, include: leadInclude }));
  return { score, tier, reason, priority: updated.priority, rulePart: rule.score, aiPart: aiPart?.score ?? null };
}

/** Extraction + scoring for one lead. `force` ignores the rule switches (staff clicked "Analyse with AI"). */
export async function analyzeLead(leadId: string, opts: { force?: boolean; runKey?: string; jobId?: string } = {}) {
  const started = Date.now();
  const cfg = await getAutomationSettings();
  const facts = {};
  const wantExtract = opts.force || (cfg.ai.autoExtract && (await ruleAllows("ai_extract", facts)).allowed);
  const wantScore = opts.force || (cfg.ai.autoScore && (await ruleAllows("ai_score", facts)).allowed);
  const base = { key: opts.runKey ?? `auto:ai:manual:${leadId}:${started}`, trigger: opts.force ? "MANUAL" : "MESSAGE_RECEIVED", jobId: opts.jobId, entityType: "Lead", entityId: leadId, leadId, startedAt: started };
  if (!wantExtract && !wantScore) return recordRun({ ...base, status: "SKIPPED", reason: "RULE_OFF", summary: "AI analysis is switched off" });

  const configured = await aiConfigured();
  const call = configured ? await runExtractionCall(leadId) : null;
  let details: Record<string, unknown> | null = ((await prisma.lead.findUnique({ where: { id: leadId }, select: { aiExtracted: true } }))?.aiExtracted as Stored | null)?.details ?? null;
  let filled: string[] = [];
  if (call && wantExtract) ({ filled, details } = await applyExtraction(leadId, call.data));
  const score = wantScore ? await scoreLead(leadId, call ? { score: call.data.intent_score, reason: call.data.score_reason } : null, details) : null;

  const parts = [
    wantExtract ? (call ? (filled.length ? `filled ${filled.join(", ")}` : "no new details") : configured ? "Claude declined; nothing filled" : "Claude is not connected; details not read") : null,
    score ? `scored ${score.tier.toLowerCase()} (${score.score}${call ? "" : ", rules only"})` : null,
  ].filter(Boolean);
  await recordRun({ ...base, status: "SUCCESS", summary: `AI analysis: ${parts.join("; ")}`, details: { filled, score }, costUsd: call?.costUsd ?? 0 });
  return { filled, details, score, aiUsed: !!call, costUsd: call?.costUsd ?? 0 };
}

// ───────────────────────── Missing contact ─────────────────────────

const PHONE_IN_TEXT = /(?:\+|00)?\d[\d\s\-().]{6,20}\d/g;

/** A phone number in a patient's reply. Requires a country code (+ or 00) or at least 11 digits, so dates and amounts are not mistaken. */
export function findPhoneInText(text: string): string | null {
  for (const m of text.matchAll(PHONE_IN_TEXT)) {
    const raw = m[0];
    const digits = raw.replace(/\D/g, "");
    const hasCode = /^\s*(\+|00)/.test(raw);
    if (!hasCode && digits.length < 11) continue;
    const phone = normalizePhone(raw);
    if (phone) return phone;
  }
  return null;
}

async function handleContactReply(leadId: string, messageId: string) {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, include: { patient: true } });
  if (!lead || !lead.contactRequestedAt || lead.patient.phone || lead.patient.whatsappNumber) return;
  const message = await prisma.message.findUnique({ where: { id: messageId }, select: { body: true, direction: true } });
  if (!message || message.direction !== "INBOUND") return;
  const phone = findPhoneInText(message.body);
  if (!phone) return;
  const key = `auto:contact:detected:${leadId}:${messageId}`;
  const dup = await findDuplicatePatient(prisma, { phone }, lead.patientId);
  if (!dup) {
    await prisma.patient.update({ where: { id: lead.patientId }, data: { whatsappNumber: phone, phone } });
    await logActivity(prisma, leadId, null, "NOTE", `WhatsApp number ${mask(phone)} saved from the patient's reply`, { metadata: { automation: "contact_ask" } });
    await recordRun({ key, trigger: "MESSAGE_RECEIVED", status: "SUCCESS", summary: `WhatsApp number saved from the reply (${mask(phone)})`, entityType: "Lead", entityId: leadId, leadId });
    return;
  }
  await createApproval({
    kind: "PATIENT_MERGE", entityType: "Patient", entityId: lead.patientId, leadId,
    title: `${lead.patient.fullName} (${lead.patient.code}) sent a number that belongs to ${dup.fullName} (${dup.code}) – merge?`,
    payload: { from: `${lead.patient.fullName} · ${lead.patient.code}`, into: `${dup.fullName} · ${dup.code}`, phone: mask(phone), channel: lead.channel },
    secret: { sourcePatientId: lead.patientId, targetPatientId: dup.id, phone },
  });
  await recordRun({ key, trigger: "MESSAGE_RECEIVED", status: "PENDING_APPROVAL", summary: `Number ${mask(phone)} belongs to ${dup.code}: merge waiting for approval`, entityType: "Lead", entityId: leadId, leadId });
}

/** Moves everything of the source patient to the target patient, fills the target's empty details, then removes the source. */
export async function mergePatients(sourceId: string, targetId: string, actorId: string) {
  if (sourceId === targetId) throw ApiError.badRequest("Cannot merge a patient into itself");
  return prisma.$transaction(async (tx) => {
    const [src, dst] = await Promise.all([tx.patient.findUnique({ where: { id: sourceId } }), tx.patient.findUnique({ where: { id: targetId } })]);
    if (!src || !dst) throw ApiError.conflict("One of the patients no longer exists (already merged?)");
    const leads = await tx.lead.findMany({ where: { patientId: sourceId }, select: { id: true } });
    await tx.lead.updateMany({ where: { patientId: sourceId }, data: { patientId: targetId } });
    await tx.conversation.updateMany({ where: { patientId: sourceId }, data: { patientId: targetId } });
    await tx.patientDocument.updateMany({ where: { patientId: sourceId }, data: { patientId: targetId } });
    await tx.patientArrival.updateMany({ where: { patientId: sourceId }, data: { patientId: targetId } });
    const fill: Prisma.PatientUpdateInput = {};
    for (const k of ["instagramHandle", "facebookPsid", "country", "city", "preferredLanguage", "timezone", "gender", "dateOfBirth"] as const) {
      if (dst[k] == null && src[k] != null) (fill as Record<string, unknown>)[k] = src[k];
    }
    const email = !dst.email && src.email ? src.email : null;
    await tx.patient.delete({ where: { id: sourceId } });
    await tx.patient.update({ where: { id: targetId }, data: { ...fill, ...(email ? { email } : {}) } });
    for (const l of leads) await logActivity(tx, l.id, actorId, "NOTE", `Patient ${src.code} merged into ${dst.code}`, { metadata: { merge: { from: src.code, into: dst.code } } });
    return { mergedInto: dst.code, movedLeads: leads.length };
  });
}

// ───────────────────────── Reply suggestions ─────────────────────────

const SuggestionsSchema = z4.object({
  suggestions: z4.array(z4.object({ text: z4.string(), tone: z4.enum(["friendly", "concise", "detailed"]) })).describe("2 or 3 different replies"),
});

const SUGGEST_SYSTEM = `You suggest 2 or 3 alternative replies for a patient care coordinator of a medical CRM. A person reads, edits and sends them; nothing is sent automatically.
Each suggestion is complete, warm and under 100 words, with a different tone (friendly, concise, detailed). Ask at most one question per reply.
${TOPIC_RULES}
${GREETING_RULE}
${SAFETY_RULES}`;

export async function suggestReplies(conversationId: string, language: "patient" | "en") {
  const cfg = await getAutomationSettings();
  if (!cfg.ai.suggestionsEnabled) throw ApiError.badRequest("AI reply suggestions are switched off in Automations › Settings");
  const conv = await prisma.conversation.findUnique({ where: { id: conversationId }, select: { id: true, leadId: true } });
  if (!conv?.leadId) throw ApiError.badRequest("Link this conversation to a lead first");
  const last = await prisma.message.findFirst({ where: { conversationId, direction: "INBOUND" }, orderBy: { createdAt: "desc" }, select: { body: true } });
  const [{ lead, profile, transcript }, { kb, catalogue }, models] = await Promise.all([leadContext(conv.leadId, conversationId), knowledgeBase(), aiModels()]);
  if (last && looksLikeEmergency(last.body)) {
    return { suggestions: [{ text: emergencyNotice(language === "en" ? "en" : lead.patient.preferredLanguage ?? "en"), tone: "concise" }], emergency: true, costUsd: 0 };
  }
  const langTask = language === "en" ? "Write the suggestions in English." : "Write the suggestions in the language of the patient's latest message.";
  const format = zodOutputFormat(SuggestionsSchema);
  try {
    const { response, usage } = await callClaude({
      feature: "reply_suggestions", model: models.reply, system: SUGGEST_SYSTEM, effort: "low", maxTokens: 2500,
      format: { type: "json_schema", schema: format.schema as Record<string, unknown> },
      messages: [contextMessage({ profile, transcript, kb, catalogue, task: `Suggest the next reply to the patient. ${langTask}` })],
    });
    const parsed = SuggestionsSchema.safeParse(JSON.parse(textOf(response) || "null"));
    if (!parsed.success || !parsed.data.suggestions.length) throw ApiError.badRequest("Claude did not return usable suggestions; try again");
    const suggestions = parsed.data.suggestions.slice(0, 3).map((s) => ({ text: s.text.trim().slice(0, 1500), tone: s.tone })).filter((s) => s.text);
    await recordRun({ trigger: "MANUAL", status: "SUCCESS", summary: `${suggestions.length} reply suggestions for ${firstName(lead.patient.fullName)}`, entityType: "Conversation", entityId: conversationId, leadId: lead.id, costUsd: usage.costUsd });
    return { suggestions, emergency: false, costUsd: usage.costUsd };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof AiRefusalError) throw ApiError.badRequest("Claude declined to suggest a reply here; please answer personally");
    throw new ApiError(502, describeAiError(e), "AI_ERROR");
  }
}

// ───────────────────────── Treatment plan drafts ─────────────────────────

const PlanTextSchema = z4.object({
  overview: z4.string().describe("2–4 sentences for the patient describing what the treatment generally involves, in plain words, without medical advice or promises"),
  expected_stay_days: z4.number().int().nullable().describe("Typical total stay in days if commonly known for this treatment, else null"),
  documents_needed: z4.array(z4.string()).describe("Documents the patient should send or bring, e.g. recent reports, ID"),
  inclusions: z4.array(z4.string()).describe("What such packages usually include, e.g. surgeon fees, hospital stay, standard medicines"),
  exclusions: z4.array(z4.string()).describe("What is usually not included, e.g. extra nights, complications, travel"),
});
type PlanText = z4.infer<typeof PlanTextSchema>;

const PLAN_SYSTEM = `You draft the written part of a treatment plan that a coordinator reviews before sending to a patient. Never write prices, costs or discounts (they are added separately).
Write for the patient in plain English. Keep it general: the treating doctor decides the actual treatment.
${SAFETY_RULES}`;

const bullet = (items: string[]) => items.filter(Boolean).map((i) => `• ${i}`).join("\n");
function planDetails(text: PlanText | null, tier: PlanTier, hospital: { name: string; city: string } | null, cost: ReturnType<typeof priceForTier>) {
  const lines = [
    `${TIER_LABELS[tier]} option${hospital ? ` – ${hospital.name}, ${hospital.city}` : ""}`,
    text?.overview ?? "Overview: to be completed by the coordinator after the hospital reviews the medical reports.",
    text?.documents_needed.length ? `Documents needed:\n${bullet(text.documents_needed)}` : "Documents needed:\n• Recent medical reports\n• Photo ID",
    text?.inclusions.length ? `Usually included:\n${bullet(text.inclusions)}` : null,
    text?.exclusions.length ? `Usually not included:\n${bullet(text.exclusions)}` : null,
    `Cost: ${cost.total ? "estimate shown above" : "to be confirmed by the hospital"}. The final amount depends on the doctor's assessment.`,
  ];
  return lines.filter(Boolean).join("\n\n");
}

export async function draftTreatmentPlans(leadId: string, user: AuthUser, opts: { tiers?: PlanTier[]; hospitalIds?: string[] } = {}) {
  const started = Date.now();
  const cfg = await getAutomationSettings();
  if (!cfg.ai.planDraftEnabled) throw ApiError.badRequest("AI plan drafts are switched off in Automations › Settings");
  const lead = await prisma.lead.findUniqueOrThrow({ where: { id: leadId }, include: { treatment: true, patient: { select: { fullName: true } } } });
  if (!lead.treatment) throw ApiError.badRequest("Choose the treatment on the lead first");
  const tiers = opts.tiers?.length ? [...new Set(opts.tiers)] : [...PLAN_TIERS];

  const hospitals = await prisma.hospital.findMany({
    where: { status: "ACTIVE", treatments: { some: { id: lead.treatment.id } }, ...(opts.hospitalIds?.length ? { id: { in: opts.hospitalIds } } : {}) },
    orderBy: { name: "asc" }, include: { doctors: { where: { status: "ACTIVE" }, orderBy: { experienceYears: { sort: "desc", nulls: "last" } }, select: { id: true, name: true, specialization: true } } },
  });
  const used = new Set<string>();
  const pick = (tier: PlanTier) => {
    const h = hospitals.find((x) => x.tier === tier && !used.has(x.id)) ?? hospitals.find((x) => !x.tier && !used.has(x.id)) ?? null;
    if (h) used.add(h.id);
    return h;
  };

  const priceItems = await prisma.knowledgeItem.findMany({ where: { approved: true, active: true, category: "PRICE" }, select: { id: true, title: true, content: true } });
  const base = basePrice({ id: lead.treatment.id, name: lead.treatment.name, avgCostInr: lead.treatment.avgCostInr ? Number(lead.treatment.avgCostInr) : null }, priceItems);

  let text: PlanText | null = null;
  let cost = 0;
  let aiNote: string | null = null;
  if (await aiConfigured()) {
    const models = await aiModels();
    const format = zodOutputFormat(PlanTextSchema);
    try {
      const { response, usage } = await callClaude({
        feature: "treatment_plan", model: models.reply, system: PLAN_SYSTEM, effort: "medium", maxTokens: 2500,
        reuse: (t) => matches(PlanTextSchema, t), // depends only on the treatment, not on the patient
        format: { type: "json_schema", schema: format.schema as Record<string, unknown> },
        messages: [{ role: "user", content: `<treatment>${lead.treatment.name} (${lead.treatment.category})${lead.treatment.description ? `: ${lead.treatment.description}` : ""}</treatment>\nDraft the written part of the plan.` }],
      });
      const parsed = PlanTextSchema.safeParse(JSON.parse(textOf(response) || "null"));
      if (parsed.success) text = parsed.data;
      else aiNote = "Claude's text did not match; a fixed outline was used";
      cost = usage.costUsd;
    } catch (e) {
      aiNote = e instanceof AiRefusalError ? "Claude declined; a fixed outline was used" : `Claude unavailable (${describeAiError(e)}); a fixed outline was used`;
    }
  } else aiNote = "Claude is not connected; a fixed outline was used";

  const plans = [];
  for (const tier of tiers) {
    const hospital = pick(tier);
    const doctor = hospital?.doctors[0] ?? null;
    const breakdown = priceForTier(base, tier, cfg.pricing.tierMultipliers);
    plans.push(await prisma.treatmentPlan.create({
      data: {
        leadId, hospitalId: hospital?.id ?? null, doctorId: doctor?.id ?? null, status: "DRAFT", tier, aiGenerated: true, createdById: user.id,
        estimatedCostInr: breakdown.total !== null ? new Prisma.Decimal(breakdown.total) : null, durationDays: text?.expected_stay_days ?? null,
        details: planDetails(text, tier, hospital, breakdown), costBreakdown: breakdown as unknown as Prisma.InputJsonValue,
      },
      include: { hospital: { select: { id: true, name: true } }, doctor: { select: { id: true, name: true } } },
    }));
  }
  await logActivity(prisma, leadId, user.id, "TREATMENT_PLAN", `AI drafted ${plans.length} treatment plan option(s) (${tiers.map((t) => TIER_LABELS[t]).join(", ")}) – review before sharing`, { metadata: { ai: true } });
  await recordRun({ trigger: "MANUAL", status: "SUCCESS", summary: `${plans.length} plan draft(s) for ${lead.patient.fullName}${aiNote ? ` – ${aiNote}` : ""}`, entityType: "Lead", entityId: leadId, leadId, costUsd: cost, startedAt: started, details: { tiers, priceSource: base.source.kind } });
  return { plans, note: aiNote, costUsd: cost };
}

// ───────────────────────── Wiring ─────────────────────────

type LeadPayload = { leadId: string; patientId: string };

export function registerAiWorkflows() {
  // Debounced: at most one analysis per lead per hour, a couple of minutes after the message (replies often come in bursts).
  onAutomationEvent("MESSAGE_RECEIVED", "ai_extract", async (e) => {
    if (!e.leadId || e.data?.kind === "CALL_LOG") return;
    const cfg = await getAutomationSettings();
    if (!cfg.ai.autoExtract && !cfg.ai.autoScore) return;
    const lead = await prisma.lead.findUnique({ where: { id: e.leadId }, select: { isDemo: true, deletedAt: true, aiMode: true, patientId: true } });
    if (!lead || lead.isDemo || lead.deletedAt || lead.aiMode === "OFF") return;
    const bucket = Math.floor(Date.now() / HOUR);
    await scheduleAutomation("ai_extract", { leadId: e.leadId, patientId: lead.patientId }, { key: `auto:ai:extract:${e.leadId}:${bucket}`, runAt: new Date(Date.now() + 2 * 60_000), entityType: "Lead", entityId: e.leadId });
  });

  onAutomationEvent("MESSAGE_RECEIVED", "contact_detect", async (e) => {
    if (e.leadId && typeof e.data?.messageId === "string") await handleContactReply(e.leadId, e.data.messageId);
  });

  defineAutomationJob<LeadPayload>("ai_extract", true, async (p, job) => analyzeLead(p.leadId, { runKey: job.idempotencyKey, jobId: job.id }));

  defineAutomationJob<LeadPayload>("contact_ask", false, async (p, job) => {
    const base = { key: job.idempotencyKey, trigger: "LEAD_CREATED", jobId: job.id, entityType: "Lead", entityId: p.leadId, leadId: p.leadId };
    const lead = await prisma.lead.findUnique({ where: { id: p.leadId }, select: { channel: true, createdAt: true, contactRequestedAt: true, patient: { select: { phone: true, whatsappNumber: true } } } });
    if (!lead) return recordRun({ ...base, status: "SKIPPED", reason: "STALE", summary: "Lead not found" });
    if (lead.patient.phone || lead.patient.whatsappNumber) return recordRun({ ...base, status: "SKIPPED", reason: "ALREADY_DONE", summary: "Number not requested – the patient already has one" });
    if (lead.contactRequestedAt) return recordRun({ ...base, status: "SKIPPED", reason: "ALREADY_DONE", summary: "Number already requested" });
    // Only "Hi" so far: a person answers that. Ask once the patient has said what they need.
    if ((await enquirySoFar(p.leadId)).onlyGreeting) {
      if (Date.now() - lead.createdAt.getTime() < 86_400_000) throw new DeferJobError(new Date(Date.now() + 3_600_000), "Only a greeting so far");
      return recordRun({ ...base, status: "SKIPPED", reason: "PERSONAL_GREETING", summary: "Number not requested – personal greeting left for admin to reply" });
    }
    const preferChannel = lead.channel === "WEBSITE" ? "GMAIL" : lead.channel;
    const r = await sendAutomated({ leadId: p.leadId, key: "ask_whatsapp_number", ruleKey: "contact_ask", runKey: job.idempotencyKey, jobId: job.id, trigger: "LEAD_CREATED", preferChannel: ["INSTAGRAM", "FACEBOOK", "GMAIL"].includes(preferChannel) ? preferChannel : undefined });
    if (r.status === "SENT" || r.status === "DRY_RUN") await prisma.lead.update({ where: { id: p.leadId }, data: { contactRequestedAt: new Date() } });
    return r;
  });

  registerApprovalKind("PATIENT_MERGE", {
    title: "Merge patients",
    permissions: ["automation.approve", "patients.write"],
    apply: async (_a, secret, reviewer) => {
      const s = secret as { sourcePatientId: string; targetPatientId: string } | null;
      if (!s) throw ApiError.badRequest("This merge has no details; reject it and merge manually");
      return mergePatients(s.sourcePatientId, s.targetPatientId, reviewer.id);
    },
  });
}

