import { Prisma, type FollowUpRule, type LeadStatus, type TemplatePurpose } from "@prisma/client";
import { logger } from "../config/logger.js";
import { prisma } from "../config/prisma.js";
import { realtime } from "../realtime/socket.js";
import { nextSendTime, patientTimeZone } from "../utils/timezone.js";
import { automationState } from "./ai-settings.service.js";
import { messagingDecision } from "./consent.service.js";
import { isConnected } from "./integration.service.js";
import { ApiError } from "../utils/errors.js";
import { DeferJobError, PermanentJobError, UncertainOutcomeError, cancelQueuedJobsForPatient, enqueueJob, registerJobHandler } from "./job-queue.service.js";
import { STATUS_LABEL, leadInclude, logActivity } from "./lead.service.js";
import { localised, patientLanguage, wrongForEnglish } from "./template-language.service.js";
import { pickTemplate, sendTemplateToLead } from "./template.service.js";
import { emitAutomationEvent } from "./automation/events.js";

const DAY = 24 * 60 * 60_000;
/** A message rule is only sent within this long after it became due, so a deploy or outage never blasts old leads. */
export const SEND_GRACE_MS = 2 * DAY;
/** Status rules (Dormant, Dead) catch up for longer: they change the CRM only. */
export const STATUS_GRACE_MS = 7 * DAY;

/** Leads still being chased for a first reply. Onboarded patients (Visa/Travel onwards) never go dormant automatically. */
export const CHASED_STATUSES: LeadStatus[] = ["NEW_LEAD", "CONTACTED", "REPORTS_PENDING", "REPORTS_RECEIVED", "TP_PENDING", "TP_SHARED", "DORMANT"];
export const FOLLOW_UP_JOB_TYPES = ["fu.send", "fu.status"];

export const DEFAULT_RULES: { kind: FollowUpRule["kind"]; dayOffset: number; templatePurpose: TemplatePurpose | null }[] = [
  { kind: "NO_REPLY", dayOffset: 1, templatePurpose: "FOLLOW_UP" },
  { kind: "NO_REPLY", dayOffset: 3, templatePurpose: "FOLLOW_UP" },
  { kind: "NO_REPLY", dayOffset: 7, templatePurpose: "FOLLOW_UP" },
  { kind: "NO_REPLY", dayOffset: 14, templatePurpose: "FOLLOW_UP" },
  { kind: "MARK_DORMANT", dayOffset: 15, templatePurpose: null },
  { kind: "MARK_DEAD", dayOffset: 30, templatePurpose: null },
  { kind: "RE_ENGAGE", dayOffset: 30, templatePurpose: "RE_ENGAGEMENT" },
  { kind: "RE_ENGAGE", dayOffset: 60, templatePurpose: "RE_ENGAGEMENT" },
  { kind: "RE_ENGAGE", dayOffset: 90, templatePurpose: "RE_ENGAGEMENT" },
];

export async function ensureDefaultRules(db: Prisma.TransactionClient | typeof prisma = prisma) {
  if ((await db.followUpRule.count()) > 0) return;
  await db.followUpRule.createMany({ data: DEFAULT_RULES, skipDuplicates: true });
}

export const listRules = () => prisma.followUpRule.findMany({ orderBy: [{ kind: "asc" }, { dayOffset: "asc" }] });

/** Replaces the whole rule set (Settings › AI Assistant › Follow-up rules). */
export async function replaceRules(rules: { kind: FollowUpRule["kind"]; dayOffset: number; templatePurpose?: TemplatePurpose | null; active?: boolean }[]) {
  const seen = new Set<string>();
  for (const r of rules) {
    const k = `${r.kind}:${r.dayOffset}`;
    if (seen.has(k)) throw ApiError.badRequest(`Rule ${k.replace(":", " day ")} is listed twice`);
    seen.add(k);
  }
  return prisma.$transaction(async (tx) => {
    await tx.followUpRule.deleteMany({});
    await tx.followUpRule.createMany({
      data: rules.map((r) => ({ kind: r.kind, dayOffset: r.dayOffset, active: r.active ?? true, templatePurpose: r.templatePurpose ?? (r.kind === "NO_REPLY" ? "FOLLOW_UP" : r.kind === "RE_ENGAGE" ? "RE_ENGAGEMENT" : null) })),
    });
    return tx.followUpRule.findMany({ orderBy: [{ kind: "asc" }, { dayOffset: "asc" }] });
  });
}

// ───────────────────────── Timing (pure, unit-tested) ─────────────────────────

type RuleLike = Pick<FollowUpRule, "id" | "kind" | "dayOffset" | "active">;

/**
 * The rules that should fire now for a lead waiting for a reply since `anchor`.
 * Only the latest due message rule is returned (missed earlier ones are skipped, never sent late in a burst),
 * plus any status rule that is due.
 */
export function dueNoReplyRules(rules: RuleLike[], anchor: Date, now: Date, status: LeadStatus) {
  const elapsed = now.getTime() - anchor.getTime();
  const due = (r: RuleLike, grace: number) => r.active && elapsed >= r.dayOffset * DAY && elapsed < r.dayOffset * DAY + grace;
  const message = rules.filter((r) => r.kind === "NO_REPLY" && due(r, SEND_GRACE_MS)).sort((a, b) => b.dayOffset - a.dayOffset)[0];
  const statusRules = rules
    .filter((r) => (r.kind === "MARK_DORMANT" && status !== "DORMANT") || r.kind === "MARK_DEAD")
    .filter((r) => due(r, STATUS_GRACE_MS))
    .sort((a, b) => b.dayOffset - a.dayOffset);
  // Dead wins over Dormant when both are due.
  return { message: message ?? null, status: statusRules[0] ?? null };
}

/** The re-engagement rule due for a lead that became DEAD at `deadSince`, if any. */
export function dueReEngageRule(rules: RuleLike[], deadSince: Date, now: Date) {
  const elapsed = now.getTime() - deadSince.getTime();
  return rules.filter((r) => r.active && r.kind === "RE_ENGAGE" && elapsed >= r.dayOffset * DAY && elapsed < r.dayOffset * DAY + SEND_GRACE_MS)
    .sort((a, b) => b.dayOffset - a.dayOffset)[0] ?? null;
}

/** Leads whose patient chose when to hear from us (still to come, or just sent): no routine follow-up on top of it. */
async function patientChoseTime(now: Date, leadId?: string) {
  const rows = await prisma.followUp.findMany({
    where: { source: "PATIENT", ...(leadId ? { leadId } : {}), OR: [{ status: "PENDING" }, { autoSentAt: { gte: new Date(now.getTime() - SEND_GRACE_MS) } }] },
    select: { leadId: true },
  });
  return new Set(rows.map((r) => r.leadId));
}

// ───────────────────────── Planner ─────────────────────────

/**
 * For each chased lead: the first outbound message after the patient's last inbound one.
 * No row means nobody has written to the patient since they last wrote (we owe them a reply, not a follow-up).
 */
async function waitingAnchors(leadIds?: string[]) {
  const filter = leadIds ? Prisma.sql`AND l.id IN (${Prisma.join(leadIds)})` : Prisma.empty;
  return prisma.$queryRaw<{ leadId: string; anchor: Date }[]>`
    WITH conv AS (
      SELECT c.id, c."leadId" FROM "Conversation" c JOIN "Lead" l ON l.id = c."leadId"
      WHERE l."deletedAt" IS NULL AND l.status::text IN (${Prisma.join(CHASED_STATUSES)}) ${filter}
    ), last_in AS (
      SELECT conv."leadId", max(m."createdAt") AS at FROM "Message" m JOIN conv ON conv.id = m."conversationId"
      WHERE m.direction = 'INBOUND' GROUP BY 1
    )
    SELECT conv."leadId" AS "leadId", min(m."createdAt") AS anchor
    FROM "Message" m JOIN conv ON conv.id = m."conversationId" LEFT JOIN last_in ON last_in."leadId" = conv."leadId"
    WHERE m.direction = 'OUTBOUND' AND m.status::text <> 'FAILED' AND (last_in.at IS NULL OR m."createdAt" > last_in.at)
    GROUP BY 1`;
}

/** Queues the follow-up jobs that are due. Idempotency keys make every rule fire at most once per waiting period. */
export async function planFollowUps(now = new Date()) {
  const state = await automationState();
  if (state.paused) return { queued: 0, paused: true };
  const rules = await prisma.followUpRule.findMany({ where: { active: true } });
  if (!rules.length) return { queued: 0 };
  let queued = 0;

  const anchors = await waitingAnchors();
  // A lead with an active treatment-plan follow-up sequence gets those messages instead (never two follow-ups a day).
  const planSequence = new Set((await prisma.job.findMany({ where: { type: "auto.tp_followup", status: { in: ["QUEUED", "RUNNING"] } }, select: { payload: true } }))
    .map((j) => (j.payload as { leadId?: string } | null)?.leadId).filter(Boolean) as string[]);
  const chosen = await patientChoseTime(now);
  const leads = new Map((await prisma.lead.findMany({
    where: { id: { in: anchors.map((a) => a.leadId) } },
    select: { id: true, status: true, patientId: true, aiMode: true, aiPausedAt: true },
  })).map((l) => [l.id, l]));
  for (const { leadId, anchor } of anchors) {
    const lead = leads.get(leadId);
    if (!lead || lead.aiMode === "OFF" || lead.aiPausedAt) continue;
    const { message, status } = dueNoReplyRules(rules, anchor, now, lead.status);
    const base = { leadId, patientId: lead.patientId, anchor: anchor.toISOString() };
    if (message && !planSequence.has(leadId) && !chosen.has(leadId)) {
      const r = await enqueueJob("fu.send", { ...base, ruleId: message.id, kind: message.kind, dayOffset: message.dayOffset }, { idempotencyKey: `fu:${leadId}:${anchor.getTime()}:NO_REPLY:${message.dayOffset}`, maxAttempts: 3 });
      if (r.created) queued++;
    }
    if (status) {
      const r = await enqueueJob("fu.status", { ...base, ruleId: status.id, kind: status.kind, dayOffset: status.dayOffset }, { idempotencyKey: `fu:${leadId}:${anchor.getTime()}:${status.kind}:${status.dayOffset}` });
      if (r.created) queued++;
    }
  }

  const reEngage = rules.filter((r) => r.kind === "RE_ENGAGE");
  if (reEngage.length) {
    const maxDays = Math.max(...reEngage.map((r) => r.dayOffset));
    const dead = await prisma.lead.findMany({
      where: { status: "DEAD", deletedAt: null, aiMode: { not: "OFF" }, aiPausedAt: null, statusChangedAt: { gte: new Date(now.getTime() - maxDays * DAY - SEND_GRACE_MS) } },
      select: { id: true, patientId: true, statusChangedAt: true },
    });
    for (const lead of dead) {
      const rule = dueReEngageRule(reEngage, lead.statusChangedAt, now);
      if (!rule) continue;
      const r = await enqueueJob(
        "fu.send",
        { leadId: lead.id, patientId: lead.patientId, deadSince: lead.statusChangedAt.toISOString(), ruleId: rule.id, kind: rule.kind, dayOffset: rule.dayOffset },
        { idempotencyKey: `fu:${lead.id}:dead:${lead.statusChangedAt.getTime()}:RE_ENGAGE:${rule.dayOffset}`, maxAttempts: 3 },
      );
      if (r.created) queued++;
    }
  }
  return { queued };
}

// ───────────────────────── Jobs ─────────────────────────

type FuPayload = { leadId: string; patientId: string; anchor?: string; deadSince?: string; ruleId: string; kind: FollowUpRule["kind"]; dayOffset: number };

const sendLead = (leadId: string) => prisma.lead.findUnique({ where: { id: leadId }, include: { patient: true, treatment: { select: { name: true } }, conversations: { orderBy: { lastMessageAt: "desc" }, take: 5, select: { channel: true } } } });

/** True if the patient wrote after `since` (any reply ends the waiting period). */
async function repliedSince(leadId: string, since: Date) {
  const n = await prisma.message.count({ where: { direction: "INBOUND", createdAt: { gt: since }, conversation: { leadId } } });
  return n > 0;
}

/** Whether a queued job is still valid; the planner's reason can change between queueing and running. */
async function stillDue(p: FuPayload, lead: NonNullable<Awaited<ReturnType<typeof sendLead>>>) {
  if (lead.deletedAt) return "lead was deleted";
  if (lead.aiMode === "OFF" || lead.aiPausedAt) return "automation is off for this lead";
  if (p.kind === "RE_ENGAGE") {
    if (lead.status !== "DEAD" || !p.deadSince || lead.statusChangedAt.getTime() !== new Date(p.deadSince).getTime()) return "lead is no longer dead";
    return null;
  }
  if (!CHASED_STATUSES.includes(lead.status)) return `lead is now ${STATUS_LABEL[lead.status]}`;
  if (p.anchor && (await repliedSince(lead.id, new Date(p.anchor)))) return "patient replied";
  if (p.kind === "NO_REPLY" && (await patientChoseTime(new Date(), lead.id)).size) return "the patient chose when to be messaged";
  return null;
}

/** Channel for a follow-up: the patient's recent WhatsApp or email thread, else whatever contact detail exists. */
async function followUpChannel(lead: NonNullable<Awaited<ReturnType<typeof sendLead>>>, dryRun: boolean) {
  const recent = lead.conversations.map((c) => c.channel).find((c) => c === "WHATSAPP" || c === "GMAIL");
  const candidates = [recent, lead.patient.whatsappNumber || lead.patient.phone ? "WHATSAPP" : null, lead.patient.email ? "GMAIL" : null].filter(Boolean) as ("WHATSAPP" | "GMAIL")[];
  for (const c of [...new Set(candidates)]) if (await isConnected(c)) return c;
  // Dry-run sends nothing, so it can show what would go out before the channel is connected.
  return dryRun ? candidates[0] ?? null : null;
}

export async function runFollowUpSend(p: FuPayload) {
  const lead = await sendLead(p.leadId);
  if (!lead) return { skipped: "lead not found" };
  const stale = await stillDue(p, lead);
  if (stale) return { skipped: stale };
  const decision = messagingDecision(lead.patient.messagingConsent, "OUTREACH");
  if (!decision.allowed) return { skipped: decision.reason };
  const state = await automationState();
  if (state.paused) throw new DeferJobError(new Date(Date.now() + 15 * 60_000), "AI is paused");
  const tz = patientTimeZone(lead.patient);
  const at = nextSendTime(new Date(), tz, state.window.start, state.window.end);
  if (at.getTime() > Date.now()) throw new DeferJobError(at, `Outside ${state.window.start}:00–${state.window.end}:00 in ${tz}`);

  const channel = await followUpChannel(lead, state.dryRun);
  if (!channel) throw new PermanentJobError(state.dryRun ? "The patient has no phone number or email address" : "No connected WhatsApp or email channel can reach this patient");
  const purpose = p.kind === "RE_ENGAGE" ? "RE_ENGAGEMENT" : "FOLLOW_UP";
  const rule = await prisma.followUpRule.findUnique({ where: { id: p.ruleId } });
  const lang = await patientLanguage(lead.id, lead.patient.preferredLanguage, channel);
  let picked = await pickTemplate(rule?.templatePurpose ?? purpose, channel, lang);
  // On WhatsApp only the wording Meta approved may be sent here.
  if (picked && channel !== "WHATSAPP") picked = await localised(picked, lang);
  if (picked && wrongForEnglish(picked, lang)) throw new PermanentJobError(`The template "${picked.template.name}" is not in English and could not be translated for this patient`);
  if (!picked) throw new PermanentJobError(`No active ${purpose.replace("_", "-").toLowerCase()} template for ${channel === "GMAIL" ? "email" : "WhatsApp (it must be approved by Meta)"}`);

  const label = p.kind === "RE_ENGAGE" ? `re-engagement (day ${p.dayOffset} after Dead)` : `follow-up (day ${p.dayOffset} without reply)`;
  const meta = { followUpRule: true, ruleKind: p.kind, dayOffset: p.dayOffset, templateId: picked.template.id };
  if (state.dryRun) {
    await logActivity(prisma, lead.id, null, "MESSAGE", `Automatic ${label} recorded in dry-run (not sent): ${picked.template.name}`, { metadata: { ...meta, dryRun: true } });
    return { dryRun: true, template: picked.template.name };
  }
  const msg = await sendTemplateToLead(lead, picked, null, { automationSource: "fu" });
  if (msg.status === "FAILED") {
    if (msg.uncertain) throw new UncertainOutcomeError(`Delivery uncertain: ${msg.errorMessage ?? "network error"}`);
    throw new PermanentJobError(msg.errorMessage ?? "The provider rejected the message");
  }
  await logActivity(prisma, lead.id, null, "MESSAGE", `Automatic ${label} sent via ${channel === "GMAIL" ? "email" : "WhatsApp"}`, { metadata: { ...meta, messageId: msg.id } });
  return { sent: true, messageId: msg.id };
}

/** A status change made by the system (no user), with the same activity and realtime event a person's change gets. */
export async function systemChangeStatus(leadId: string, to: LeadStatus, reason: string, metadata: Record<string, unknown> = {}) {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, select: { status: true } });
  if (!lead || lead.status === to) return null;
  const updated = await prisma.$transaction(async (tx) => {
    await tx.lead.update({ where: { id: leadId }, data: { status: to, statusChangedAt: new Date() } });
    await logActivity(tx, leadId, null, "STATUS_CHANGED", `Status changed from ${STATUS_LABEL[lead.status]} to ${STATUS_LABEL[to]} – ${reason}`, {
      fromStatus: lead.status, toStatus: to, metadata: { automatic: true, ...metadata } as Prisma.InputJsonValue,
    });
    return tx.lead.findUniqueOrThrow({ where: { id: leadId }, include: leadInclude });
  });
  realtime.leadEvent("lead:status", updated, { from: lead.status, to });
  emitAutomationEvent("LEAD_STATUS_CHANGED", { leadId, patientId: updated.patientId, entityType: "Lead", entityId: leadId, eventId: `status:${to}:${updated.statusChangedAt.getTime()}`, data: { from: lead.status, to, automatic: true } });
  return updated;
}

export async function runFollowUpStatus(p: FuPayload) {
  const lead = await sendLead(p.leadId);
  if (!lead) return { skipped: "lead not found" };
  const stale = await stillDue(p, lead);
  if (stale) return { skipped: stale };
  const to: LeadStatus = p.kind === "MARK_DEAD" ? "DEAD" : "DORMANT";
  await systemChangeStatus(lead.id, to, `no reply for ${p.dayOffset} days`, { followUpRule: true, ruleKind: p.kind });
  return { status: to };
}

export function registerFollowUpJobs() {
  registerJobHandler("fu.send", { crashSafe: false, run: async (p) => runFollowUpSend(p as unknown as FuPayload) });
  registerJobHandler("fu.status", { crashSafe: true, run: async (p) => runFollowUpStatus(p as unknown as FuPayload) });
}

/**
 * A patient replied: pending automatic follow-ups stop, AI/rule follow-up messages are cancelled,
 * and a Dormant or Dead lead reopens as Contacted (counted as revived on the AI dashboard).
 */
export async function onPatientReply(lead: { id: string; patientId: string; status: LeadStatus }) {
  await cancelQueuedJobsForPatient(lead.patientId, "Patient replied", prisma, FOLLOW_UP_JOB_TYPES);
  await prisma.followUp.updateMany({ where: { leadId: lead.id, status: "PENDING", autoSend: true, source: { in: ["AI", "RULE"] } }, data: { status: "CANCELLED", outcome: "Patient replied" } });
  if (lead.status === "DORMANT" || lead.status === "DEAD") {
    await systemChangeStatus(lead.id, "CONTACTED", "the patient replied", { revived: true, revivedFrom: lead.status }).catch((err) =>
      logger.error({ error: (err as Error).message, leadId: lead.id }, "Could not reopen lead"));
  }
}
