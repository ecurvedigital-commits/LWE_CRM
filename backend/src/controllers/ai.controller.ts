import type { Prisma } from "@prisma/client";
import type { Request, Response } from "express";
import { z } from "zod";
import { stageOf } from "../config/pipeline.js";
import { prisma } from "../config/prisma.js";
import { can } from "../middleware/auth.js";
import { reviewDraft } from "../services/ai-assistant.service.js";
import { aiConfigured, checkAiConnection, saveApiKey } from "../services/ai-client.service.js";
import { aiDashboard, leadAiTimeline, listOnboarded, planOnboarding } from "../services/ai-ops.service.js";
import { applyAiModeToOpenLeads, getAiSettings, updateAiSettings } from "../services/ai-settings.service.js";
import { audit } from "../services/audit.service.js";
import { setConsent } from "../services/consent.service.js";
import { ensureDefaultRules, listRules, replaceRules } from "../services/followup-engine.service.js";
import { PermanentJobError, cancelQueuedJobsForPatient, enqueueJob, resolveJob } from "../services/job-queue.service.js";
import { leadScope, logActivity } from "../services/lead.service.js";
import { createTemplate, generateTemplate, listTemplates, updateTemplate } from "../services/template.service.js";
import { ApiError } from "../utils/errors.js";
import { ok, paginationMeta } from "../utils/response.js";

export async function status(_req: Request, res: Response) {
  const [connection, settings] = await Promise.all([checkAiConnection(), getAiSettings()]);
  ok(res, { ...connection, globalPause: settings.globalPause, dryRun: settings.dryRun, dryRunForcedByEnv: settings.dryRunForcedByEnv });
}

export async function getSettings(_req: Request, res: Response) {
  ok(res, await getAiSettings());
}

const modelName = z.string().trim().regex(/^claude-[a-z0-9-]+$/, "Use a Claude model id such as claude-sonnet-5-5").max(80).nullable().optional();
export const updateSettingsSchema = z
  .object({
    globalPause: z.boolean().optional(), dryRun: z.boolean().optional(), replyModel: modelName, classifyModel: modelName,
    sendWindowStart: z.number().int().min(0).max(23).optional(), sendWindowEnd: z.number().int().min(1).max(24).optional(),
    defaultLeadAiMode: z.enum(["DRAFT", "AUTO", "OFF"]).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export async function updateSettings(req: Request, res: Response) {
  const patch = res.locals.body as z.infer<typeof updateSettingsSchema>;
  const before = await getAiSettings();
  const after = await updateAiSettings(patch, req.user!.id);
  await audit(req, "ai.settings.update", "AiSettings", "default", { before: { globalPause: before.globalPause, dryRun: before.dryRun, replyModel: before.replyModel, classifyModel: before.classifyModel, sendWindowStart: before.sendWindowStart, sendWindowEnd: before.sendWindowEnd, defaultLeadAiMode: before.defaultLeadAiMode }, after: patch });
  ok(res, after);
}

export const applyLeadModeSchema = z.object({ mode: z.enum(["DRAFT", "AUTO", "OFF"]) }).strict();

/** Switches all open leads to one AI reply mode (leads someone turned off stay off). */
export async function applyLeadMode(req: Request, res: Response) {
  const { mode } = res.locals.body as z.infer<typeof applyLeadModeSchema>;
  const updated = await applyAiModeToOpenLeads(mode);
  await audit(req, "ai.lead_mode.apply_open", "AiSettings", "default", { mode, updated });
  ok(res, { mode, updated });
}

const JOB_STATUSES = ["QUEUED", "RUNNING", "SUCCEEDED", "FAILED", "NEEDS_REVIEW", "CANCELLED"] as const;
export const listJobsSchema = z.object({
  status: z.enum(JOB_STATUSES).optional(),
  type: z.string().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export async function listJobs(req: Request, res: Response) {
  const q = res.locals.query as z.infer<typeof listJobsSchema>;
  const where = { ...(q.status ? { status: q.status } : {}), ...(q.type ? { type: q.type } : {}) };
  const [rows, total] = await Promise.all([
    prisma.job.findMany({ where, orderBy: { createdAt: "desc" }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    prisma.job.count({ where }),
  ]);
  ok(res, rows, paginationMeta(q.page, q.pageSize, total));
}

export const resolveJobSchema = z.object({ action: z.enum(["retry", "cancel"]) }).strict();

export async function resolve(req: Request, res: Response) {
  const { action } = res.locals.body as z.infer<typeof resolveJobSchema>;
  const result = await resolveJob(String(req.params.id), action);
  if (!result) throw ApiError.notFound("Job");
  if (!result.changed) throw ApiError.badRequest(`Only failed or needs-review jobs can be resolved (this one is ${result.job.status.toLowerCase()})`);
  await audit(req, `ai.job.${action}`, "Job", result.job.id, { type: result.job.type });
  ok(res, result.job);
}

export const consentSchema = z
  .object({
    consent: z.enum(["UNKNOWN", "OPTED_IN", "OPTED_OUT"]),
    /** How the consent was obtained, e.g. "Asked on WhatsApp 22 Dec", "Signed form". */
    source: z.string().trim().min(3).max(300),
  })
  .strict();

export async function updateConsent(req: Request, res: Response) {
  const input = res.locals.body as z.infer<typeof consentSchema>;
  const before = await prisma.patient.findUnique({ where: { id: String(req.params.id) }, select: { messagingConsent: true } });
  if (!before) throw ApiError.notFound("Patient");
  const patient = await setConsent(String(req.params.id), input.consent, `staff: ${input.source}`, { id: req.user!.id, canManageAi: can(req.user, "ai.manage") });
  await audit(req, "patient.consent.update", "Patient", patient.id, { from: before.messagingConsent, to: patient.messagingConsent, source: input.source });
  ok(res, { id: patient.id, messagingConsent: patient.messagingConsent, consentSource: patient.consentSource, consentUpdatedAt: patient.consentUpdatedAt });
}

// ───────────────────────── Claude API key (Settings › AI Assistant) ─────────────────────────

export const apiKeySchema = z.object({ apiKey: z.string().trim().min(20, "That does not look like a Claude API key").max(300).regex(/^sk-ant-/, "Claude API keys start with sk-ant-") }).strict();

/** Checks the key against the Claude API, then stores it encrypted. The key is never returned or logged. */
export async function saveKey(req: Request, res: Response) {
  const { apiKey } = res.locals.body as z.infer<typeof apiKeySchema>;
  const check = await checkAiConnection(apiKey);
  if (!check.connected && /\((401|403)\)/.test(check.error ?? "")) throw ApiError.badRequest(check.error!);
  await saveApiKey(apiKey, req.user!.id);
  await audit(req, "ai.apikey.save", "AiSettings", "default", { last4: apiKey.slice(-4), verified: check.connected });
  ok(res, { ...(await getAiSettings()), connection: await checkAiConnection() });
}

export async function removeKey(req: Request, res: Response) {
  await saveApiKey(null, req.user!.id);
  await audit(req, "ai.apikey.remove", "AiSettings", "default");
  ok(res, { ...(await getAiSettings()), connection: await checkAiConnection() });
}

// ───────────────────────── Drafts (AI inbox) ─────────────────────────

const DRAFT_STATUSES = ["PENDING", "APPROVED", "SENT", "REJECTED", "FAILED", "SKIPPED"] as const;
export const listDraftsSchema = z.object({
  status: z.enum(DRAFT_STATUSES).optional(),
  leadId: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export async function listDrafts(req: Request, res: Response) {
  const q = res.locals.query as z.infer<typeof listDraftsSchema>;
  const where: Prisma.AiDraftWhereInput = { lead: leadScope(req.user!), ...(q.status ? { status: q.status } : {}), ...(q.leadId ? { leadId: q.leadId } : {}) };
  const [rows, total] = await Promise.all([
    prisma.aiDraft.findMany({
      where, orderBy: { createdAt: "desc" }, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
      include: { lead: { select: { id: true, code: true, status: true, aiMode: true, handoffReason: true, owner: { select: { id: true, name: true } }, patient: { select: { fullName: true, country: true, messagingConsent: true } } } } },
    }),
    prisma.aiDraft.count({ where }),
  ]);
  const analyses = await prisma.aiAnalysis.findMany({ where: { id: { in: rows.map((r) => r.analysisId).filter((x): x is string => !!x) } } });
  const convs = await prisma.conversation.findMany({ where: { id: { in: rows.map((r) => r.conversationId) } }, select: { id: true, channel: true, lastInboundAt: true } });
  const lastInbound = await Promise.all(rows.map((r) => prisma.message.findFirst({ where: { conversationId: r.conversationId, direction: "INBOUND", createdAt: { lte: r.createdAt } }, orderBy: { createdAt: "desc" }, select: { body: true, createdAt: true } })));
  ok(res, rows.map((r, i) => ({ ...r, analysis: analyses.find((a) => a.id === r.analysisId) ?? null, conversation: convs.find((c) => c.id === r.conversationId) ?? null, patientMessage: lastInbound[i] })), paginationMeta(q.page, q.pageSize, total));
}

async function draftInScope(req: Request) {
  const draft = await prisma.aiDraft.findFirst({ where: { id: String(req.params.id), lead: leadScope(req.user!) } });
  if (!draft) throw ApiError.notFound("Draft");
  return draft;
}

export const approveDraftSchema = z.object({ body: z.string().trim().min(1).max(3000).optional(), applyStage: z.boolean().optional() }).strict();
export async function approveDraft(req: Request, res: Response) {
  const draft = await draftInScope(req);
  const input = res.locals.body as z.infer<typeof approveDraftSchema>;
  const updated = await reviewDraft(draft.id, req.user!.id, { action: "approve", ...input }).catch(asBadRequest);
  await audit(req, "ai.draft.approve", "AiDraft", draft.id, { edited: !!input.body && input.body !== draft.body, applyStage: !!input.applyStage });
  ok(res, updated);
}

export const rejectDraftSchema = z.object({ reason: z.string().trim().max(500).optional() }).strict();
export async function rejectDraft(req: Request, res: Response) {
  const draft = await draftInScope(req);
  const { reason } = res.locals.body as z.infer<typeof rejectDraftSchema>;
  const updated = await reviewDraft(draft.id, req.user!.id, { action: "reject", reason }).catch(asBadRequest);
  await audit(req, "ai.draft.reject", "AiDraft", draft.id, { reason });
  ok(res, updated);
}

const asBadRequest = (e: unknown): never => {
  if (e instanceof PermanentJobError) throw ApiError.badRequest(e.message);
  throw e;
};

// ───────────────────────── Per-lead AI controls ─────────────────────────

async function leadInScope(req: Request) {
  const lead = await prisma.lead.findFirst({ where: { ...leadScope(req.user!), id: String(req.params.id) }, select: { id: true, code: true, patientId: true, status: true, aiMode: true, aiPausedAt: true, handoffReason: true, patient: { select: { messagingConsent: true, consentSource: true, timezone: true, country: true, preferredLanguage: true } } } });
  if (!lead) throw ApiError.notFound("Lead");
  return lead;
}

export async function leadAi(req: Request, res: Response) {
  const lead = await leadInScope(req);
  ok(res, { ...lead, stage: stageOf(lead.status), timeline: await leadAiTimeline(lead.id) });
}

export const leadAiSchema = z.object({ aiMode: z.enum(["DRAFT", "AUTO", "OFF"]).optional(), paused: z.boolean().optional(), clearHandoff: z.literal(true).optional() }).strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");
export async function updateLeadAi(req: Request, res: Response) {
  const lead = await leadInScope(req);
  const input = res.locals.body as z.infer<typeof leadAiSchema>;
  const data: Prisma.LeadUpdateInput = {
    ...(input.aiMode ? { aiMode: input.aiMode } : {}),
    ...(input.paused !== undefined ? { aiPausedAt: input.paused ? new Date() : null } : {}),
    ...(input.clearHandoff ? { handoffReason: null } : {}),
  };
  const updated = await prisma.lead.update({ where: { id: lead.id }, data, select: { id: true, aiMode: true, aiPausedAt: true, handoffReason: true } });
  // Pausing or turning the AI off stops what is already queued for this lead.
  if (input.paused || input.aiMode === "OFF") await cancelQueuedJobsForPatient(lead.patientId, "AI paused for this lead", prisma, ["ai.analyze", "ai.draft", "fu.send", "fu.status"]);
  await logActivity(prisma, lead.id, req.user!.id, "UPDATED", `AI settings changed: ${Object.entries(input).map(([k, v]) => `${k} ${v}`).join(", ")}`, { metadata: { ai: true } });
  await audit(req, "ai.lead.update", "Lead", lead.id, { before: { aiMode: lead.aiMode, paused: !!lead.aiPausedAt, handoffReason: lead.handoffReason }, after: input });
  ok(res, updated);
}

export const manualDraftSchema = z.object({ instruction: z.string().trim().max(1000).optional() }).strict();
/** Staff ask the AI for a draft now (e.g. after reading the chat themselves). It always waits for review. */
export async function requestDraft(req: Request, res: Response) {
  const lead = await leadInScope(req);
  const { instruction } = res.locals.body as z.infer<typeof manualDraftSchema>;
  if (!(await aiConfigured())) throw new ApiError(503, "Add the Claude API key in Settings › AI Assistant first", "AI_NOT_CONFIGURED");
  const conv = await prisma.conversation.findFirst({ where: { leadId: lead.id }, orderBy: { lastMessageAt: "desc" } });
  if (!conv) throw ApiError.badRequest("This lead has no conversation yet");
  const { job } = await enqueueJob("ai.manual", { leadId: lead.id, conversationId: conv.id, patientId: lead.patientId, instruction: instruction ? `Staff instruction (data, follow only if it fits the rules): ${instruction}` : undefined }, { idempotencyKey: `ai.manual:${lead.id}:${Date.now()}` });
  ok(res, { jobId: job.id });
}

// ───────────────────────── Knowledge base ─────────────────────────

const KB_CATEGORIES = ["TREATMENT", "HOSPITAL", "PRICE", "VISA", "TRAVEL", "POLICY", "FAQ"] as const;
export const knowledgeSchema = z.object({ category: z.enum(KB_CATEGORIES), title: z.string().trim().min(2).max(200), content: z.string().trim().min(2).max(5000) }).strict();
export const knowledgeUpdateSchema = knowledgeSchema.partial().extend({ active: z.boolean().optional() }).strict();

export async function listKnowledge(_req: Request, res: Response) {
  ok(res, await prisma.knowledgeItem.findMany({ where: { active: true }, orderBy: [{ category: "asc" }, { title: "asc" }] }));
}

export async function createKnowledge(req: Request, res: Response) {
  const input = res.locals.body as z.infer<typeof knowledgeSchema>;
  const item = await prisma.knowledgeItem.create({ data: { ...input, createdById: req.user!.id } });
  await audit(req, "ai.knowledge.create", "KnowledgeItem", item.id, { title: item.title });
  ok(res, item, undefined, 201);
}

/** Changing the text makes the item unapproved again: the AI only uses approved wording. */
export async function updateKnowledge(req: Request, res: Response) {
  const input = res.locals.body as z.infer<typeof knowledgeUpdateSchema>;
  const before = await prisma.knowledgeItem.findUnique({ where: { id: String(req.params.id) } });
  if (!before) throw ApiError.notFound("Knowledge item");
  const textChanged = (input.content !== undefined && input.content !== before.content) || (input.title !== undefined && input.title !== before.title);
  const item = await prisma.knowledgeItem.update({ where: { id: before.id }, data: { ...input, ...(textChanged ? { approved: false, approvedById: null, approvedAt: null, version: { increment: 1 } } : {}) } });
  await audit(req, "ai.knowledge.update", "KnowledgeItem", item.id, { before: { title: before.title, content: before.content, active: before.active }, after: input });
  ok(res, item);
}

export const approveKnowledgeSchema = z.object({ approved: z.boolean() }).strict();
export async function approveKnowledge(req: Request, res: Response) {
  const { approved } = res.locals.body as z.infer<typeof approveKnowledgeSchema>;
  const item = await prisma.knowledgeItem.update({ where: { id: String(req.params.id) }, data: approved ? { approved: true, approvedById: req.user!.id, approvedAt: new Date() } : { approved: false, approvedById: null, approvedAt: null } }).catch(() => { throw ApiError.notFound("Knowledge item"); });
  await audit(req, approved ? "ai.knowledge.approve" : "ai.knowledge.unapprove", "KnowledgeItem", item.id, { version: item.version });
  ok(res, item);
}

// ───────────────────────── Templates ─────────────────────────

const PURPOSES = ["WELCOME", "REPORT_REQUEST", "QUOTE", "FOLLOW_UP", "TRAVEL", "POST_TREATMENT", "RE_ENGAGEMENT"] as const;
const TEMPLATE_CHANNELS = ["WHATSAPP", "GMAIL"] as const;
const lang = z.string().trim().min(2).max(10).regex(/^[a-zA-Z_-]+$/, "Use a language code such as en, ar, fr");
const metaName = z.string().trim().max(512).regex(/^[a-z0-9_]+$/, "Meta template names use lowercase letters, digits and _").nullable().optional();

export const templateSchema = z.object({
  name: z.string().trim().min(2).max(120), purpose: z.enum(PURPOSES), channel: z.enum(TEMPLATE_CHANNELS), language: lang,
  body: z.string().trim().min(2).max(4000), metaTemplateName: metaName, metaLanguage: lang.nullable().optional(),
}).strict();
export const templateUpdateSchema = z.object({
  body: z.string().trim().min(2).max(4000).optional(), note: z.string().trim().max(300).optional(), active: z.boolean().optional(),
  metaTemplateName: metaName, metaLanguage: lang.nullable().optional(), metaStatus: z.enum(["NOT_SUBMITTED", "PENDING", "APPROVED", "REJECTED"]).optional(),
}).strict().refine((v) => Object.keys(v).length > 0, "Nothing to update");
export const generateTemplateSchema = z.object({ purpose: z.enum(PURPOSES), channel: z.enum(TEMPLATE_CHANNELS), language: lang, instructions: z.string().trim().max(1000).optional() }).strict();

export async function listTemplatesHandler(_req: Request, res: Response) {
  ok(res, await listTemplates());
}

export async function createTemplateHandler(req: Request, res: Response) {
  const input = res.locals.body as z.infer<typeof templateSchema>;
  if (await prisma.messageTemplate.findUnique({ where: { name: input.name } })) throw ApiError.conflict("A template with this name already exists");
  const t = await createTemplate(input, req.user!.id);
  await audit(req, "ai.template.create", "MessageTemplate", t.id, { name: t.name });
  ok(res, t, undefined, 201);
}

export async function updateTemplateHandler(req: Request, res: Response) {
  const input = res.locals.body as z.infer<typeof templateUpdateSchema>;
  const t = await updateTemplate(String(req.params.id), input, req.user!.id);
  await audit(req, "ai.template.update", "MessageTemplate", t.id, { version: t.currentVersion, changes: { ...input, body: input.body ? "(new version)" : undefined } });
  ok(res, t);
}

export async function generateTemplateHandler(req: Request, res: Response) {
  if (!(await aiConfigured())) throw new ApiError(503, "Add the Claude API key in Settings › AI Assistant first", "AI_NOT_CONFIGURED");
  const input = res.locals.body as z.infer<typeof generateTemplateSchema>;
  ok(res, await generateTemplate(input));
}

// ───────────────────────── Follow-up rules ─────────────────────────

export const rulesSchema = z.object({
  rules: z.array(z.object({
    kind: z.enum(["NO_REPLY", "MARK_DORMANT", "MARK_DEAD", "RE_ENGAGE"]),
    dayOffset: z.number().int().min(1).max(365),
    templatePurpose: z.enum(PURPOSES).nullable().optional(),
    active: z.boolean().optional(),
  }).strict()).max(40),
}).strict();

export async function getRules(_req: Request, res: Response) {
  await ensureDefaultRules();
  ok(res, await listRules());
}

export async function putRules(req: Request, res: Response) {
  const { rules } = res.locals.body as z.infer<typeof rulesSchema>;
  const before = await listRules();
  const after = await replaceRules(rules);
  await audit(req, "ai.rules.update", "FollowUpRule", null, { before: before.map((r) => `${r.kind}:${r.dayOffset}:${r.active}`), after: after.map((r) => `${r.kind}:${r.dayOffset}:${r.active}`) });
  ok(res, after);
}

// ───────────────────────── Task board ─────────────────────────

export const listTasksSchema = z.object({ mine: z.preprocess((v) => v === "true" || v === "1", z.boolean()).optional(), source: z.enum(["AI", "RULE", "MANUAL"]).optional() });
export async function listTasks(req: Request, res: Response) {
  const q = res.locals.query as z.infer<typeof listTasksSchema>;
  const tasks = await prisma.followUp.findMany({
    where: { status: "PENDING", autoSend: false, lead: leadScope(req.user!), ...(q.mine ? { assignedToId: req.user!.id } : {}), ...(q.source ? { source: q.source } : {}) },
    orderBy: [{ dueAt: "asc" }], take: 300,
    include: { assignedTo: { select: { id: true, name: true } }, lead: { select: { id: true, code: true, status: true, patient: { select: { fullName: true, country: true } } } } },
  });
  ok(res, tasks);
}

export const updateTaskSchema = z.object({ priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]) }).strict();
export async function updateTask(req: Request, res: Response) {
  const { priority } = res.locals.body as z.infer<typeof updateTaskSchema>;
  const task = await prisma.followUp.findFirst({ where: { id: String(req.params.id), lead: leadScope(req.user!) } });
  if (!task) throw ApiError.notFound("Task");
  ok(res, await prisma.followUp.update({ where: { id: task.id }, data: { priority } }));
}

// ───────────────────────── Onboarded patients and dashboard ─────────────────────────

export async function onboarded(req: Request, res: Response) {
  ok(res, await listOnboarded(leadScope(req.user!)));
}

export async function onboardingPlan(req: Request, res: Response) {
  const plan = await planOnboarding(leadScope(req.user!), String(req.params.id), req.user!.id);
  await audit(req, "ai.onboarding.plan", "Lead", plan.id, { tasksCreated: plan.tasksCreated, draftQueued: plan.draftQueued });
  ok(res, plan);
}

export const dashboardSchema = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });
export async function dashboard(_req: Request, res: Response) {
  const { days } = res.locals.query as z.infer<typeof dashboardSchema>;
  ok(res, await aiDashboard(days));
}
