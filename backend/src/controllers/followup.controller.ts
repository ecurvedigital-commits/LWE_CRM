import type { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { can } from "../middleware/auth.js";
import type { AuthUser } from "../models/types.js";
import { realtime } from "../realtime/socket.js";
import { getLeadForUser, logActivity, syncNextFollowUp } from "../services/lead.service.js";
import { notify } from "../services/notification.service.js";
import { endOfDay, startOfDay } from "../utils/dates.js";
import { ApiError } from "../utils/errors.js";
import { skipTake } from "../utils/pagination.js";
import { created, ok, paginationMeta } from "../utils/response.js";

const FU_TYPE_LABEL: Record<string, string> = { CALL: "Call", WHATSAPP: "WhatsApp", EMAIL: "Email", MEETING: "Meeting", VIDEO_CALL: "Video call", OTHER: "Follow-up" };

export function followUpScope(user: AuthUser): Prisma.FollowUpWhereInput {
  const base: Prisma.FollowUpWhereInput = { lead: { deletedAt: null } };
  if (can(user, "leads.read.all")) return base;
  return { ...base, OR: [{ assignedToId: user.id }, { lead: { ownerId: user.id, deletedAt: null } }] };
}

const include = {
  assignedTo: { select: { id: true, name: true } },
  createdBy: { select: { id: true, name: true } },
  lead: { select: { id: true, code: true, status: true, patient: { select: { id: true, fullName: true, country: true, phone: true, email: true } }, treatment: { select: { name: true } } } },
} satisfies Prisma.FollowUpInclude;

function bucketWhere(bucket: string): Prisma.FollowUpWhereInput {
  const now = new Date();
  switch (bucket) {
    case "today": return { status: "PENDING", dueAt: { gte: startOfDay(), lt: endOfDay() } };
    case "upcoming": return { status: "PENDING", dueAt: { gte: endOfDay() } };
    case "overdue": return { status: "PENDING", dueAt: { lt: now } };
    case "completed": return { status: "COMPLETED" };
    case "cancelled": return { status: "CANCELLED" };
    case "pending": return { status: "PENDING" };
    default: return {};
  }
}

async function getFollowUp(user: AuthUser, id: string) {
  const fu = await prisma.followUp.findFirst({ where: { id, ...followUpScope(user) }, include });
  if (!fu) throw ApiError.notFound("Follow-up");
  return fu;
}

export async function list(req: Request, res: Response) {
  const q = res.locals.query;
  const and: Prisma.FollowUpWhereInput[] = [followUpScope(req.user!), bucketWhere(q.bucket)];
  if (q.assignedToId) and.push({ assignedToId: q.assignedToId === "me" ? req.user!.id : q.assignedToId });
  if (q.leadId) and.push({ leadId: q.leadId });
  if (q.type) and.push({ type: q.type });
  if (q.search) and.push({ OR: [{ lead: { patient: { fullName: { contains: q.search, mode: "insensitive" } } } }, { lead: { code: { contains: q.search, mode: "insensitive" } } }, { notes: { contains: q.search, mode: "insensitive" } }] });
  const where = { AND: and };
  const orderBy: Prisma.FollowUpOrderByWithRelationInput = q.bucket === "completed" ? { completedAt: "desc" } : { dueAt: "asc" };
  const [total, rows] = await Promise.all([prisma.followUp.count({ where }), prisma.followUp.findMany({ where, include, orderBy, ...skipTake(q.page, q.pageSize) })]);
  ok(res, rows, paginationMeta(q.page, q.pageSize, total));
}

export async function counts(req: Request, res: Response) {
  const scope = followUpScope(req.user!);
  const mine = req.query.assignedToId === "me" ? { assignedToId: req.user!.id } : {};
  const c = async (b: string) => prisma.followUp.count({ where: { AND: [scope, mine, bucketWhere(b)] } });
  const [today, upcoming, overdue, completed] = await Promise.all([c("today"), c("upcoming"), c("overdue"), c("completed")]);
  ok(res, { today, upcoming, overdue, completed });
}

export async function create(req: Request, res: Response) {
  const b = res.locals.body;
  const lead = await getLeadForUser(req.user!, b.leadId);
  const assignedToId = b.assignedToId === undefined ? lead.ownerId ?? req.user!.id : b.assignedToId;
  if (assignedToId && assignedToId !== req.user!.id && !can(req.user, "leads.assign") && assignedToId !== lead.ownerId) throw ApiError.forbidden("You can only schedule follow-ups for yourself");
  const fu = await prisma.$transaction(async (tx) => {
    const row = await tx.followUp.create({ data: { leadId: lead.id, dueAt: b.dueAt, type: b.type, notes: b.notes, assignedToId, createdById: req.user!.id }, include });
    await logActivity(tx, lead.id, req.user!.id, "FOLLOWUP_SCHEDULED", `${FU_TYPE_LABEL[b.type]} follow-up scheduled for ${b.dueAt.toISOString()}`, { metadata: { followUpId: row.id, dueAt: b.dueAt } });
    await syncNextFollowUp(tx, lead.id);
    return row;
  });
  if (assignedToId && assignedToId !== req.user!.id) await notify(assignedToId, { type: "followup.assigned", title: "Follow-up assigned to you", body: `${fu.lead.patient.fullName} – ${FU_TYPE_LABEL[fu.type]}`, link: "/follow-ups" });
  realtime.leadEvent("lead:updated", lead);
  created(res, fu);
}

export async function update(req: Request, res: Response) {
  const fu = await getFollowUp(req.user!, req.params.id as string);
  if (fu.status !== "PENDING") throw ApiError.badRequest("Only pending follow-ups can be changed");
  const b = res.locals.body;
  const rescheduled = b.dueAt && b.dueAt.getTime() !== fu.dueAt.getTime();
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.followUp.update({
      where: { id: fu.id },
      data: { ...b, ...(rescheduled ? { rescheduleCount: { increment: 1 }, reminderSentAt: null } : {}) },
      include,
    });
    if (rescheduled) await logActivity(tx, fu.leadId, req.user!.id, "FOLLOWUP_RESCHEDULED", `Follow-up rescheduled from ${fu.dueAt.toISOString()} to ${b.dueAt.toISOString()}`, { metadata: { followUpId: fu.id, from: fu.dueAt, to: b.dueAt } });
    await syncNextFollowUp(tx, fu.leadId);
    return row;
  });
  ok(res, updated);
}

export async function complete(req: Request, res: Response) {
  const fu = await getFollowUp(req.user!, req.params.id as string);
  if (fu.status !== "PENDING") throw ApiError.badRequest("This follow-up is already closed");
  const { outcome, next } = res.locals.body;
  const result = await prisma.$transaction(async (tx) => {
    const row = await tx.followUp.update({ where: { id: fu.id }, data: { status: "COMPLETED", completedAt: new Date(), outcome }, include });
    await logActivity(tx, fu.leadId, req.user!.id, "FOLLOWUP_COMPLETED", `${FU_TYPE_LABEL[fu.type]} follow-up completed${outcome ? `: ${outcome}` : ""}`, { metadata: { followUpId: fu.id } });
    if (next) {
      await tx.followUp.create({ data: { leadId: fu.leadId, dueAt: next.dueAt, type: next.type, notes: next.notes, assignedToId: fu.assignedToId, createdById: req.user!.id } });
      await logActivity(tx, fu.leadId, req.user!.id, "FOLLOWUP_SCHEDULED", `Next ${FU_TYPE_LABEL[next.type]} follow-up scheduled for ${next.dueAt.toISOString()}`);
    }
    await syncNextFollowUp(tx, fu.leadId);
    return row;
  });
  realtime.leadEvent("lead:updated", { id: fu.leadId, ownerId: null });
  ok(res, result);
}

export async function cancel(req: Request, res: Response) {
  const fu = await getFollowUp(req.user!, req.params.id as string);
  if (fu.status !== "PENDING") throw ApiError.badRequest("This follow-up is already closed");
  const row = await prisma.$transaction(async (tx) => {
    const r = await tx.followUp.update({ where: { id: fu.id }, data: { status: "CANCELLED" }, include });
    await syncNextFollowUp(tx, fu.leadId);
    return r;
  });
  ok(res, row);
}
