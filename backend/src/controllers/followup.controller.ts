import type { Request, Response } from "express";
import type { Channel, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { can } from "../middleware/auth.js";
import type { AuthUser } from "../models/types.js";
import { realtime } from "../realtime/socket.js";
import { getLeadForUser, logActivity, syncNextFollowUp } from "../services/lead.service.js";
import { sendFollowUpMessage } from "../services/followup-message.service.js";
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
  lead: { select: { id: true, code: true, status: true, patientId: true, patient: { select: { id: true, fullName: true, country: true, phone: true, whatsappNumber: true, email: true } }, treatment: { select: { name: true } } } },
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

const CHANNEL_LABEL: Record<string, string> = { WHATSAPP: "WhatsApp", GMAIL: "Email", INSTAGRAM: "Instagram", FACEBOOK: "Facebook" };

/** Fails early (at scheduling time) when the patient cannot be reached on the chosen channel. */
async function assertReachable(lead: { id: string; patientId: string; patient: { fullName: string; email: string | null; phone: string | null; whatsappNumber: string | null } }, channel: Channel) {
  const p = lead.patient;
  if (channel === "WHATSAPP" && !(p.whatsappNumber ?? p.phone)) throw ApiError.badRequest(`${p.fullName} has no phone / WhatsApp number. Add one to the patient first.`);
  if (channel === "GMAIL" && !p.email) throw ApiError.badRequest(`${p.fullName} has no email address. Add one to the patient first.`);
  if (channel === "INSTAGRAM" || channel === "FACEBOOK") {
    const conv = await prisma.conversation.findFirst({ where: { channel, OR: [{ leadId: lead.id }, { patientId: lead.patientId }] }, select: { id: true } });
    if (!conv) throw ApiError.badRequest(`${p.fullName} has not messaged you on ${CHANNEL_LABEL[channel]} yet, so messages cannot be sent there. Use WhatsApp or Email.`);
  }
}

export async function create(req: Request, res: Response) {
  const b = res.locals.body;
  const lead = await getLeadForUser(req.user!, b.leadId);
  const assignedToId = b.assignedToId === undefined ? lead.ownerId ?? req.user!.id : b.assignedToId;
  if (assignedToId && assignedToId !== req.user!.id && !can(req.user, "leads.assign") && assignedToId !== lead.ownerId) throw ApiError.forbidden("You can only schedule follow-ups for yourself");
  if (b.autoSend) await assertReachable(lead, b.sendChannel);

  const entries: { dueAt: Date; message?: string }[] = b.schedule?.length ? b.schedule : [{ dueAt: b.dueAt }];
  const rows = await prisma.$transaction(async (tx) => {
    const out = [];
    for (const e of [...entries].sort((x, y) => x.dueAt.getTime() - y.dueAt.getTime())) {
      const message = b.autoSend ? (e.message?.trim() || b.message?.trim()) : (e.message?.trim() || b.message?.trim() || undefined);
      const row = await tx.followUp.create({
        data: {
          leadId: lead.id, dueAt: e.dueAt, type: b.type, notes: b.notes, assignedToId, createdById: req.user!.id,
          autoSend: !!b.autoSend, sendChannel: b.autoSend ? b.sendChannel : b.sendChannel ?? null, message: message ?? null,
        },
        include,
      });
      const what = b.autoSend ? `Automatic ${CHANNEL_LABEL[b.sendChannel]} message` : `${FU_TYPE_LABEL[b.type]} follow-up`;
      await logActivity(tx, lead.id, req.user!.id, "FOLLOWUP_SCHEDULED", `${what} scheduled for ${e.dueAt.toISOString()}`, { metadata: { followUpId: row.id, dueAt: e.dueAt, autoSend: !!b.autoSend } });
      out.push(row);
    }
    await syncNextFollowUp(tx, lead.id);
    return out;
  });
  const fu = rows[0];
  if (assignedToId && assignedToId !== req.user!.id) {
    await notify(assignedToId, { type: "followup.assigned", title: rows.length > 1 ? `${rows.length} follow-ups assigned to you` : "Follow-up assigned to you", body: `${fu.lead.patient.fullName} – ${FU_TYPE_LABEL[fu.type]}`, link: "/follow-ups" });
  }
  realtime.leadEvent("lead:updated", lead);
  // Single date → the follow-up; several dates → the list (in date order).
  created(res, b.schedule?.length ? rows : fu);
}

export async function update(req: Request, res: Response) {
  const fu = await getFollowUp(req.user!, req.params.id as string);
  if (fu.status !== "PENDING") throw ApiError.badRequest("Only pending follow-ups can be changed");
  const b = res.locals.body;
  const rescheduled = b.dueAt && b.dueAt.getTime() !== fu.dueAt.getTime();
  const autoSend = b.autoSend ?? fu.autoSend;
  const sendChannel = b.sendChannel === undefined ? fu.sendChannel : b.sendChannel;
  const message = b.message === undefined ? fu.message : b.message;
  if (autoSend && !sendChannel) throw ApiError.badRequest("Choose the channel to send the message through");
  if (autoSend && !message?.trim()) throw ApiError.badRequest("Write the message to send");
  if (autoSend && (b.sendChannel !== undefined || b.autoSend)) await assertReachable(fu.lead, sendChannel!);
  // Any change to an automatic message gives it a fresh set of send attempts.
  const autoChanged = rescheduled || b.autoSend !== undefined || b.sendChannel !== undefined || b.message !== undefined;
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.followUp.update({
      where: { id: fu.id },
      data: { ...b, ...(rescheduled ? { rescheduleCount: { increment: 1 }, reminderSentAt: null } : {}), ...(autoChanged ? { autoSendAttempts: 0, autoSendError: null } : {}) },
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

/** Sends a follow-up's message right away (instead of waiting for its time). */
export async function sendNow(req: Request, res: Response) {
  const fu = await getFollowUp(req.user!, req.params.id as string);
  if (fu.status !== "PENDING") throw ApiError.badRequest("This follow-up is already closed");
  if (!fu.sendChannel || !fu.message?.trim()) throw ApiError.badRequest("Add a message and channel to this follow-up first");
  const r = await sendFollowUpMessage(fu.id, req.user!.id);
  if (!r.ok) throw new ApiError(502, r.error, "SEND_FAILED");
  ok(res, await getFollowUp(req.user!, fu.id));
}
