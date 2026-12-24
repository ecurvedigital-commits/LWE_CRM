import type { FollowUpType, LeadPriority, Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { realtime } from "../../realtime/socket.js";
import { logActivity, syncNextFollowUp } from "../lead.service.js";
import { notify, notifyPermissionHolders } from "../notification.service.js";

/**
 * Tasks created by automations (FollowUp rows with source "RULE" on the Task board and Follow-ups page).
 * An open task with the same category and title on the same lead is never created twice.
 */
export async function createAutomationTask(input: {
  leadId: string;
  title: string;
  category: string;
  dueAt: Date;
  priority?: LeadPriority;
  assignTo?: "owner" | "coordinator" | string | null;
  type?: FollowUpType;
  notes?: string;
  notifyAssignee?: boolean;
}) {
  const lead = await prisma.lead.findUnique({ where: { id: input.leadId }, select: { id: true, code: true, ownerId: true, deletedAt: true, patient: { select: { fullName: true } }, arrival: { select: { coordinatorId: true } } } });
  if (!lead || lead.deletedAt) return null;
  const existing = await prisma.followUp.findFirst({ where: { leadId: lead.id, status: "PENDING", category: input.category, title: input.title } });
  if (existing) return existing;
  const assignedToId = input.assignTo === "coordinator" ? lead.arrival?.coordinatorId ?? lead.ownerId : input.assignTo === "owner" || !input.assignTo ? lead.ownerId : input.assignTo;
  const task = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const t = await tx.followUp.create({
      data: {
        leadId: lead.id, assignedToId, title: input.title, category: input.category, dueAt: input.dueAt, priority: input.priority ?? "MEDIUM",
        type: input.type ?? "CALL", notes: input.notes, source: "RULE",
      },
    });
    await logActivity(tx, lead.id, null, "FOLLOWUP_SCHEDULED", `Task created automatically: ${input.title}`, { metadata: { automation: true, category: input.category } });
    await syncNextFollowUp(tx, lead.id);
    return t;
  });
  const alert = { type: "automation.task", title: input.priority === "URGENT" ? `Urgent: ${input.title}` : `New task: ${input.title}`, body: `${lead.patient.fullName} (${lead.code})`, link: `/leads/${lead.id}` };
  if (assignedToId) {
    if (input.notifyAssignee !== false) await notify(assignedToId, alert);
    realtime.toUser(assignedToId, "followup:created", { id: task.id, leadId: lead.id });
  } else {
    await notifyPermissionHolders("leads.assign", alert);
  }
  return task;
}
