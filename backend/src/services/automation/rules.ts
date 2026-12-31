import type { AutomationRule, AutomationTrigger, Prisma } from "@prisma/client";
import { z } from "zod";
import { logger } from "../../config/logger.js";
import { prisma } from "../../config/prisma.js";
import { ApiError } from "../../utils/errors.js";
import { evaluateConditions, type Conditions, CONDITION_FIELDS } from "./conditions.js";
import { scheduleAutomation } from "./queue.js";
import { TOUCHPOINT_CHANNELS, TOUCHPOINTS, touchpointBody } from "./touchpoints.js";

/**
 * Rules: "when TRIGGER and CONDITIONS, then ACTIONS".
 *  - Built-in rules (isSystem) belong to a workflow in workflows/*. Switching one off stops that automation; its
 *    conditions narrow who it applies to. They cannot be deleted.
 *  - Custom rules run a small set of safe actions through the job queue (send an automation template, create a
 *    task, set priority, notify staff, assign an owner).
 */

export type SystemRule = { key: string; name: string; description: string; trigger: AutomationTrigger; isActive?: boolean };

export const SYSTEM_RULES: SystemRule[] = [
  // Lead intake & sales
  { key: "lead_alert", name: "New-lead alert to the owner", description: "Emails and WhatsApps every new lead to the addresses and numbers in Automations › Settings as soon as it arrives.", trigger: "LEAD_CREATED" },
  { key: "welcome", name: "Instant first response", description: "Replies to a new enquiry within seconds on the channel the patient used, unless the AI has already answered.", trigger: "LEAD_CREATED" },
  { key: "off_hours", name: "Off-hours morning task", description: "A message outside office hours or on a holiday creates a call task for the next office morning. The patient is not told the team is offline.", trigger: "MESSAGE_RECEIVED" },
  { key: "status_tasks", name: "Tasks on status change", description: "Creates the next task for the lead owner when the lead moves stage (e.g. Reports Pending → collect reports).", trigger: "LEAD_STATUS_CHANGED" },
  { key: "tp_followup", name: "Treatment plan follow-ups", description: "Day 1 / 3 / 7 messages after a treatment plan is shared; stop when the patient replies or the plan is decided.", trigger: "PLAN_SHARED" },
  { key: "tp_viewed", name: "Treatment plan viewed alert", description: "Alerts the lead owner when the patient opens the plan link (and optionally sends a prompt).", trigger: "PLAN_VIEWED" },
  { key: "tp_expiry", name: "Treatment plan expiry reminder", description: "Reminds the owner and the patient before the hospital estimate expires.", trigger: "PLAN_EXPIRING" },
  { key: "escalation", name: "Untouched lead escalation", description: "Alerts managers about new leads nobody has answered within the office-hours SLA, and can reassign them.", trigger: "LEAD_UNTOUCHED" },
  // AI
  { key: "ai_extract", name: "AI enquiry details", description: "Claude reads incoming messages and fills empty lead and patient details (never overwrites staff edits).", trigger: "MESSAGE_RECEIVED" },
  { key: "ai_score", name: "Lead scoring", description: "Scores leads Hot / Warm / Cold from their details and replies; raises priority for hot leads.", trigger: "MESSAGE_RECEIVED" },
  { key: "contact_ask", name: "Ask for WhatsApp number", description: "Asks Instagram, Messenger, email and website leads for a WhatsApp number and saves it when they reply.", trigger: "LEAD_CREATED" },
  // Visits & care
  { key: "visit_checklist", name: "Visit checklist", description: "Creates coordinator tasks when a visit is confirmed (documents, admission, pickup…).", trigger: "ARRIVAL_CONFIRMED" },
  { key: "hospital_request", name: "Hospital requests", description: "Emails the hospital for an opinion and estimate, an invitation letter or an admission slot (approval required by default).", trigger: "MANUAL_BROADCAST" },
  { key: "pre_visit", name: "Visit reminders", description: "Messages 7, 3 and 1 day before the visit, with pickup details when arranged.", trigger: "SCHEDULED_DAILY" },
  { key: "in_treatment_checkin", name: "Care check-in during the stay", description: "Checks in with the patient during the hospital stay; worrying replies alert the coordinator.", trigger: "SCHEDULED_DAILY" },
  { key: "post_discharge", name: "Post-discharge check-ins", description: "Wellbeing check-ins after discharge; symptom replies are handed to a person.", trigger: "SCHEDULED_DAILY" },
  { key: "advisory", name: "Patient advisories", description: "Broadcasts an advisory to upcoming and current visits.", trigger: "MANUAL_BROADCAST" },
  // Accounts
  { key: "payment_reminder", name: "Payment reminders", description: "Reminds patients before a payment is due, with total, paid and balance.", trigger: "PAYMENT_DUE" },
  { key: "payment_receipt", name: "Payment receipt", description: "Sends a numbered PDF receipt and confirmation when a payment is recorded.", trigger: "PAYMENT_RECEIVED" },
  { key: "invoice", name: "Invoice on full payment", description: "Issues (or queues for approval) the invoice when the patient's dues are fully paid.", trigger: "PAYMENT_RECEIVED" },
  { key: "refund_notice", name: "Refund processed notice", description: "Tells the patient when a refund is processed, with amount and reference.", trigger: "REFUND_PROCESSED" },
  { key: "partner_alerts", name: "Partner ledger alerts", description: "Alerts accounts before vendor payables are due and when hospital commissions are overdue.", trigger: "PARTNER_ENTRY_DUE" },
  // Retention & digest
  { key: "feedback", name: "Feedback after discharge", description: "Asks discharged patients to rate their experience; 4–5★ get review links, 1–3★ are escalated.", trigger: "SCHEDULED_DAILY" },
  { key: "referral", name: "Referral offer", description: "Sends a referral code some days after a 5★ rating.", trigger: "FEEDBACK_SUBMITTED" },
  { key: "wish_anniversary", name: "Treatment anniversary", description: "One year after treatment: wishes and an offer to help plan an annual check-up.", trigger: "SCHEDULED_DAILY" },
  { key: "wish_festival", name: "Festival greetings", description: "Greetings on dates in the festival calendar, by patient country.", trigger: "SCHEDULED_DAILY" },
  { key: "digest", name: "Daily digest", description: "Morning and evening summary for managers by email, WhatsApp or in-app notification.", trigger: "SCHEDULED_DAILY" },
];

// ───────────────────────── Defaults ─────────────────────────

/** Adds built-in rules and automation templates that do not exist yet, and brings unedited template texts up to date. Never changes what an admin edited. */
export async function ensureAutomationDefaults() {
  for (const r of SYSTEM_RULES) {
    await prisma.automationRule.upsert({
      where: { key: r.key },
      update: { name: r.name, description: r.description, trigger: r.trigger, isSystem: true },
      create: { key: r.key, name: r.name, description: r.description, trigger: r.trigger, isSystem: true, isActive: r.isActive ?? true },
    });
  }
  const existing = new Map((await prisma.messageTemplate.findMany({ where: { automationKey: { not: null }, translatedFromId: null }, include: { versions: true } })).map((t) => [t.name, t]));
  for (const t of TOUCHPOINTS) {
    for (const channel of TOUCHPOINT_CHANNELS) {
      const name = `auto_${t.key}_${channel.toLowerCase()}_en`;
      const body = touchpointBody(t, channel);
      const known = existing.get(name);
      if (known) {
        const text = known.versions.find((v) => v.version === known.currentVersion)?.body;
        // Edited by staff, or already with Meta (whose approved text must not change): leave it alone.
        if (text === body || known.versions.some((v) => v.createdById) || known.metaStatus !== "NOT_SUBMITTED" || known.metaTemplateName) continue;
        const version = Math.max(0, ...known.versions.map((v) => v.version)) + 1;
        await prisma.messageTemplate.update({ where: { id: known.id }, data: { currentVersion: version, versions: { create: { version, body, note: "New default text" } } } });
        continue;
      }
      await prisma.messageTemplate.create({
        data: {
          name, purpose: t.purpose, channel, language: "en", automationKey: t.key, currentVersion: 1,
          metaStatus: "NOT_SUBMITTED", active: true,
          versions: { create: { version: 1, body, note: "Default automation text" } },
        },
      }).catch((err) => logger.warn({ error: (err as Error).message, name }, "Could not seed automation template"));
    }
  }
  await replaceNamaste();
  invalidateRules();
}

/**
 * Automation messages that still start with "Namaste" start with "Hello" instead; every other word, staff edits included,
 * stays. It is a new version, so the old text is kept. Text that Meta has must not change and is left alone.
 */
async function replaceNamaste() {
  const rows = await prisma.messageTemplate.findMany({ where: { automationKey: { in: TOUCHPOINTS.map((t) => t.key) }, metaStatus: "NOT_SUBMITTED", metaTemplateName: null }, include: { versions: true } });
  for (const t of rows) {
    const now = t.versions.find((v) => v.version === t.currentVersion);
    const body = now?.body.replace(/^Namaste(\s+)/i, "Hello$1");
    if (!now || !body || body === now.body) continue;
    const version = Math.max(...t.versions.map((v) => v.version)) + 1;
    await prisma.messageTemplate.update({ where: { id: t.id }, data: { currentVersion: version, versions: { create: { version, body, note: "Greeting changed from Namaste to Hello", createdById: now.createdById } } } });
  }
}

// ───────────────────────── Cache & checks ─────────────────────────

let cache: { at: number; rules: AutomationRule[] } | null = null;
const TTL_MS = 60_000;

export function invalidateRules() {
  cache = null;
}

export async function allRules() {
  if (!cache || Date.now() - cache.at > TTL_MS) cache = { at: Date.now(), rules: await prisma.automationRule.findMany({ orderBy: [{ priority: "asc" }, { createdAt: "asc" }] }) };
  return cache.rules;
}

export async function systemRule(key: string) {
  return (await allRules()).find((r) => r.key === key) ?? null;
}

/** Whether a built-in automation may act for these facts: its rule is on and its conditions match. */
export async function ruleAllows(key: string, facts: Record<string, unknown> = {}) {
  const rule = await systemRule(key);
  if (!rule) return { allowed: true, ruleId: null as string | null };
  if (!rule.isActive) return { allowed: false, ruleId: rule.id };
  return { allowed: evaluateConditions(rule.conditions as Conditions, facts), ruleId: rule.id };
}

// ───────────────────────── Custom rules ─────────────────────────

const conditionSchema = z.object({
  field: z.enum(CONDITION_FIELDS),
  op: z.enum(["eq", "neq", "in", "nin", "gte", "lte", "exists", "contains"]),
  value: z.union([z.string().max(200), z.number(), z.boolean(), z.array(z.union([z.string().max(200), z.number()])).max(50)]).optional(),
});
export const conditionsSchema = z.object({ all: z.array(conditionSchema).max(20).optional(), any: z.array(conditionSchema).max(20).optional() }).strict();

export const actionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("SEND_TEMPLATE"), templateKey: z.string().refine((k) => TOUCHPOINTS.some((t) => t.key === k), "Unknown message"), delayMinutes: z.number().int().min(0).max(60 * 24 * 60).default(0) }),
  z.object({
    type: z.literal("CREATE_TASK"), title: z.string().trim().min(2).max(160),
    category: z.enum(["COLLECT_REPORTS", "SEND_QUOTE", "VISA_LETTER", "COLLECT_PASSPORT", "TRAVEL_DETAILS", "AIRPORT_PICKUP", "ASSIGN_HOSPITAL", "CALL_PATIENT", "POST_CARE_CHECKIN", "OTHER"]).default("OTHER"),
    dueInHours: z.number().min(0).max(24 * 60).default(24), priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).default("MEDIUM"),
    assignTo: z.enum(["owner", "coordinator"]).default("owner"),
  }),
  z.object({ type: z.literal("SET_PRIORITY"), priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]) }),
  z.object({ type: z.literal("NOTIFY_STAFF"), to: z.enum(["owner", "managers", "coordinator"]).default("owner"), title: z.string().trim().min(2).max(120), body: z.string().max(500).optional() }),
  z.object({ type: z.literal("ASSIGN_OWNER"), userId: z.string().min(1) }),
]);
export type RuleAction = z.infer<typeof actionSchema>;

export const CUSTOM_TRIGGERS: AutomationTrigger[] = ["LEAD_CREATED", "LEAD_STATUS_CHANGED", "MESSAGE_RECEIVED", "PLAN_SHARED", "PLAN_DECIDED", "ARRIVAL_CONFIRMED", "ARRIVAL_STATUS_CHANGED", "PAYMENT_RECEIVED", "FEEDBACK_SUBMITTED"];

export const ruleInputSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().max(500).nullable().optional(),
  trigger: z.enum(CUSTOM_TRIGGERS as [AutomationTrigger, ...AutomationTrigger[]]),
  isActive: z.boolean().default(true),
  priority: z.number().int().min(0).max(1000).default(100),
  conditions: conditionsSchema.default({}),
  actions: z.array(actionSchema).min(1).max(10),
  delayMinutes: z.number().int().min(0).max(60 * 24 * 60).default(0),
  requireApproval: z.boolean().default(false),
});
export const rulePatchSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().max(500).nullable().optional(),
  isActive: z.boolean().optional(),
  priority: z.number().int().min(0).max(1000).optional(),
  conditions: conditionsSchema.optional(),
  actions: z.array(actionSchema).min(1).max(10).optional(),
  delayMinutes: z.number().int().min(0).max(60 * 24 * 60).optional(),
  requireApproval: z.boolean().optional(),
}).strict();

export async function createRule(input: z.infer<typeof ruleInputSchema>, userId: string) {
  const key = `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const rule = await prisma.automationRule.create({
    data: { ...input, key, isSystem: false, createdById: userId, conditions: input.conditions as Prisma.InputJsonValue, actions: input.actions as Prisma.InputJsonValue },
  });
  invalidateRules();
  return rule;
}

export async function updateRule(id: string, patch: z.infer<typeof rulePatchSchema>) {
  const rule = await prisma.automationRule.findUnique({ where: { id } });
  if (!rule) throw ApiError.notFound("Rule");
  if (rule.isSystem && (patch.actions || patch.delayMinutes !== undefined || patch.requireApproval !== undefined)) {
    throw ApiError.badRequest("Built-in rules run their own workflow: only name, description, on/off, priority and conditions can change");
  }
  const updated = await prisma.automationRule.update({
    where: { id },
    data: { ...patch, conditions: patch.conditions as Prisma.InputJsonValue | undefined, actions: patch.actions as Prisma.InputJsonValue | undefined },
  });
  invalidateRules();
  return updated;
}

export async function deleteRule(id: string) {
  const rule = await prisma.automationRule.findUnique({ where: { id } });
  if (!rule) throw ApiError.notFound("Rule");
  if (rule.isSystem) throw ApiError.conflict("Built-in rules cannot be deleted. Switch it off instead.");
  await prisma.$transaction([
    prisma.job.updateMany({ where: { ruleId: id, status: "QUEUED" }, data: { status: "CANCELLED", cancelReason: "Rule deleted", completedAt: new Date() } }),
    prisma.automationRule.delete({ where: { id } }),
  ]);
  invalidateRules();
}

/**
 * Runs matching custom rules for an event: each action becomes one idempotent job (`eventKey` identifies the event,
 * so the same event never runs a rule twice).
 */
export async function runCustomRules(trigger: AutomationTrigger, ctx: { leadId?: string | null; patientId?: string | null; eventKey: string; facts: Record<string, unknown> }) {
  if (!ctx.leadId) return 0;
  const rules = (await allRules()).filter((r) => !r.isSystem && r.isActive && r.trigger === trigger);
  let queued = 0;
  for (const rule of rules) {
    if (!evaluateConditions(rule.conditions as Conditions, ctx.facts)) continue;
    const actions = z.array(actionSchema).safeParse(rule.actions);
    if (!actions.success) continue;
    for (const [i, action] of actions.data.entries()) {
      const delay = rule.delayMinutes + (action.type === "SEND_TEMPLATE" ? action.delayMinutes : 0);
      const r = await scheduleAutomation("rule_action", { leadId: ctx.leadId, patientId: ctx.patientId ?? null, ruleId: rule.id, action, index: i, requireApproval: rule.requireApproval }, {
        key: `auto:rule:${rule.id}:${ctx.eventKey}:${i}`, runAt: new Date(Date.now() + delay * 60_000), entityType: "Lead", entityId: ctx.leadId, ruleId: rule.id,
      });
      if (r.created) queued++;
    }
  }
  return queued;
}

/** Plain-language summary of a rule for the list. */
export function describeActions(actions: unknown) {
  const parsed = z.array(actionSchema).safeParse(actions);
  if (!parsed.success) return "";
  return parsed.data.map((a) => {
    switch (a.type) {
      case "SEND_TEMPLATE": return `send "${TOUCHPOINTS.find((t) => t.key === a.templateKey)?.label ?? a.templateKey}"${a.delayMinutes ? ` after ${a.delayMinutes} min` : ""}`;
      case "CREATE_TASK": return `create task "${a.title}" for the ${a.assignTo}`;
      case "SET_PRIORITY": return `set priority ${a.priority.toLowerCase()}`;
      case "NOTIFY_STAFF": return `notify ${a.to}: ${a.title}`;
      case "ASSIGN_OWNER": return "assign an owner";
    }
  }).join(", then ");
}
