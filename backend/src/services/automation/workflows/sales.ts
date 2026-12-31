import type { LeadStatus } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { sha256 } from "../../../utils/crypto.js";
import { logActivity } from "../../lead.service.js";
import { notify, notifyPermissionHolders } from "../../notification.service.js";
import { isOfficeOpen, localDateKey, nextOfficeOpening, officeHoursBetween } from "../conditions.js";
import { emitAutomationEvent, leadFacts, onAutomationEvent } from "../events.js";
import { enquirySoFar, isBareGreeting } from "../enquiry.js";
import { defineAutomationJob, notifyOwnerOrManagers } from "../jobs.js";
import { TOPIC_WELCOME } from "../message-topic.js";
import { cancelAutomations, cancelAutomationsForLead, scheduleAutomation, withAdvisoryLock } from "../queue.js";
import { ruleAllows } from "../rules.js";
import { recordRun } from "../run-log.js";
import { DeferJobError } from "../../job-queue.service.js";
import { sendAutomated } from "../send.js";
import { getAutomationSettings } from "../settings.js";
import { createAutomationTask } from "../tasks.js";

/**
 * Lead intake, sales and pipeline automations: first response, off-hours task, tasks on status change, treatment
 * plan follow-ups / viewed alert / expiry reminder, and escalation of leads nobody answered.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CLOSED: LeadStatus[] = ["DROPPED", "INVALID", "OPTED_OUT"];

const TASK_TITLES: Record<string, string> = {
  COLLECT_REPORTS: "Collect the patient's medical reports",
  SEND_QUOTE: "Prepare and share the treatment plan",
  ASSIGN_HOSPITAL: "Assign a hospital and request an opinion",
  CALL_PATIENT: "Call the patient about the treatment plan",
  VISA_LETTER: "Request the visa invitation letter",
  COLLECT_PASSPORT: "Collect passport copies (patient and attendants)",
  TRAVEL_DETAILS: "Collect travel and arrival details",
  AIRPORT_PICKUP: "Arrange the pickup",
  POST_CARE_CHECKIN: "Post-care check-in with the patient",
  OTHER: "Follow up with the patient",
};

/** Did a person (not an automation) write to the patient after `since`? */
async function staffRepliedSince(leadId: string, since: Date) {
  return (await prisma.message.count({ where: { direction: "OUTBOUND", senderUserId: { not: null }, status: { not: "FAILED" }, createdAt: { gt: since }, conversation: { leadId } } })) > 0;
}

async function patientRepliedSince(leadId: string, since: Date) {
  return (await prisma.message.count({ where: { direction: "INBOUND", kind: { not: "CALL_LOG" }, createdAt: { gt: since }, conversation: { leadId } } })) > 0;
}

const AI_WAIT_MS = 5 * 60_000;

/** Has the AI answered this lead by itself, or is it still working on an answer? Avoids a welcome on top of an AI reply. */
async function aiReplyState(lead: { id: string; patientId: string; aiMode: string; aiPausedAt: Date | null }): Promise<"answered" | "working" | "none"> {
  if (await prisma.aiDraft.count({ where: { leadId: lead.id, autoSent: true, status: { in: ["APPROVED", "SENT"] } } })) return "answered";
  if (lead.aiMode !== "AUTO" || lead.aiPausedAt) return "none";
  const working = await prisma.job.count({ where: { type: { in: ["ai.analyze", "ai.draft"] }, status: { in: ["QUEUED", "RUNNING"] }, payload: { path: ["patientId"], equals: lead.patientId } } });
  return working ? "working" : "none";
}

async function morningTask(leadId: string, reason: string) {
  const cfg = await getAutomationSettings();
  if (!cfg.offHours.createMorningTask) return;
  await createAutomationTask({ leadId, title: "Reply to the message received out of hours", category: "CALL_PATIENT", priority: "HIGH", dueAt: nextOfficeOpening(new Date(), cfg.officeHours), notes: reason, notifyAssignee: false });
}

// ───────────────────────── Plan helpers ─────────────────────────

const fmtDate = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "long", year: "numeric" }).format(d);

/** Plans the follow-up sequence and expiry reminder for a shared plan, and drops the jobs of the lead's earlier plans. */
export async function planTreatmentPlanJobs(planId: string) {
  const cfg = await getAutomationSettings();
  const plan = await prisma.treatmentPlan.findUnique({ where: { id: planId }, include: { lead: { select: { id: true, patientId: true } } } });
  if (!plan || plan.status !== "SHARED" || !plan.sharedAt) return { queued: 0 };
  let validUntil = plan.validUntil;
  if (!validUntil) {
    validUntil = new Date(plan.sharedAt.getTime() + cfg.planFollowUp.defaultValidityDays * DAY);
    await prisma.treatmentPlan.update({ where: { id: plan.id }, data: { validUntil } });
  }
  const others = await prisma.treatmentPlan.findMany({ where: { leadId: plan.leadId, id: { not: plan.id } }, select: { id: true } });
  for (const o of others) await cancelAutomations("TreatmentPlan", o.id, "A newer treatment plan was shared");

  let queued = 0;
  const base = { leadId: plan.leadId, patientId: plan.lead.patientId, planId: plan.id, sharedAt: plan.sharedAt.toISOString() };
  if (cfg.planFollowUp.enabled) {
    for (const day of cfg.planFollowUp.days) {
      const runAt = new Date(plan.sharedAt.getTime() + day * DAY);
      if (runAt.getTime() < Date.now() - DAY) continue; // never send a late burst for an old plan
      const r = await scheduleAutomation("tp_followup", { ...base, day }, { key: `auto:tp:${plan.id}:${plan.sharedAt.getTime()}:d${day}`, runAt, entityType: "TreatmentPlan", entityId: plan.id });
      if (r.created) queued++;
    }
  }
  queued += await scheduleExpiry(plan.id, plan.leadId, plan.lead.patientId, validUntil);
  return { queued };
}

async function scheduleExpiry(planId: string, leadId: string, patientId: string, validUntil: Date) {
  const cfg = await getAutomationSettings();
  const runAt = new Date(validUntil.getTime() - cfg.planFollowUp.expiryReminderHours * HOUR);
  if (validUntil.getTime() <= Date.now()) return 0;
  const r = await scheduleAutomation("tp_expiry", { leadId, patientId, planId, validUntil: validUntil.toISOString() }, {
    key: `auto:tp:${planId}:expiry:${validUntil.toISOString().slice(0, 10)}`, runAt: runAt.getTime() < Date.now() ? new Date() : runAt, entityType: "TreatmentPlan", entityId: planId,
  });
  return r.created ? 1 : 0;
}

/** Records one view of the patient's plan link. The first view alerts the lead owner. Returns the plan or null. */
export async function recordPlanView(token: string) {
  const plan = await prisma.treatmentPlan.findUnique({
    where: { publicTokenHash: sha256(token) },
    include: {
      lead: { select: { id: true, code: true, patientId: true, ownerId: true, deletedAt: true, patient: { select: { fullName: true } }, treatment: { select: { name: true } } } },
      hospital: { select: { name: true, city: true } }, doctor: { select: { name: true, specialization: true } },
    },
  });
  if (!plan || plan.lead.deletedAt || plan.status === "DRAFT") return null;
  const now = new Date();
  const first = !plan.firstViewedAt;
  await prisma.treatmentPlan.update({ where: { id: plan.id }, data: { viewCount: { increment: 1 }, lastViewedAt: now, ...(first ? { firstViewedAt: now } : {}) } });
  if (first) emitAutomationEvent("PLAN_VIEWED", { leadId: plan.lead.id, patientId: plan.lead.patientId, entityType: "TreatmentPlan", entityId: plan.id, eventId: `viewed:${plan.id}` });
  return plan;
}

/** Plan as staff see it: the link's token hash is replaced by a flag. */
export function presentPlan<T extends { publicTokenHash?: string | null }>(plan: T) {
  const { publicTokenHash, ...rest } = plan;
  return { ...rest, hasPublicLink: !!publicTokenHash };
}

// ───────────────────────── Jobs ─────────────────────────

type LeadPayload = { leadId: string; patientId: string };

export function registerSalesWorkflows() {
  // New lead from a channel → welcome (unless the AI answers) + WhatsApp number request when needed.
  onAutomationEvent("LEAD_CREATED", "welcome", async (e) => {
    if (!e.leadId) return;
    const cfg = await getAutomationSettings();
    const lead = await prisma.lead.findUnique({ where: { id: e.leadId }, select: { id: true, patientId: true, channel: true, createdById: true, isDemo: true, patient: { select: { phone: true, whatsappNumber: true } } } });
    if (!lead || lead.isDemo || lead.createdById) return; // staff-created leads are contacted by staff
    if (cfg.welcome.enabled && (cfg.welcome.channels as string[]).includes(lead.channel)) {
      await scheduleAutomation("welcome", { leadId: lead.id, patientId: lead.patientId }, { key: `auto:welcome:${lead.id}`, runAt: new Date(Date.now() + cfg.welcome.delaySeconds * 1000), entityType: "Lead", entityId: lead.id });
    }
    if (cfg.ai.contactAskEnabled && ["INSTAGRAM", "FACEBOOK", "GMAIL", "WEBSITE"].includes(lead.channel) && !lead.patient.phone && !lead.patient.whatsappNumber) {
      await scheduleAutomation("contact_ask", { leadId: lead.id, patientId: lead.patientId }, { key: `auto:contact:${lead.id}`, runAt: new Date(Date.now() + (cfg.welcome.delaySeconds + 90) * 1000), entityType: "Lead", entityId: lead.id });
    }
  });

  // The first message was only a greeting, so no welcome went out: send it when the patient says what they need.
  onAutomationEvent("MESSAGE_RECEIVED", "welcome_after_greeting", async (e) => {
    if (!e.leadId) return;
    const key = `auto:welcome:${e.leadId}`;
    const run = await prisma.automationRun.findUnique({ where: { idempotencyKey: key }, select: { reason: true } });
    if (run?.reason !== "PERSONAL_GREETING") return;
    const message = await prisma.message.findUnique({ where: { id: e.eventId ?? "" }, select: { body: true, kind: true, attachments: true } });
    const cfg = await getAutomationSettings();
    const lead = await prisma.lead.findUnique({ where: { id: e.leadId }, select: { patientId: true } });
    if (!message || !lead || !cfg.welcome.enabled || isBareGreeting(message)) return;
    await scheduleAutomation("welcome", { leadId: e.leadId, patientId: lead.patientId, since: new Date().toISOString() }, { key: `${key}:after_greeting`, runAt: new Date(Date.now() + cfg.welcome.delaySeconds * 1000), entityType: "Lead", entityId: e.leadId });
  });

  defineAutomationJob<LeadPayload & { since?: string }>("welcome", false, async (p, job) => {
    const lead = await prisma.lead.findUnique({ where: { id: p.leadId }, select: { id: true, patientId: true, createdAt: true, aiMode: true, aiPausedAt: true } });
    if (!lead) return { skipped: "lead not found" };
    const base = { key: job.idempotencyKey, trigger: "LEAD_CREATED", jobId: job.id, entityType: "Lead", entityId: p.leadId, leadId: p.leadId };
    if (await staffRepliedSince(p.leadId, new Date(lead.createdAt.getTime() - 1000))) {
      return recordRun({ ...base, status: "SKIPPED", reason: "ALREADY_DONE", summary: "Welcome not sent – the team already replied" });
    }
    const cfg = await getAutomationSettings();
    const ai = await aiReplyState(lead);
    // Give the AI a moment to answer; if it cannot, the welcome still goes out.
    if (ai === "working" && Date.now() - (p.since ? Date.parse(p.since) : lead.createdAt.getTime()) < AI_WAIT_MS) throw new DeferJobError(new Date(Date.now() + 20_000), "Waiting for the AI's reply");
    if (!isOfficeOpen(new Date(), cfg.officeHours) && (await ruleAllows("off_hours")).allowed) await morningTask(p.leadId, "New enquiry received outside office hours");
    if (ai === "answered") return recordRun({ ...base, status: "SKIPPED", reason: "ALREADY_DONE", summary: "Welcome not sent – the AI already replied" });
    const { onlyGreeting, topic } = await enquirySoFar(p.leadId);
    if (onlyGreeting) return recordRun({ ...base, status: "SKIPPED", reason: "PERSONAL_GREETING", summary: "Personal greeting – left for admin to reply" });
    // Where only wording approved by Meta may be sent, a general question can use the standard welcome; other topics never do.
    return sendAutomated({ leadId: p.leadId, key: TOPIC_WELCOME[topic], approvedFallbackKey: topic === "general" ? TOPIC_WELCOME.treatment : undefined, ruleKey: "welcome", runKey: job.idempotencyKey, jobId: job.id, trigger: "LEAD_CREATED", urgent: true });
  });

  // A message outside office hours on an existing lead → one task for the next office morning. The patient gets no "offline" message.
  onAutomationEvent("MESSAGE_RECEIVED", "off_hours", async (e) => {
    if (!e.leadId) return;
    const cfg = await getAutomationSettings();
    if (!cfg.offHours.createMorningTask || isOfficeOpen(new Date(), cfg.officeHours)) return;
    const lead = await prisma.lead.findUnique({ where: { id: e.leadId }, select: { createdAt: true, isDemo: true, patientId: true } });
    if (!lead || lead.isDemo || Date.now() - lead.createdAt.getTime() < 10 * 60_000) return; // a brand-new lead gets the welcome job instead
    const day = localDateKey(nextOfficeOpening(new Date(), cfg.officeHours), cfg.officeHours.timezone);
    await scheduleAutomation("off_hours", { leadId: e.leadId, patientId: lead.patientId, receivedAt: new Date().toISOString() }, { key: `auto:offhours:${e.leadId}:${day}`, runAt: new Date(Date.now() + 60_000), entityType: "Lead", entityId: e.leadId });
  });

  defineAutomationJob<LeadPayload & { receivedAt: string }>("off_hours", false, async (p, job) => {
    const cfg = await getAutomationSettings();
    const base = { key: job.idempotencyKey, trigger: "MESSAGE_RECEIVED", jobId: job.id, entityType: "Lead", entityId: p.leadId, leadId: p.leadId };
    if (isOfficeOpen(new Date(), cfg.officeHours)) return recordRun({ ...base, status: "SKIPPED", reason: "ALREADY_DONE", summary: "Off-hours task not needed – the office is open" });
    if (await staffRepliedSince(p.leadId, new Date(p.receivedAt))) return recordRun({ ...base, status: "SKIPPED", reason: "ALREADY_DONE", summary: "Off-hours task not needed – the team replied" });
    if (!(await ruleAllows("off_hours", await leadFacts(p.leadId))).allowed) return recordRun({ ...base, status: "SKIPPED", reason: "RULE_OFF", summary: "Off-hours task not created – the rule is off" });
    await morningTask(p.leadId, "Message received outside office hours");
    return recordRun({ ...base, status: "SUCCESS", summary: "Task created for the next office morning" });
  });

  // Patient replied → stop the plan follow-ups (the job re-checks too).
  onAutomationEvent("MESSAGE_RECEIVED", "stop_followups_on_reply", async (e) => {
    if (e.leadId) await cancelAutomationsForLead(e.leadId, "Patient replied", ["tp_followup", "tp_viewed_prompt"]);
  });

  // Status change → next task; stale jobs cancelled.
  onAutomationEvent("LEAD_STATUS_CHANGED", "status_tasks", async (e) => {
    if (!e.leadId) return;
    const from = e.data?.from as LeadStatus | undefined;
    const to = e.data?.to as LeadStatus;
    if (CLOSED.includes(to)) await cancelAutomationsForLead(e.leadId, `Lead is now ${to.toLowerCase().replace("_", " ")}`);
    else if (from === "TP_SHARED" && to !== "TP_SHARED") await cancelAutomationsForLead(e.leadId, "Lead moved past Treatment Plan Shared", ["tp_followup", "tp_viewed_prompt"]);
    if (to === "DEAD" || to === "DORMANT") await cancelAutomationsForLead(e.leadId, `Lead is now ${to.toLowerCase()}`, ["tp_followup", "tp_viewed_prompt", "tp_expiry"]);

    const cfg = await getAutomationSettings();
    if (!cfg.statusTasks.enabled) return;
    const facts = { status: to, statusFrom: from, statusTo: to };
    if (!(await ruleAllows("status_tasks", facts)).allowed) return;
    for (const category of cfg.statusTasks.map[to] ?? []) {
      const due = new Date(Date.now() + (category === "CALL_PATIENT" && to === "TP_SHARED" ? 48 : 24) * HOUR);
      await createAutomationTask({ leadId: e.leadId, title: TASK_TITLES[category] ?? TASK_TITLES.OTHER, category, dueAt: nextOfficeOpening(due, cfg.officeHours), priority: "MEDIUM", notifyAssignee: false });
    }
  });

  // Plan shared → follow-up sequence + expiry reminder. Plan decided → stop them.
  onAutomationEvent("PLAN_SHARED", "tp_followup", async (e) => {
    await planTreatmentPlanJobs(e.entityId);
  });
  onAutomationEvent("PLAN_DECIDED", "tp_stop", async (e) => {
    await cancelAutomations("TreatmentPlan", e.entityId, `Treatment plan ${String(e.data?.status ?? "decided").toLowerCase()}`);
  });

  defineAutomationJob<LeadPayload & { planId: string; day: number; sharedAt: string }>("tp_followup", false, async (p, job) => {
    const base = { key: job.idempotencyKey, trigger: "PLAN_SHARED", jobId: job.id, entityType: "TreatmentPlan", entityId: p.planId, leadId: p.leadId };
    const plan = await prisma.treatmentPlan.findUnique({ where: { id: p.planId }, include: { lead: { select: { status: true } } } });
    if (!plan || plan.status !== "SHARED" || plan.sharedAt?.toISOString() !== p.sharedAt) return recordRun({ ...base, status: "SKIPPED", reason: "STALE", summary: "Plan follow-up not sent – the plan changed" });
    if (plan.lead.status !== "TP_SHARED") return recordRun({ ...base, status: "SKIPPED", reason: "STALE", summary: `Plan follow-up not sent – lead is ${plan.lead.status.toLowerCase().replace(/_/g, " ")}` });
    if (await patientRepliedSince(p.leadId, new Date(p.sharedAt))) return recordRun({ ...base, status: "SKIPPED", reason: "ALREADY_DONE", summary: "Plan follow-up not sent – the patient replied" });
    const key = p.day <= 1 ? "tp_followup_d1" : p.day <= 3 ? "tp_followup_d3" : "tp_followup_d7";
    return sendAutomated({ leadId: p.leadId, key, ruleKey: "tp_followup", runKey: job.idempotencyKey, jobId: job.id, trigger: "PLAN_SHARED", entityType: "TreatmentPlan", entityId: p.planId });
  });

  defineAutomationJob<LeadPayload & { planId: string; validUntil: string }>("tp_expiry", false, async (p, job) => {
    const base = { key: job.idempotencyKey, trigger: "PLAN_EXPIRING", jobId: job.id, entityType: "TreatmentPlan", entityId: p.planId, leadId: p.leadId };
    const plan = await prisma.treatmentPlan.findUnique({ where: { id: p.planId }, include: { lead: { select: { code: true, patient: { select: { fullName: true } } } } } });
    if (!plan || plan.status !== "SHARED" || plan.validUntil?.toISOString() !== p.validUntil) return recordRun({ ...base, status: "SKIPPED", reason: "STALE", summary: "Expiry reminder not sent – the plan changed" });
    if (plan.validUntil.getTime() < Date.now()) return recordRun({ ...base, status: "SKIPPED", reason: "STALE", summary: "Expiry reminder not sent – the plan already expired" });
    await notifyOwnerOrManagers(p.leadId, { type: "automation.plan_expiry", title: "Treatment plan expires soon", body: `${plan.lead.patient.fullName} (${plan.lead.code}) – valid until ${fmtDate(plan.validUntil)}`, link: `/leads/${p.leadId}` });
    return sendAutomated({ leadId: p.leadId, key: "tp_expiry_reminder", ruleKey: "tp_expiry", runKey: job.idempotencyKey, jobId: job.id, trigger: "PLAN_EXPIRING", entityType: "TreatmentPlan", entityId: p.planId, vars: { planExpiry: fmtDate(plan.validUntil) } });
  });

  onAutomationEvent("PLAN_VIEWED", "tp_viewed", async (e) => {
    if (!e.leadId || !(await ruleAllows("tp_viewed")).allowed) return;
    const lead = await prisma.lead.findUnique({ where: { id: e.leadId }, select: { code: true, patient: { select: { fullName: true } } } });
    if (!lead) return;
    await notifyOwnerOrManagers(e.leadId, { type: "automation.plan_viewed", title: "Treatment plan opened", body: `${lead.patient.fullName} (${lead.code}) opened their treatment plan`, link: `/leads/${e.leadId}` });
    await logActivity(prisma, e.leadId, null, "TREATMENT_PLAN", "The patient opened the treatment plan link", { metadata: { automation: true, planId: e.entityId } });
    await recordRun({ key: `auto:tp:${e.entityId}:viewed`, trigger: "PLAN_VIEWED", status: "SUCCESS", summary: "Owner told the patient opened the plan", entityType: "TreatmentPlan", entityId: e.entityId, leadId: e.leadId });
    const cfg = await getAutomationSettings();
    if (cfg.planFollowUp.viewedPromptEnabled) {
      await scheduleAutomation("tp_viewed_prompt", { leadId: e.leadId, patientId: e.patientId ?? null, planId: e.entityId }, { key: `auto:tp:${e.entityId}:viewed_prompt`, runAt: new Date(Date.now() + 2 * HOUR), entityType: "TreatmentPlan", entityId: e.entityId });
    }
  });

  defineAutomationJob<LeadPayload & { planId: string }>("tp_viewed_prompt", false, async (p, job) => {
    const plan = await prisma.treatmentPlan.findUnique({ where: { id: p.planId }, select: { status: true, firstViewedAt: true } });
    const base = { key: job.idempotencyKey, trigger: "PLAN_VIEWED", jobId: job.id, entityType: "TreatmentPlan", entityId: p.planId, leadId: p.leadId };
    if (!plan || plan.status !== "SHARED") return recordRun({ ...base, status: "SKIPPED", reason: "STALE", summary: "Viewed prompt not sent – the plan changed" });
    if (plan.firstViewedAt && (await patientRepliedSince(p.leadId, plan.firstViewedAt))) return recordRun({ ...base, status: "SKIPPED", reason: "ALREADY_DONE", summary: "Viewed prompt not sent – the patient replied" });
    return sendAutomated({ leadId: p.leadId, key: "tp_viewed_prompt", ruleKey: "tp_viewed", runKey: job.idempotencyKey, jobId: job.id, trigger: "PLAN_VIEWED", entityType: "TreatmentPlan", entityId: p.planId });
  });

  // Untouched new leads.
  defineAutomationJob<LeadPayload & { level: 1 | 2; hours: number }>("escalate", true, async (p, job) => {
    const base = { key: job.idempotencyKey, trigger: "LEAD_UNTOUCHED", jobId: job.id, entityType: "Lead", entityId: p.leadId, leadId: p.leadId };
    const lead = await prisma.lead.findUnique({ where: { id: p.leadId }, select: { id: true, code: true, status: true, ownerId: true, firstResponseAt: true, createdAt: true, deletedAt: true, patient: { select: { fullName: true } }, owner: { select: { name: true } } } });
    if (!lead || lead.deletedAt || lead.status !== "NEW_LEAD" || lead.firstResponseAt || (await staffRepliedSince(lead.id, lead.createdAt))) {
      return recordRun({ ...base, status: "SKIPPED", reason: "ALREADY_DONE", summary: "Escalation not needed – the lead was answered" });
    }
    if (p.level === 1) {
      await notifyPermissionHolders("leads.assign", { type: "automation.escalation", title: "New lead not answered", body: `${lead.patient.fullName} (${lead.code}) has waited ${Math.round(p.hours)} office hours${lead.owner ? ` – owner ${lead.owner.name}` : " – unassigned"}`, link: `/leads/${lead.id}` });
      return recordRun({ ...base, status: "SUCCESS", summary: `Managers alerted: no reply after ${Math.round(p.hours)} office hours` });
    }
    // Level 2: reassign round-robin to the active sales executive with the fewest new leads.
    const candidates = await prisma.user.findMany({ where: { isActive: true, role: { key: "SALES_EXECUTIVE" }, ...(lead.ownerId ? { id: { not: lead.ownerId } } : {}) }, select: { id: true, name: true, _count: { select: { ownedLeads: { where: { status: "NEW_LEAD", deletedAt: null } } } } } });
    const next = candidates.sort((a, b) => a._count.ownedLeads - b._count.ownedLeads)[0];
    if (!next) return recordRun({ ...base, status: "SKIPPED", reason: "NO_CANDIDATE", summary: "No other active sales executive to reassign to" });
    await prisma.$transaction(async (tx) => {
      await tx.lead.update({ where: { id: lead.id }, data: { ownerId: next.id } });
      await tx.followUp.updateMany({ where: { leadId: lead.id, status: "PENDING", assignedToId: lead.ownerId }, data: { assignedToId: next.id } });
      await logActivity(tx, lead.id, null, "ASSIGNED", `Reassigned to ${next.name}: no reply after ${Math.round(p.hours)} office hours`, { metadata: { automation: true, from: lead.ownerId, to: next.id } });
    });
    await notify(next.id, { type: "lead.assigned", title: "Lead reassigned to you", body: `${lead.patient.fullName} (${lead.code}) – nobody answered yet`, link: `/leads/${lead.id}` });
    if (lead.ownerId) await notify(lead.ownerId, { type: "lead.assigned", title: "Lead reassigned", body: `${lead.patient.fullName} (${lead.code}) was reassigned to ${next.name} (no reply)`, link: "/leads" });
    return recordRun({ ...base, status: "SUCCESS", summary: `Reassigned to ${next.name}` });
  });
}

// ───────────────────────── Scanners ─────────────────────────

/** Safety net for expiry reminders (e.g. validUntil edited after sharing). */
export async function scanPlanExpiry() {
  return withAdvisoryLock("plan_expiry", async () => {
    const cfg = await getAutomationSettings();
    const plans = await prisma.treatmentPlan.findMany({
      where: { status: "SHARED", validUntil: { gt: new Date(), lte: new Date(Date.now() + cfg.planFollowUp.expiryReminderHours * HOUR) }, lead: { deletedAt: null } },
      select: { id: true, leadId: true, validUntil: true, lead: { select: { patientId: true } } }, take: 500,
    });
    let queued = 0;
    for (const p of plans) queued += await scheduleExpiry(p.id, p.leadId, p.lead.patientId, p.validUntil!);
    return queued;
  });
}

export async function scanUntouchedLeads(now = new Date()) {
  return withAdvisoryLock("untouched", async () => {
    const cfg = await getAutomationSettings();
    if (!cfg.escalation.enabled || !(await ruleAllows("escalation")).allowed) return 0;
    const n = cfg.escalation.untouchedOfficeHours;
    const leads = await prisma.lead.findMany({
      where: { status: "NEW_LEAD", deletedAt: null, isDemo: false, firstResponseAt: null, createdAt: { gte: new Date(now.getTime() - 14 * DAY), lte: new Date(now.getTime() - n * HOUR * 0.5) } },
      select: { id: true, patientId: true, createdAt: true }, take: 500,
    });
    let queued = 0;
    for (const l of leads) {
      const hours = officeHoursBetween(l.createdAt, now, cfg.officeHours);
      if (hours >= n) {
        const r = await scheduleAutomation("escalate", { leadId: l.id, patientId: l.patientId, level: 1, hours }, { key: `auto:escalate:${l.id}:1`, entityType: "Lead", entityId: l.id });
        if (r.created) queued++;
      }
      if (cfg.escalation.autoReassign && hours >= 2 * n) {
        const r = await scheduleAutomation("escalate", { leadId: l.id, patientId: l.patientId, level: 2, hours }, { key: `auto:escalate:${l.id}:2`, entityType: "Lead", entityId: l.id });
        if (r.created) queued++;
      }
    }
    return queued;
  });
}

/** Lead ids that currently have a plan follow-up sequence (the generic no-reply follow-ups skip them). */
export async function leadsWithActivePlanSequence() {
  const jobs = await prisma.job.findMany({ where: { type: "auto.tp_followup", status: { in: ["QUEUED", "RUNNING"] } }, select: { payload: true } });
  return new Set(jobs.map((j) => (j.payload as { leadId?: string }).leadId).filter(Boolean) as string[]);
}
