import { Prisma, type Channel, type LeadStatus } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { can } from "../middleware/auth.js";
import type { AuthUser } from "../models/types.js";
import { ApiError } from "../utils/errors.js";
import { normalizeEmail, normalizePhone } from "../utils/phone.js";
import { nextCode } from "../utils/sequence.js";
import { endOfDay, parseRange, startOfDay } from "../utils/dates.js";
import { realtime } from "../realtime/socket.js";
import { notify } from "./notification.service.js";
import { emitAutomationEvent } from "./automation/events.js";
import type { ListLeadsQuery } from "../validators/lead.validators.js";
import type { z } from "zod";
import type { createLeadSchema, patientInput, updateLeadSchema } from "../validators/lead.validators.js";

export const STATUS_ORDER: LeadStatus[] = [
  "NEW_LEAD", "CONTACTED", "REPORTS_PENDING", "REPORTS_RECEIVED", "TP_PENDING", "TP_SHARED",
  "VIL_PENDING", "VIL_SHARED", "ARRIVAL", "TREATMENT_IN_PROGRESS", "TREATMENT_DONE",
];
export const CLOSED_LOST: LeadStatus[] = ["DROPPED", "INVALID"];
export const CONVERTED: LeadStatus[] = ["ARRIVAL", "TREATMENT_IN_PROGRESS", "TREATMENT_DONE"];
/** Not lost, but not being worked: excluded from the open pipeline. A reply reopens DORMANT and DEAD leads. */
export const INACTIVE: LeadStatus[] = ["DORMANT", "DEAD", "OPTED_OUT"];

export const STATUS_LABEL: Record<LeadStatus, string> = {
  NEW_LEAD: "New Lead", CONTACTED: "Contacted", REPORTS_PENDING: "Reports Pending", REPORTS_RECEIVED: "Reports Received",
  TP_PENDING: "TP Pending", TP_SHARED: "TP Shared", VIL_PENDING: "VIL Pending", VIL_SHARED: "VIL Shared",
  ARRIVAL: "Arrival", TREATMENT_IN_PROGRESS: "Treatment in Progress", TREATMENT_DONE: "Treatment Done",
  DROPPED: "Dropped", INVALID: "Invalid", DORMANT: "Dormant", DEAD: "Dead", OPTED_OUT: "Opted Out",
};

type Tx = Prisma.TransactionClient;

/** Restricts lead queries to what the user may see. */
export function leadScope(user: AuthUser): Prisma.LeadWhereInput {
  if (can(user, "leads.read.all")) return { deletedAt: null };
  return { deletedAt: null, ownerId: user.id };
}

export const leadInclude = {
  patient: true,
  owner: { select: { id: true, name: true, email: true } },
  source: { select: { id: true, name: true, channel: true } },
  campaign: { select: { id: true, name: true } },
  treatment: { select: { id: true, name: true, category: true } },
  hospital: { select: { id: true, name: true, city: true } },
} satisfies Prisma.LeadInclude;

export async function getLeadForUser(user: AuthUser, id: string, tx: Tx | typeof prisma = prisma) {
  const lead = await tx.lead.findFirst({ where: { id, ...leadScope(user) }, include: leadInclude });
  if (!lead) throw ApiError.notFound("Lead");
  return lead;
}

export function buildLeadWhere(user: AuthUser, q: Partial<ListLeadsQuery>, opts: { ignoreStatus?: boolean } = {}): Prisma.LeadWhereInput {
  const and: Prisma.LeadWhereInput[] = [leadScope(user)];
  if (q.status?.length && !opts.ignoreStatus) and.push({ status: { in: q.status } });
  if (q.channel?.length) and.push({ channel: { in: q.channel } });
  if (q.sourceId) and.push({ sourceId: q.sourceId });
  if (q.ownerId) and.push({ ownerId: q.ownerId === "unassigned" ? null : q.ownerId });
  if (q.treatmentId) and.push({ treatmentId: q.treatmentId });
  if (q.hospitalId) and.push({ hospitalId: q.hospitalId });
  if (q.category) and.push({ treatment: { category: q.category } });
  if (q.campaignId) and.push({ campaignId: q.campaignId });
  if (q.country) and.push({ patient: { country: { equals: q.country, mode: "insensitive" } } });
  if (q.starred) and.push({ isStarred: true });
  if (q.from || q.to) {
    const { start, end } = parseRange(q.from, q.to);
    and.push({ createdAt: { gte: start, lt: end } });
  }
  if (q.followUp) {
    const now = new Date();
    if (q.followUp === "overdue") and.push({ nextFollowUpAt: { lt: now } });
    if (q.followUp === "today") and.push({ nextFollowUpAt: { gte: startOfDay(), lt: endOfDay() } });
    if (q.followUp === "upcoming") and.push({ nextFollowUpAt: { gte: now } });
    if (q.followUp === "none") and.push({ nextFollowUpAt: null });
  }
  if (q.search) {
    const s = q.search.trim();
    const digits = s.replace(/[^\d]/g, "");
    and.push({
      OR: [
        { code: { contains: s, mode: "insensitive" } },
        { patient: { fullName: { contains: s, mode: "insensitive" } } },
        { patient: { email: { contains: s, mode: "insensitive" } } },
        { patient: { code: { contains: s, mode: "insensitive" } } },
        ...(digits.length >= 4 ? [{ patient: { phone: { contains: digits } } }] : []),
      ],
    });
  }
  return { AND: and };
}

export function leadOrderBy(q: Pick<ListLeadsQuery, "sortBy" | "sortDir">): Prisma.LeadOrderByWithRelationInput[] {
  const dir = q.sortDir;
  switch (q.sortBy) {
    case "patientName": return [{ patient: { fullName: dir } }];
    case "country": return [{ patient: { country: dir } }];
    case "nextFollowUpAt": return [{ nextFollowUpAt: { sort: dir, nulls: "last" } }];
    case "estimatedValueInr": return [{ estimatedValueInr: { sort: dir, nulls: "last" } }];
    default: return [{ [q.sortBy]: dir }, { id: "desc" }];
  }
}

// ───────────────────────── Patients (dedupe) ─────────────────────────

type PatientInput = z.infer<typeof patientInput>;

/** Finds an existing patient by phone / email, or returns null. */
export async function findDuplicatePatient(tx: Tx | typeof prisma, p: { phone?: string | null; email?: string | null; whatsappNumber?: string | null }, excludeId?: string) {
  const phone = normalizePhone(p.phone) ?? normalizePhone(p.whatsappNumber);
  const email = normalizeEmail(p.email);
  const OR: Prisma.PatientWhereInput[] = [];
  if (phone) OR.push({ phone }, { whatsappNumber: phone });
  if (email) OR.push({ email });
  if (!OR.length) return null;
  return tx.patient.findFirst({ where: { OR, ...(excludeId ? { id: { not: excludeId } } : {}) } });
}

export function patientData(p: Partial<PatientInput>) {
  const data: Prisma.PatientUncheckedCreateInput | Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) if (v !== undefined) (data as Record<string, unknown>)[k] = v;
  if ("phone" in p) {
    if (p.phone && !normalizePhone(p.phone)) throw ApiError.badRequest("Phone number is invalid – include the country code, e.g. +258 84 123 4567");
    data.phone = normalizePhone(p.phone);
  }
  if ("whatsappNumber" in p) data.whatsappNumber = normalizePhone(p.whatsappNumber);
  if ("email" in p) data.email = normalizeEmail(p.email);
  if ("instagramHandle" in p && p.instagramHandle) data.instagramHandle = p.instagramHandle.replace(/^@/, "");
  return data;
}

// ───────────────────────── Activities ─────────────────────────

export async function logActivity(tx: Tx | typeof prisma, leadId: string, userId: string | null | undefined, type: Prisma.LeadActivityUncheckedCreateInput["type"], description: string, extra: Partial<Prisma.LeadActivityUncheckedCreateInput> = {}) {
  await tx.leadActivity.create({ data: { leadId, userId: userId ?? null, type, description, ...extra } });
  await tx.lead.update({ where: { id: leadId }, data: { lastActivityAt: new Date() } });
}

/** Recomputes Lead.nextFollowUpAt from its earliest pending follow-up. */
export async function syncNextFollowUp(tx: Tx | typeof prisma, leadId: string) {
  const next = await tx.followUp.findFirst({ where: { leadId, status: "PENDING" }, orderBy: { dueAt: "asc" }, select: { dueAt: true } });
  await tx.lead.update({ where: { id: leadId }, data: { nextFollowUpAt: next?.dueAt ?? null } });
}

// ───────────────────────── Create / update ─────────────────────────

async function resolveChannel(tx: Tx | typeof prisma, sourceId?: string | null, channel?: Channel) {
  if (sourceId) {
    const src = await tx.leadSource.findUnique({ where: { id: sourceId } });
    if (!src) throw ApiError.badRequest("Unknown lead source");
    return { sourceId: src.id, channel: src.channel };
  }
  if (!channel) throw ApiError.badRequest("Lead source is required");
  const src = await tx.leadSource.findFirst({ where: { channel, isActive: true }, orderBy: { createdAt: "asc" } });
  return { sourceId: src?.id ?? null, channel };
}

/** suppressAutomation: imported or historical leads never get a welcome message or other automations. */
export async function createLead(user: AuthUser | null, input: z.infer<typeof createLeadSchema> & { isDemo?: boolean; externalRef?: string; suppressAutomation?: boolean }) {
  if (input.ownerId && user && !can(user, "leads.assign") && input.ownerId !== user.id) {
    throw ApiError.forbidden("You can only assign new leads to yourself");
  }
  const result = await prisma.$transaction(async (tx) => {
    let patientId = input.patientId;
    let reusedPatient = false;
    if (!patientId && input.patient) {
      const existing = await findDuplicatePatient(tx, input.patient);
      if (existing) {
        patientId = existing.id;
        reusedPatient = true;
      } else {
        const patient = await tx.patient.create({
          data: { ...(patientData(input.patient) as Prisma.PatientUncheckedCreateInput), fullName: input.patient.fullName, code: await nextCode(tx, "patient"), createdById: user?.id, isDemo: input.isDemo ?? false },
        });
        patientId = patient.id;
      }
    } else if (patientId) {
      const exists = await tx.patient.findUnique({ where: { id: patientId }, select: { id: true } });
      if (!exists) throw ApiError.badRequest("Patient not found");
    }

    if (reusedPatient && !input.allowDuplicate) {
      const open = await tx.lead.findFirst({
        where: { patientId, deletedAt: null, status: { notIn: [...CLOSED_LOST, "TREATMENT_DONE"] }, ...(input.treatmentId ? { treatmentId: input.treatmentId } : {}) },
        select: { id: true, code: true },
      });
      if (open) throw ApiError.conflict(`This patient already has an open lead (${open.code}). Open that lead instead, or confirm to create another.`, { leadId: open.id, code: open.code });
    }

    const { sourceId, channel } = await resolveChannel(tx, input.sourceId, input.channel);
    if (input.hospitalId) {
      const hospital = await tx.hospital.findFirst({ where: { id: input.hospitalId, status: "ACTIVE" }, select: { id: true } });
      if (!hospital) throw ApiError.badRequest("Selected hospital is unavailable");
    }
    const ownerId = input.ownerId === undefined ? (user && !can(user, "leads.read.all") ? user.id : null) : input.ownerId;
    const status = input.status ?? "NEW_LEAD";
    const aiDefaults = await tx.aiSettings.findUnique({ where: { id: "default" }, select: { defaultLeadAiMode: true } });
    const lead = await tx.lead.create({
      data: {
        code: await nextCode(tx, "lead"),
        patientId: patientId!,
        channel,
        sourceId,
        campaignId: input.campaignId || null,
        treatmentId: input.treatmentId || null,
        hospitalId: input.hospitalId || null,
        ownerId,
        createdById: user?.id,
        status,
        priority: input.priority ?? "MEDIUM",
        estimatedValueInr: input.estimatedValueInr ?? null,
        enquiry: input.enquiry,
        notes: input.notes,
        isDemo: input.isDemo ?? false,
        externalRef: input.externalRef,
        aiMode: aiDefaults?.defaultLeadAiMode ?? "DRAFT",
      },
    });
    await logActivity(tx, lead.id, user?.id, "CREATED", reusedPatient ? "Lead created for existing patient" : "Lead created", { toStatus: status, metadata: { channel } });
    if (input.nextFollowUpAt) {
      await tx.followUp.create({ data: { leadId: lead.id, assignedToId: ownerId, createdById: user?.id, dueAt: input.nextFollowUpAt, type: "CALL", notes: "Initial follow-up" } });
      await syncNextFollowUp(tx, lead.id);
    }
    return tx.lead.findUniqueOrThrow({ where: { id: lead.id }, include: leadInclude });
  });

  realtime.leadEvent("lead:created", result, { code: result.code });
  if (!input.suppressAutomation && !result.isDemo) {
    emitAutomationEvent("LEAD_CREATED", { leadId: result.id, patientId: result.patientId, entityType: "Lead", entityId: result.id, eventId: `created:${result.id}` });
  }
  if (result.ownerId && result.ownerId !== user?.id) {
    await notify(result.ownerId, { type: "lead.assigned", title: "New lead assigned", body: `${result.patient.fullName} (${result.code})`, link: `/leads/${result.id}` });
  }
  return result;
}

export async function updateLead(user: AuthUser, id: string, input: z.infer<typeof updateLeadSchema>) {
  const current = await getLeadForUser(user, id);
  const updated = await prisma.$transaction(async (tx) => {
    if (input.patient && Object.keys(input.patient).length) {
      const pd = patientData(input.patient);
      const dupe = await findDuplicatePatient(tx, { phone: pd.phone as string | null, email: pd.email as string | null }, current.patientId);
      if (dupe) throw ApiError.conflict(`Another patient (${dupe.code} – ${dupe.fullName}) already uses this phone or email`);
      await tx.patient.update({ where: { id: current.patientId }, data: pd });
    }
    const data: Prisma.LeadUncheckedUpdateInput = {};
    let assignedHospitalName: string | undefined;
    if (input.hospitalId !== undefined) {
      if (input.hospitalId) {
        const hospital = await tx.hospital.findFirst({
          where: { id: input.hospitalId, ...(input.hospitalId === current.hospitalId ? {} : { status: "ACTIVE" }) },
          select: { id: true, name: true },
        });
        if (!hospital) throw ApiError.badRequest("Selected hospital is unavailable");
        assignedHospitalName = hospital.name;
      }
      data.hospitalId = input.hospitalId;
    }
    if (input.sourceId !== undefined || input.channel) {
      const r = await resolveChannel(tx, input.sourceId, input.channel ?? current.channel);
      data.sourceId = r.sourceId;
      data.channel = r.channel;
    }
    for (const k of ["campaignId", "treatmentId", "priority", "estimatedValueInr", "enquiry", "notes", "lostReason", "isStarred"] as const) {
      if (input[k] !== undefined) (data as Record<string, unknown>)[k] = input[k];
    }
    await tx.lead.update({ where: { id }, data });
    const changed = Object.keys(input).filter((k) => k !== "isStarred" && k !== "hospitalId");
    const descriptions = [
      input.hospitalId === undefined ? undefined : assignedHospitalName ? `Assigned hospital: ${assignedHospitalName}` : "Removed assigned hospital",
      changed.length ? `Updated ${changed.join(", ")}` : undefined,
    ].filter(Boolean);
    if (descriptions.length) {
      await logActivity(tx, id, user.id, "UPDATED", descriptions.join("; "), {
        ...(input.hospitalId !== undefined ? { metadata: { hospitalId: input.hospitalId, hospitalName: assignedHospitalName ?? null } } : {}),
      });
    }
    return tx.lead.findUniqueOrThrow({ where: { id }, include: leadInclude });
  });
  realtime.leadEvent("lead:updated", updated);
  return updated;
}

export async function changeStatus(user: AuthUser, id: string, status: LeadStatus, note?: string, lostReason?: string) {
  const lead = await getLeadForUser(user, id);
  if (lead.status === status) return lead;
  if (status === "DROPPED" && !lostReason && !note) throw ApiError.badRequest("Please give a reason for dropping this lead");
  const updated = await prisma.$transaction(async (tx) => {
    const now = new Date();
    await tx.lead.update({
      where: { id },
      data: {
        status,
        statusChangedAt: now,
        ...(lead.firstResponseAt || status === "NEW_LEAD" || CLOSED_LOST.includes(status) ? {} : { firstResponseAt: now }),
        ...(CONVERTED.includes(status) && !lead.convertedAt ? { convertedAt: now } : {}),
        ...(lostReason ? { lostReason } : {}),
      },
    });
    await logActivity(tx, id, user.id, "STATUS_CHANGED", `Status changed from ${STATUS_LABEL[lead.status]} to ${STATUS_LABEL[status]}${note ? ` – ${note}` : ""}`, {
      fromStatus: lead.status, toStatus: status, metadata: lostReason ? { lostReason } : undefined,
    });
    // Moving into Arrival creates the arrival record coordinators work from.
    if (status === "ARRIVAL" || status === "TREATMENT_IN_PROGRESS") {
      const existing = await tx.patientArrival.findUnique({ where: { leadId: id } });
      if (!existing) {
        await tx.patientArrival.create({ data: { leadId: id, patientId: lead.patientId, expectedArrivalDate: now, status: status === "ARRIVAL" ? "ARRIVED" : "IN_TREATMENT", arrivedAt: now } });
      }
    }
    if (CLOSED_LOST.includes(status)) {
      await tx.followUp.updateMany({ where: { leadId: id, status: "PENDING" }, data: { status: "CANCELLED" } });
      await tx.lead.update({ where: { id }, data: { nextFollowUpAt: null } });
    }
    return tx.lead.findUniqueOrThrow({ where: { id }, include: leadInclude });
  });
  realtime.leadEvent("lead:status", updated, { from: lead.status, to: status });
  emitAutomationEvent("LEAD_STATUS_CHANGED", { leadId: id, patientId: updated.patientId, entityType: "Lead", entityId: id, eventId: `status:${status}:${updated.statusChangedAt.getTime()}`, data: { from: lead.status, to: status } });
  return updated;
}

/** Advances a lead to `target` only if it is currently earlier in the journey. */
export async function advanceStatusIfBehind(user: AuthUser, leadId: string, target: LeadStatus, reason: string) {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, select: { status: true } });
  if (!lead || CLOSED_LOST.includes(lead.status) || lead.status === "OPTED_OUT") return;
  if (STATUS_ORDER.indexOf(lead.status) < STATUS_ORDER.indexOf(target)) await changeStatus(user, leadId, target, reason);
}

export async function assignLead(user: AuthUser, id: string, ownerId: string | null) {
  const lead = await getLeadForUser(user, id);
  let ownerName = "Unassigned";
  if (ownerId) {
    const owner = await prisma.user.findFirst({ where: { id: ownerId, isActive: true } });
    if (!owner) throw ApiError.badRequest("Selected employee does not exist or is inactive");
    ownerName = owner.name;
  }
  const updated = await prisma.$transaction(async (tx) => {
    await tx.lead.update({ where: { id }, data: { ownerId } });
    // Pending follow-ups move with the lead.
    await tx.followUp.updateMany({ where: { leadId: id, status: "PENDING", assignedToId: lead.ownerId }, data: { assignedToId: ownerId } });
    await logActivity(tx, id, user.id, "ASSIGNED", `Assigned to ${ownerName}`, { metadata: { from: lead.ownerId, to: ownerId } });
    return tx.lead.findUniqueOrThrow({ where: { id }, include: leadInclude });
  });
  realtime.leadEvent("lead:assigned", updated, { previousOwnerId: lead.ownerId });
  if (lead.ownerId && lead.ownerId !== ownerId) realtime.toUser(lead.ownerId, "lead:assigned", { id, removed: true });
  if (ownerId && ownerId !== user.id) {
    await notify(ownerId, { type: "lead.assigned", title: "Lead assigned to you", body: `${updated.patient.fullName} (${updated.code}) by ${user.name}`, link: `/leads/${id}` });
  }
  return updated;
}

export async function softDeleteLead(user: AuthUser, id: string) {
  const lead = await getLeadForUser(user, id);
  await prisma.$transaction([
    prisma.lead.update({ where: { id }, data: { deletedAt: new Date() } }),
    prisma.followUp.updateMany({ where: { leadId: id, status: "PENDING" }, data: { status: "CANCELLED" } }),
  ]);
  realtime.leadEvent("lead:deleted", lead);
  return lead;
}
