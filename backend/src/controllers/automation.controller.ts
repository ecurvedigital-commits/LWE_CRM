import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { checkAiConnection } from "../services/ai-client.service.js";
import { automationState } from "../services/ai-settings.service.js";
import { audit } from "../services/audit.service.js";
import { approve, presentApproval, reject } from "../services/automation/approvals.js";
import { CONDITION_FIELDS, describeConditions, evaluateCondition, evaluateConditions, type Conditions } from "../services/automation/conditions.js";
import { leadFacts } from "../services/automation/events.js";
import { describeReason } from "../services/automation/guardrails.js";
import { scannerLastRun } from "../services/automation/index.js";
import { AUTO_PREFIX } from "../services/automation/queue.js";
import { CUSTOM_TRIGGERS, createRule, deleteRule, describeActions, ruleInputSchema, rulePatchSchema, updateRule } from "../services/automation/rules.js";
import { getAutomationSettings, updateAutomationSettings } from "../services/automation/settings.js";
import { TOUCHPOINTS } from "../services/automation/touchpoints.js";
import { PLAN_TIERS } from "../services/automation/plan-pricing.js";
import { analyzeLead, draftTreatmentPlans, suggestReplies } from "../services/automation/workflows/ai.js";
import { presentPlan } from "../services/automation/workflows/sales.js";
import { conversationScope } from "./conversation.controller.js";
import { resolveJob } from "../services/job-queue.service.js";
import { getLeadForUser, leadInclude, logActivity } from "../services/lead.service.js";
import { realtime } from "../realtime/socket.js";
import { sha256 } from "../utils/crypto.js";
import { ApiError } from "../utils/errors.js";
import { ok, paginationMeta } from "../utils/response.js";

const page = { page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) };
const startOfToday = () => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
};

// ───────────────────────── Overview & settings ─────────────────────────

export async function overview(_req: Request, res: Response) {
  const since = startOfToday();
  const [byStatus, queued, deferred, needsReview, approvals, state, cfg, ai, topSkip, cost] = await Promise.all([
    prisma.automationRun.groupBy({ by: ["status"], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.job.count({ where: { type: { startsWith: AUTO_PREFIX }, status: "QUEUED" } }),
    prisma.job.count({ where: { type: { startsWith: AUTO_PREFIX }, status: "QUEUED", lastError: { not: null } } }),
    prisma.job.count({ where: { type: { startsWith: AUTO_PREFIX }, status: { in: ["NEEDS_REVIEW", "FAILED"] }, updatedAt: { gte: new Date(Date.now() - 7 * 86_400_000) } } }),
    prisma.automationApproval.count({ where: { status: "PENDING" } }),
    automationState(),
    getAutomationSettings(),
    checkAiConnection().catch(() => ({ configured: false, connected: false })),
    prisma.automationRun.groupBy({ by: ["reason"], where: { createdAt: { gte: since }, status: "SKIPPED" }, _count: { _all: true }, orderBy: { _count: { reason: "desc" } }, take: 1 }),
    prisma.automationRun.aggregate({ where: { createdAt: { gte: since } }, _sum: { costUsd: true } }),
  ]);
  const count = (s: string) => byStatus.find((b) => b.status === s)?._count._all ?? 0;
  ok(res, {
    today: { success: count("SUCCESS"), dryRun: count("DRY_RUN"), skipped: count("SKIPPED"), failed: count("FAILED"), pendingApproval: count("PENDING_APPROVAL"), aiCostUsd: Number(cost._sum.costUsd ?? 0) },
    topSkipReason: topSkip[0]?.reason ? { reason: topSkip[0].reason, label: describeReason(topSkip[0].reason), count: topSkip[0]._count._all } : null,
    queue: { queued, deferred, needsReview },
    approvals: { pending: approvals },
    state: { enabled: cfg.enabled, paused: state.paused, dryRun: state.dryRun, sendWindow: state.window },
    ai: { configured: !!ai.configured, connected: !!ai.connected },
    scanners: scannerLastRun,
  });
}

export async function getSettings(_req: Request, res: Response) {
  ok(res, await getAutomationSettings());
}

export const settingsPatchSchema = z.record(z.string(), z.unknown());

export async function patchSettings(req: Request, res: Response) {
  const before = await getAutomationSettings();
  const after = await updateAutomationSettings(res.locals.body, req.user!.id);
  await audit(req, "automation.settings.update", "AutomationSettings", "default", { changed: Object.keys(res.locals.body), enabledBefore: before.enabled, enabledAfter: after.enabled });
  ok(res, after);
}

/** Static information the Automations screens need (messages, condition fields, triggers). */
export async function meta(_req: Request, res: Response) {
  const templates = await prisma.messageTemplate.findMany({ where: { automationKey: { not: null } }, select: { id: true, automationKey: true, channel: true, language: true, metaStatus: true, active: true } });
  ok(res, {
    touchpoints: TOUCHPOINTS.map((t) => ({ key: t.key, label: t.label, consent: t.consent, marketing: !!t.marketing, templates: templates.filter((x) => x.automationKey === t.key) })),
    conditionFields: CONDITION_FIELDS,
    customTriggers: CUSTOM_TRIGGERS,
  });
}

// ───────────────────────── Rules ─────────────────────────

const presentRule = (r: Awaited<ReturnType<typeof prisma.automationRule.findFirstOrThrow>> & { _count?: { runs: number } }) => ({
  ...r, conditionsText: describeConditions(r.conditions as Conditions), actionsText: r.isSystem ? r.description : describeActions(r.actions),
});

export async function listRules(_req: Request, res: Response) {
  const since = new Date(Date.now() - 7 * 86_400_000);
  const [rules, runs] = await Promise.all([
    prisma.automationRule.findMany({ orderBy: [{ isSystem: "desc" }, { priority: "asc" }, { createdAt: "asc" }] }),
    prisma.automationRun.groupBy({ by: ["ruleId", "status"], where: { createdAt: { gte: since }, ruleId: { not: null } }, _count: { _all: true } }),
  ]);
  ok(res, rules.map((r) => ({ ...presentRule(r), last7Days: Object.fromEntries(runs.filter((x) => x.ruleId === r.id).map((x) => [x.status, x._count._all])) })));
}

export async function createRuleHandler(req: Request, res: Response) {
  const rule = await createRule(res.locals.body as z.infer<typeof ruleInputSchema>, req.user!.id);
  await audit(req, "automation.rule.create", "AutomationRule", rule.id, { name: rule.name, trigger: rule.trigger });
  res.status(201).json({ success: true, data: presentRule(rule) });
}

export async function updateRuleHandler(req: Request, res: Response) {
  const rule = await updateRule(String(req.params.id), res.locals.body as z.infer<typeof rulePatchSchema>);
  await audit(req, "automation.rule.update", "AutomationRule", rule.id, res.locals.body);
  ok(res, presentRule(rule));
}

export async function deleteRuleHandler(req: Request, res: Response) {
  await deleteRule(String(req.params.id));
  await audit(req, "automation.rule.delete", "AutomationRule", String(req.params.id));
  ok(res, { deleted: true });
}

export const testRuleSchema = z.object({ leadId: z.string().min(1) }).strict();

/** Evaluates a rule's conditions against a lead without doing anything. */
export async function testRule(req: Request, res: Response) {
  const rule = await prisma.automationRule.findUnique({ where: { id: String(req.params.id) } });
  if (!rule) throw ApiError.notFound("Rule");
  const lead = await getLeadForUser(req.user!, (res.locals.body as { leadId: string }).leadId);
  const facts = await leadFacts(lead.id);
  const cond = rule.conditions as Conditions;
  const trace = [...(cond.all ?? []).map((c) => ({ group: "all", ...c, actual: facts[c.field] ?? null, passed: evaluateCondition(c, facts) })), ...(cond.any ?? []).map((c) => ({ group: "any", ...c, actual: facts[c.field] ?? null, passed: evaluateCondition(c, facts) }))];
  ok(res, { matches: rule.isActive && evaluateConditions(cond, facts), isActive: rule.isActive, trace, facts, actions: rule.isSystem ? rule.description : describeActions(rule.actions), note: "Nothing was sent or changed." });
}

// ───────────────────────── Runs ─────────────────────────

export const listRunsSchema = z.object({
  ...page,
  status: z.enum(["SUCCESS", "SKIPPED", "FAILED", "DRY_RUN", "PARTIAL", "PENDING_APPROVAL"]).optional(),
  trigger: z.string().max(60).optional(), reason: z.string().max(80).optional(),
  entityType: z.string().max(40).optional(), entityId: z.string().max(60).optional(), leadId: z.string().max(60).optional(),
  ruleId: z.string().max(60).optional(), search: z.string().max(100).optional(),
  from: z.coerce.date().optional(), to: z.coerce.date().optional(),
});

export async function listRuns(_req: Request, res: Response) {
  const q = res.locals.query as z.infer<typeof listRunsSchema>;
  const where: Prisma.AutomationRunWhereInput = {
    ...(q.status ? { status: q.status } : {}), ...(q.trigger ? { trigger: q.trigger } : {}), ...(q.reason ? { reason: q.reason } : {}),
    ...(q.entityType ? { entityType: q.entityType } : {}), ...(q.entityId ? { entityId: q.entityId } : {}), ...(q.leadId ? { leadId: q.leadId } : {}),
    ...(q.ruleId ? { ruleId: q.ruleId } : {}), ...(q.search ? { summary: { contains: q.search, mode: "insensitive" } } : {}),
    ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.automationRun.findMany({ where, orderBy: { createdAt: "desc" }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { rule: { select: { name: true, key: true } } } }),
    prisma.automationRun.count({ where }),
  ]);
  const leads = await prisma.lead.findMany({ where: { id: { in: rows.map((r) => r.leadId).filter(Boolean) as string[] } }, select: { id: true, code: true, patient: { select: { fullName: true } } } });
  const leadById = new Map(leads.map((l) => [l.id, l]));
  ok(res, rows.map((r) => ({ ...r, reasonLabel: r.reason ? describeReason(r.reason) : null, lead: r.leadId ? leadById.get(r.leadId) ?? null : null })), paginationMeta(q.page, q.pageSize, total));
}

/** Runs the work again: a failed / needs-review job goes back to the queue; a skipped one is queued again once. */
export async function retryRun(req: Request, res: Response) {
  const run = await prisma.automationRun.findUnique({ where: { id: String(req.params.id) } });
  if (!run) throw ApiError.notFound("Run");
  const job = run.jobId ? await prisma.job.findUnique({ where: { id: run.jobId } }) : null;
  if (!job) throw ApiError.badRequest("This run has no job to retry");
  if (["NEEDS_REVIEW", "FAILED"].includes(job.status)) {
    const r = await resolveJob(job.id, "retry");
    await audit(req, "automation.run.retry", "Job", job.id, { type: job.type });
    return ok(res, r?.job);
  }
  if (job.status === "QUEUED" || job.status === "RUNNING") throw ApiError.conflict("This job is already queued or running");
  const n = await prisma.job.count({ where: { idempotencyKey: { startsWith: `${job.idempotencyKey}:retry:` } } });
  if (n >= 3) throw ApiError.conflict("This work was already retried 3 times");
  const copy = await prisma.job.create({
    data: { type: job.type, payload: job.payload as Prisma.InputJsonValue, idempotencyKey: `${job.idempotencyKey}:retry:${n + 1}`, entityType: job.entityType, entityId: job.entityId, ruleId: job.ruleId, maxAttempts: job.maxAttempts },
  });
  await audit(req, "automation.run.retry", "Job", copy.id, { type: job.type, of: job.id });
  realtime.automationEvent("automation:queue", { retried: copy.id });
  ok(res, copy);
}

// ───────────────────────── Queue ─────────────────────────

export const listQueueSchema = z.object({
  ...page,
  status: z.enum(["QUEUED", "RUNNING", "SUCCEEDED", "FAILED", "NEEDS_REVIEW", "CANCELLED"]).default("QUEUED"),
  type: z.string().max(60).optional(), entityType: z.string().max(40).optional(), entityId: z.string().max(60).optional(), leadId: z.string().max(60).optional(),
});

export async function listQueue(_req: Request, res: Response) {
  const q = res.locals.query as z.infer<typeof listQueueSchema>;
  const where: Prisma.JobWhereInput = {
    type: q.type ? `${AUTO_PREFIX}${q.type.replace(/^auto\./, "")}` : { startsWith: AUTO_PREFIX }, status: q.status,
    ...(q.entityType ? { entityType: q.entityType } : {}), ...(q.entityId ? { entityId: q.entityId } : {}),
    ...(q.leadId ? { payload: { path: ["leadId"], equals: q.leadId } } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.job.findMany({ where, orderBy: q.status === "QUEUED" ? { runAt: "asc" } : { updatedAt: "desc" }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.job.count({ where }),
  ]);
  const leadIds = rows.map((j) => (j.payload as { leadId?: string }).leadId).filter(Boolean) as string[];
  const leads = await prisma.lead.findMany({ where: { id: { in: leadIds } }, select: { id: true, code: true, patient: { select: { fullName: true, timezone: true, country: true } } } });
  const byId = new Map(leads.map((l) => [l.id, l]));
  ok(res, rows.map((j) => ({
    id: j.id, type: j.type.slice(AUTO_PREFIX.length), status: j.status, runAt: j.runAt, attempts: j.attempts, maxAttempts: j.maxAttempts,
    lastError: j.lastError, cancelReason: j.cancelReason, entityType: j.entityType, entityId: j.entityId, createdAt: j.createdAt, completedAt: j.completedAt,
    lead: byId.get((j.payload as { leadId?: string }).leadId ?? "") ?? null,
  })), paginationMeta(q.page, q.pageSize, total));
}

async function queuedAutoJob(id: string) {
  const job = await prisma.job.findUnique({ where: { id } });
  if (!job || !job.type.startsWith(AUTO_PREFIX)) throw ApiError.notFound("Queued automation");
  if (job.status !== "QUEUED") throw ApiError.conflict(`Only queued automations can be changed (this one is ${job.status.toLowerCase()})`);
  return job;
}

export async function cancelQueued(req: Request, res: Response) {
  const job = await queuedAutoJob(String(req.params.id));
  const reason = `Cancelled by ${req.user!.name}`;
  const { count } = await prisma.job.updateMany({ where: { id: job.id, status: "QUEUED" }, data: { status: "CANCELLED", cancelReason: reason, lastError: reason, completedAt: new Date() } });
  if (!count) throw ApiError.conflict("It started running in the meantime");
  await audit(req, "automation.queue.cancel", "Job", job.id, { type: job.type });
  realtime.automationEvent("automation:queue", { cancelled: job.id });
  ok(res, { cancelled: true });
}

export async function runNow(req: Request, res: Response) {
  const job = await queuedAutoJob(String(req.params.id));
  await prisma.job.updateMany({ where: { id: job.id, status: "QUEUED" }, data: { runAt: new Date() } });
  await audit(req, "automation.queue.run_now", "Job", job.id, { type: job.type });
  ok(res, { queued: true, note: "It runs within a few seconds. Guardrails (consent, send window, limits) still apply." });
}

// ───────────────────────── Approvals ─────────────────────────

export const listApprovalsSchema = z.object({ ...page, status: z.enum(["PENDING", "APPROVED", "REJECTED", "EXPIRED"]).default("PENDING"), kind: z.string().max(40).optional(), leadId: z.string().max(60).optional() });

export async function listApprovals(_req: Request, res: Response) {
  const q = res.locals.query as z.infer<typeof listApprovalsSchema>;
  const where: Prisma.AutomationApprovalWhereInput = { status: q.status, ...(q.kind ? { kind: q.kind } : {}), ...(q.leadId ? { leadId: q.leadId } : {}) };
  const [rows, total] = await Promise.all([
    prisma.automationApproval.findMany({ where, orderBy: { createdAt: q.status === "PENDING" ? "asc" : "desc" }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.automationApproval.count({ where }),
  ]);
  const leads = await prisma.lead.findMany({ where: { id: { in: rows.map((r) => r.leadId).filter(Boolean) as string[] } }, select: { id: true, code: true, patient: { select: { fullName: true } } } });
  const byId = new Map(leads.map((l) => [l.id, l]));
  ok(res, rows.map((a) => ({ ...presentApproval(a), lead: a.leadId ? byId.get(a.leadId) ?? null : null })), paginationMeta(q.page, q.pageSize, total));
}

export const decideSchema = z.object({ note: z.string().max(500).optional(), edits: z.record(z.string(), z.unknown()).optional() }).strict();

export async function approveHandler(req: Request, res: Response) {
  const b = res.locals.body as z.infer<typeof decideSchema>;
  const r = await approve(String(req.params.id), req.user!, b.edits ?? {}, b.note);
  await audit(req, "automation.approval.approve", "AutomationApproval", r.id, { kind: r.kind });
  ok(res, r);
}

export async function rejectHandler(req: Request, res: Response) {
  const b = res.locals.body as z.infer<typeof decideSchema>;
  const r = await reject(String(req.params.id), req.user!, b.note);
  await audit(req, "automation.approval.reject", "AutomationApproval", r.id, { kind: r.kind });
  ok(res, r);
}

// ───────────────────────── Lead-level ─────────────────────────

export async function leadAutomations(req: Request, res: Response) {
  const lead = await getLeadForUser(req.user!, String(req.params.id));
  const [queued, runs, approvals] = await Promise.all([
    prisma.job.findMany({ where: { type: { startsWith: AUTO_PREFIX }, status: "QUEUED", payload: { path: ["leadId"], equals: lead.id } }, orderBy: { runAt: "asc" }, take: 30 }),
    prisma.automationRun.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: "desc" }, take: 20 }),
    prisma.automationApproval.findMany({ where: { leadId: lead.id, status: "PENDING" }, orderBy: { createdAt: "desc" } }),
  ]);
  ok(res, {
    sensitiveCase: lead.sensitiveCase,
    queued: queued.map((j) => ({ id: j.id, type: j.type.slice(AUTO_PREFIX.length), runAt: j.runAt, lastError: j.lastError })),
    runs: runs.map((r) => ({ ...r, reasonLabel: r.reason ? describeReason(r.reason) : null })),
    approvals: approvals.map(presentApproval),
  });
}

export const sensitiveSchema = z.object({ sensitiveCase: z.boolean(), reason: z.string().max(300).optional() }).strict();

export async function setSensitiveCase(req: Request, res: Response) {
  const lead = await getLeadForUser(req.user!, String(req.params.id));
  const { sensitiveCase, reason } = res.locals.body as z.infer<typeof sensitiveSchema>;
  await prisma.lead.update({ where: { id: lead.id }, data: { sensitiveCase } });
  await logActivity(prisma, lead.id, req.user!.id, "NOTE", sensitiveCase ? `Marked as a sensitive case: feedback, greetings and marketing messages stop${reason ? ` (${reason})` : ""}` : "Sensitive case flag removed");
  await audit(req, "lead.sensitive_case", "Lead", lead.id, { sensitiveCase });
  const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, include: leadInclude });
  realtime.leadEvent("lead:updated", updated);
  ok(res, updated);
}

/** Creates (or replaces) the patient's read-only link to a treatment plan. The token is returned once and only its hash is stored. */
export async function planPublicLink(req: Request, res: Response) {
  const plan = await prisma.treatmentPlan.findUnique({ where: { id: String(req.params.id) } });
  if (!plan) throw ApiError.notFound("Treatment plan");
  await getLeadForUser(req.user!, plan.leadId);
  const cfg = await getAutomationSettings();
  if (!cfg.planFollowUp.publicLinkEnabled) throw ApiError.badRequest("Patient plan links are switched off in Automations › Settings");
  if (plan.status === "DRAFT") throw ApiError.badRequest("Share the plan (status Shared) before creating the patient link");
  const token = crypto.randomBytes(24).toString("base64url");
  await prisma.treatmentPlan.update({ where: { id: plan.id }, data: { publicTokenHash: sha256(token) } });
  await logActivity(prisma, plan.leadId, req.user!.id, "TREATMENT_PLAN", "Patient link to the treatment plan created");
  await audit(req, "treatment_plan.public_link", "TreatmentPlan", plan.id);
  ok(res, { token, path: `/p/plan/${token}` });
}

// ───────────────────────── AI (Phase 2) ─────────────────────────

/** Re-reads the lead's conversation now: fills empty details and scores it (ignores the automatic switches). */
export async function aiAnalyzeLead(req: Request, res: Response) {
  const lead = await getLeadForUser(req.user!, String(req.params.id));
  let r;
  try {
    r = await analyzeLead(lead.id, { force: true });
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(502, `AI analysis failed: ${(e as Error).message}`, "AI_ERROR"); // nothing was changed
  }
  await audit(req, "lead.ai_analyze", "Lead", lead.id);
  const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, select: { leadScore: true, leadTier: true, leadScoreReason: true, leadScoredAt: true, aiExtracted: true, aiExtractedAt: true, priority: true } });
  ok(res, { ...updated, result: r });
}

export const suggestionsSchema = z.object({ language: z.enum(["patient", "en"]).default("patient") }).strict();

export async function aiSuggestions(req: Request, res: Response) {
  const conv = await prisma.conversation.findFirst({ where: { id: String(req.params.id), ...conversationScope(req.user!) }, select: { id: true } });
  if (!conv) throw ApiError.notFound("Conversation");
  const { language } = res.locals.body as z.infer<typeof suggestionsSchema>;
  ok(res, await suggestReplies(conv.id, language));
}

export const planDraftSchema = z.object({
  tiers: z.array(z.enum(PLAN_TIERS)).min(1).max(3).optional(),
  hospitalIds: z.array(z.string().min(1)).max(10).optional(),
}).strict();

export async function aiPlanDraft(req: Request, res: Response) {
  const lead = await getLeadForUser(req.user!, String(req.params.id));
  const r = await draftTreatmentPlans(lead.id, req.user!, res.locals.body as z.infer<typeof planDraftSchema>);
  await audit(req, "treatment_plan.ai_draft", "Lead", lead.id, { count: r.plans.length });
  res.status(201).json({ success: true, data: { plans: r.plans.map(presentPlan), note: r.note } });
}

// ───── Phase 4: digest, documents read by AI, feedback ─────

export const digestSchema = z.object({ kind: z.enum(["morning", "evening"]).default("morning") }).strict();

export async function digestSendNow(req: Request, res: Response) {
  const { sendDigestNow } = await import("../services/automation/workflows/retention.js");
  const out = await sendDigestNow(req.user!, res.locals.body.kind);
  await audit(req, "automation.digest_send", "System", `digest:${res.locals.body.kind}`, { recipients: out.recipients });
  ok(res, out);
}

export const monthlyReportSchema = z.object({ preview: z.boolean().default(false), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use YYYY-MM").optional() }).strict();

export async function monthlyReportSendNow(req: Request, res: Response) {
  const { monthlyReportNow } = await import("../services/automation/workflows/monthly-report.js");
  const out = await monthlyReportNow(res.locals.body);
  if (!out.preview) await audit(req, "automation.monthly_report_send", "System", `monthly_report:${out.month}`, { recipients: out.results.length, failed: out.results.filter((r) => !r.ok).length });
  ok(res, out);
}

export async function leadAlertTest(req: Request, res: Response) {
  const { sendTestLeadAlert } = await import("../services/automation/workflows/lead-alert.js");
  const results = await sendTestLeadAlert();
  await audit(req, "automation.lead_alert_test", "System", "lead_alert", { recipients: results.length, failed: results.filter((r) => !r.ok).length });
  ok(res, results);
}

export const messageParseSchema = z.object({ index: z.coerce.number().int().min(0).max(20).default(0) }).strict();

export async function aiParseDocument(req: Request, res: Response) {
  const { getDocument } = await import("./patient.controller.js");
  const { parseDocument } = await import("../services/automation/workflows/documents.js");
  const doc = await getDocument(req.user!, String(req.params.id));
  const out = await parseDocument(req.user!, doc.id);
  await audit(req, "document.ai_parse", "PatientDocument", doc.id, { kind: out.kind, approvals: out.approvals.length });
  ok(res, out);
}

export async function aiParseMessage(req: Request, res: Response) {
  const { getConversation } = await import("./conversation.controller.js");
  const { parseMessageAttachment } = await import("../services/automation/workflows/documents.js");
  const conv = await getConversation(req.user!, String(req.params.id));
  const out = await parseMessageAttachment(req.user!, conv.id, String(req.params.messageId), res.locals.body.index);
  await audit(req, "message.ai_parse", "Message", String(req.params.messageId));
  ok(res, out);
}

export async function leadFeedback(req: Request, res: Response) {
  const lead = await getLeadForUser(req.user!, String(req.params.id));
  ok(res, await prisma.patientFeedback.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: "desc" }, select: { id: true, status: true, rating: true, comment: true, sentAt: true, submittedAt: true, escalatedAt: true } }));
}
