import type { Job, LeadPriority } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { realtime } from "../../realtime/socket.js";
import { registerJobHandler } from "../job-queue.service.js";
import { logActivity, leadInclude } from "../lead.service.js";
import { notify, notifyPermissionHolders } from "../notification.service.js";
import { createApproval, registerApprovalKind } from "./approvals.js";
import { recordRun } from "./run-log.js";
import { actionSchema, type RuleAction } from "./rules.js";
import { sendAutomated } from "./send.js";
import { createAutomationTask } from "./tasks.js";
import { AUTO_PREFIX } from "./queue.js";

/** Registers an automation job type ("auto.<type>"). Anything that may message a patient must be crashSafe: false. */
export function defineAutomationJob<P>(type: string, crashSafe: boolean, run: (p: P, job: Job) => Promise<unknown>) {
  registerJobHandler(`${AUTO_PREFIX}${type}`, { crashSafe, run: (payload, job) => run(payload as unknown as P, job) });
}

/** Lead owner, else the people who assign leads (managers). */
export async function notifyOwnerOrManagers(leadId: string, n: { type: string; title: string; body?: string; link?: string }) {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, select: { ownerId: true } });
  if (lead?.ownerId) await notify(lead.ownerId, n);
  else await notifyPermissionHolders("leads.assign", n);
}

// ───────────────────────── Custom rule actions ─────────────────────────

type RuleActionPayload = { leadId: string; patientId: string | null; ruleId: string; action: RuleAction; index: number; requireApproval?: boolean };

export async function executeRuleAction(p: { leadId: string; ruleId: string; action: RuleAction }, job: Pick<Job, "id" | "idempotencyKey">) {
  const rule = await prisma.automationRule.findUnique({ where: { id: p.ruleId } });
  const lead = await prisma.lead.findUnique({ where: { id: p.leadId }, include: { patient: { select: { fullName: true } }, arrival: { select: { coordinatorId: true } } } });
  const base = { key: job.idempotencyKey, trigger: rule?.trigger ?? "RULE", ruleId: p.ruleId, jobId: job.id, entityType: "Lead", entityId: p.leadId, leadId: p.leadId };
  if (!rule || !rule.isActive) return recordRun({ ...base, status: "SKIPPED", reason: "RULE_OFF", summary: "Rule is off or deleted" });
  if (!lead || lead.deletedAt) return recordRun({ ...base, status: "SKIPPED", reason: "LEAD_CLOSED", summary: `${rule.name}: lead closed` });
  const a = p.action;
  switch (a.type) {
    case "SEND_TEMPLATE":
      return sendAutomated({ leadId: lead.id, key: a.templateKey, ruleKey: rule.key, runKey: job.idempotencyKey, jobId: job.id, trigger: rule.trigger });
    case "CREATE_TASK": {
      const task = await createAutomationTask({ leadId: lead.id, title: a.title, category: a.category, dueAt: new Date(Date.now() + a.dueInHours * 3_600_000), priority: a.priority, assignTo: a.assignTo });
      return recordRun({ ...base, status: "SUCCESS", summary: `${rule.name}: task "${a.title}" created`, details: { taskId: task?.id } });
    }
    case "SET_PRIORITY": {
      await prisma.lead.update({ where: { id: lead.id }, data: { priority: a.priority as LeadPriority } });
      await logActivity(prisma, lead.id, null, "UPDATED", `Priority set to ${a.priority.toLowerCase()} by rule "${rule.name}"`, { metadata: { automation: true, ruleId: rule.id } });
      const updated = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, include: leadInclude });
      realtime.leadEvent("lead:updated", updated);
      return recordRun({ ...base, status: "SUCCESS", summary: `${rule.name}: priority ${a.priority.toLowerCase()}` });
    }
    case "NOTIFY_STAFF": {
      const n = { type: "automation.rule", title: a.title, body: `${a.body ? `${a.body} – ` : ""}${lead.patient.fullName} (${lead.code})`, link: `/leads/${lead.id}` };
      if (a.to === "managers") await notifyPermissionHolders("leads.assign", n);
      else if (a.to === "coordinator" && lead.arrival?.coordinatorId) await notify(lead.arrival.coordinatorId, n);
      else await notifyOwnerOrManagers(lead.id, n);
      return recordRun({ ...base, status: "SUCCESS", summary: `${rule.name}: notified ${a.to}` });
    }
    case "ASSIGN_OWNER": {
      const owner = await prisma.user.findFirst({ where: { id: a.userId, isActive: true }, select: { id: true, name: true } });
      if (!owner) return recordRun({ ...base, status: "FAILED", reason: "USER_INACTIVE", summary: `${rule.name}: owner is inactive` });
      if (lead.ownerId === owner.id) return recordRun({ ...base, status: "SKIPPED", reason: "ALREADY_DONE", summary: `${rule.name}: already assigned` });
      await prisma.$transaction(async (tx) => {
        await tx.lead.update({ where: { id: lead.id }, data: { ownerId: owner.id } });
        await tx.followUp.updateMany({ where: { leadId: lead.id, status: "PENDING", assignedToId: lead.ownerId }, data: { assignedToId: owner.id } });
        await logActivity(tx, lead.id, null, "ASSIGNED", `Assigned to ${owner.name} by rule "${rule.name}"`, { metadata: { automation: true, from: lead.ownerId, to: owner.id } });
      });
      await notify(owner.id, { type: "lead.assigned", title: "Lead assigned to you", body: `${lead.patient.fullName} (${lead.code})`, link: `/leads/${lead.id}` });
      return recordRun({ ...base, status: "SUCCESS", summary: `${rule.name}: assigned to ${owner.name}` });
    }
  }
}

export function registerCoreJobs() {
  defineAutomationJob<RuleActionPayload>("rule_action", false, async (p, job) => {
    if (p.requireApproval) {
      const rule = await prisma.automationRule.findUnique({ where: { id: p.ruleId }, select: { name: true } });
      const approval = await createApproval({
        kind: "RULE_ACTION", entityType: "Lead", entityId: p.leadId, leadId: p.leadId,
        title: `Rule "${rule?.name ?? "custom rule"}" wants to: ${p.action.type.replace(/_/g, " ").toLowerCase()}`,
        payload: { ruleId: p.ruleId, action: p.action, jobKey: job.idempotencyKey },
      });
      await recordRun({ key: job.idempotencyKey, trigger: "RULE", ruleId: p.ruleId, jobId: job.id, entityType: "Lead", entityId: p.leadId, leadId: p.leadId, status: "PENDING_APPROVAL", summary: "Waiting for approval", details: { approvalId: approval.id } });
      return { approvalId: approval.id };
    }
    return executeRuleAction(p, job);
  });

  registerApprovalKind("RULE_ACTION", {
    title: "Custom rule action",
    permissions: ["automation.manage"],
    apply: async (a) => {
      const payload = a.payload as { ruleId: string; action: unknown; jobKey: string };
      const action = actionSchema.parse(payload.action);
      return executeRuleAction({ leadId: a.entityId, ruleId: payload.ruleId, action }, { id: a.id, idempotencyKey: `${payload.jobKey}:approved` });
    },
  });
}
