import type { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { can } from "../middleware/auth.js";
import { audit } from "../services/audit.service.js";
import { advanceStatusIfBehind, getLeadForUser, logActivity } from "../services/lead.service.js";
import { notify } from "../services/notification.service.js";
import { emitAutomationEvent } from "../services/automation/events.js";
import { arrivalEventsFor } from "../services/automation/workflows/care.js";
import { presentPlan } from "../services/automation/workflows/sales.js";
import { parseRange } from "../utils/dates.js";
import { ApiError } from "../utils/errors.js";
import { skipTake } from "../utils/pagination.js";
import { created, ok, paginationMeta } from "../utils/response.js";
import { nullableDate, nullableString, optionalString } from "../validators/common.js";

const arrivalStatus = z.enum(["EXPECTED", "CONFIRMED", "ARRIVED", "ADMITTED", "IN_TREATMENT", "DISCHARGED", "DEPARTED", "CANCELLED"]);
const fields = {
  hospitalId: nullableString, coordinatorId: nullableString, status: arrivalStatus.optional(),
  expectedArrivalDate: z.coerce.date().optional(), arrivedAt: nullableDate, flightDetails: nullableString,
  pickupArranged: z.boolean().optional(), accommodation: nullableString, attendants: z.coerce.number().int().min(0).max(10).optional(),
  admissionDate: nullableDate, treatmentProgress: z.coerce.number().int().min(0).max(100).optional(), departureDate: nullableDate, notes: nullableString,
  // Pickup details: sent to the patient the day before only when all of them are filled in.
  pickupDriverName: nullableString, pickupDriverPhone: nullableString, pickupVehicleNumber: nullableString, pickupPoint: nullableString,
  pickupTime: nullableDate, flightNumber: nullableString, dischargedAt: nullableDate,
};
export const createArrivalSchema = z.object({ leadId: z.string().min(1), ...fields, expectedArrivalDate: z.coerce.date({ invalid_type_error: "Expected arrival date is required" }) });
export const updateArrivalSchema = z.object(fields);
export const listArrivalsSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  status: z.string().optional(), // comma list
  search: optionalString, from: optionalString, to: optionalString, coordinatorId: optionalString, hospitalId: optionalString,
});

const include = {
  patient: { select: { id: true, code: true, fullName: true, country: true, phone: true } },
  lead: { select: { id: true, code: true, status: true, treatment: { select: { name: true } } } },
  hospital: { select: { id: true, name: true, city: true } },
  coordinator: { select: { id: true, name: true } },
} satisfies Prisma.PatientArrivalInclude;

function arrivalScope(req: Request): Prisma.PatientArrivalWhereInput {
  const u = req.user!;
  if (can(u, "leads.read.all")) return { lead: { deletedAt: null } };
  return { lead: { deletedAt: null }, OR: [{ coordinatorId: u.id }, { lead: { ownerId: u.id } }] };
}

export async function list(req: Request, res: Response) {
  const q = res.locals.query;
  const and: Prisma.PatientArrivalWhereInput[] = [arrivalScope(req)];
  if (q.status) and.push({ status: { in: q.status.split(",") } });
  if (q.coordinatorId) and.push({ coordinatorId: q.coordinatorId === "me" ? req.user!.id : q.coordinatorId });
  if (q.hospitalId) and.push({ hospitalId: q.hospitalId });
  if (q.from || q.to) { const { start, end } = parseRange(q.from, q.to); and.push({ expectedArrivalDate: { gte: start, lt: end } }); }
  if (q.search) and.push({ OR: [{ patient: { fullName: { contains: q.search, mode: "insensitive" } } }, { lead: { code: { contains: q.search, mode: "insensitive" } } }, { flightDetails: { contains: q.search, mode: "insensitive" } }] });
  const where = { AND: and };
  const [total, rows, grouped] = await Promise.all([
    prisma.patientArrival.count({ where }),
    prisma.patientArrival.findMany({ where, include, orderBy: { expectedArrivalDate: "asc" }, ...skipTake(q.page, q.pageSize) }),
    prisma.patientArrival.groupBy({ by: ["status"], where: arrivalScope(req), _count: { _all: true } }),
  ]);
  ok(res, rows, { ...paginationMeta(q.page, q.pageSize, total), counts: Object.fromEntries(grouped.map((g) => [g.status, g._count._all])) });
}

export async function create(req: Request, res: Response) {
  const { leadId, ...data } = res.locals.body;
  const lead = await getLeadForUser(req.user!, leadId);
  if (await prisma.patientArrival.findUnique({ where: { leadId } })) throw ApiError.conflict("This lead already has an arrival record");
  const row = await prisma.patientArrival.create({ data: { ...data, leadId, patientId: lead.patientId }, include });
  await logActivity(prisma, leadId, req.user!.id, "ARRIVAL", `Arrival planned for ${data.expectedArrivalDate.toISOString().slice(0, 10)}`);
  if (data.coordinatorId) await notify(data.coordinatorId, { type: "arrival.assigned", title: "Patient arrival assigned", body: `${lead.patient.fullName} – ${data.expectedArrivalDate.toISOString().slice(0, 10)}`, link: "/arrivals" });
  arrivalEventsFor(null, row, emitAutomationEvent);
  await audit(req, "arrival.create", "PatientArrival", row.id);
  created(res, row);
}

export async function update(req: Request, res: Response) {
  const existing = await prisma.patientArrival.findFirst({ where: { id: req.params.id as string, ...arrivalScope(req) } });
  if (!existing) throw ApiError.notFound("Arrival");
  const data = { ...res.locals.body };
  if (data.status === "ARRIVED" && !existing.arrivedAt && !data.arrivedAt) data.arrivedAt = new Date();
  if (data.status === "ADMITTED" && !existing.admissionDate && !data.admissionDate) data.admissionDate = new Date();
  if (data.status === "DISCHARGED" && data.treatmentProgress === undefined) data.treatmentProgress = 100;
  if (data.status === "DISCHARGED" && !existing.dischargedAt && !data.dischargedAt) data.dischargedAt = new Date();
  const row = await prisma.patientArrival.update({ where: { id: existing.id }, data, include });
  arrivalEventsFor(existing, row, emitAutomationEvent);
  if (data.status && data.status !== existing.status) {
    await logActivity(prisma, existing.leadId, req.user!.id, "ARRIVAL", `Arrival status: ${existing.status} → ${data.status}`);
    // Keep the lead pipeline in step with what happens on the ground.
    if (["ARRIVED", "ADMITTED"].includes(data.status)) await advanceStatusIfBehind(req.user!, existing.leadId, "ARRIVAL", "Patient arrived");
    if (data.status === "IN_TREATMENT") await advanceStatusIfBehind(req.user!, existing.leadId, "TREATMENT_IN_PROGRESS", "Treatment started");
    if (["DISCHARGED", "DEPARTED"].includes(data.status)) await advanceStatusIfBehind(req.user!, existing.leadId, "TREATMENT_DONE", "Patient discharged");
  }
  if (data.coordinatorId && data.coordinatorId !== existing.coordinatorId) await notify(data.coordinatorId, { type: "arrival.assigned", title: "Patient arrival assigned", body: row.patient.fullName, link: "/arrivals" });
  await audit(req, "arrival.update", "PatientArrival", row.id, data);
  ok(res, row);
}

// ───── Treatment plans & visa invitation letters (lead sub-resources) ─────

export const treatmentPlanSchema = z.object({
  hospitalId: nullableString, doctorId: nullableString,
  estimatedCostInr: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().min(0).nullable().optional()),
  durationDays: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().int().min(0).nullable().optional()),
  details: nullableString,
  status: z.enum(["DRAFT", "SHARED", "ACCEPTED", "REJECTED"]).optional(),
  validUntil: nullableDate,
});
export const visaLetterSchema = z.object({
  hospitalId: nullableString, embassy: nullableString,
  attendantCount: z.coerce.number().int().min(0).max(10).optional(),
  status: z.enum(["PENDING", "REQUESTED", "ISSUED", "SHARED", "REJECTED"]).optional(),
  notes: nullableString,
});

export async function createTreatmentPlan(req: Request, res: Response) {
  const lead = await getLeadForUser(req.user!, req.params.id as string);
  const b = res.locals.body;
  const plan = await prisma.treatmentPlan.create({ data: { ...b, leadId: lead.id, createdById: req.user!.id, sharedAt: b.status === "SHARED" ? new Date() : null } });
  if (plan.status === "SHARED") emitAutomationEvent("PLAN_SHARED", { leadId: lead.id, patientId: lead.patientId, entityType: "TreatmentPlan", entityId: plan.id, eventId: `shared:${plan.id}:${plan.sharedAt?.getTime()}` });
  if (b.estimatedCostInr && !lead.estimatedValueInr) await prisma.lead.update({ where: { id: lead.id }, data: { estimatedValueInr: b.estimatedCostInr } });
  await logActivity(prisma, lead.id, req.user!.id, "TREATMENT_PLAN", `Treatment plan ${b.status === "SHARED" ? "shared" : "created"}`);
  await advanceStatusIfBehind(req.user!, lead.id, b.status === "SHARED" ? "TP_SHARED" : "TP_PENDING", "Treatment plan");
  created(res, presentPlan(plan));
}

export async function updateTreatmentPlan(req: Request, res: Response) {
  const plan = await prisma.treatmentPlan.findUnique({ where: { id: req.params.id as string } });
  if (!plan) throw ApiError.notFound("Treatment plan");
  await getLeadForUser(req.user!, plan.leadId);
  const b = res.locals.body;
  const updated = await prisma.treatmentPlan.update({ where: { id: plan.id }, data: { ...b, ...(b.status === "SHARED" && !plan.sharedAt ? { sharedAt: new Date() } : {}) } });
  const planEvent = { leadId: plan.leadId, entityType: "TreatmentPlan", entityId: plan.id };
  if (updated.status === "SHARED" && (plan.status !== "SHARED" || (b.validUntil !== undefined && String(b.validUntil) !== String(plan.validUntil)))) {
    emitAutomationEvent("PLAN_SHARED", { ...planEvent, eventId: `shared:${plan.id}:${updated.sharedAt?.getTime()}:${updated.validUntil?.getTime() ?? ""}` });
  }
  if (b.status && b.status !== plan.status && ["ACCEPTED", "REJECTED", "DRAFT"].includes(b.status)) {
    emitAutomationEvent("PLAN_DECIDED", { ...planEvent, eventId: `decided:${plan.id}:${b.status}`, data: { status: b.status } });
  }
  if (b.status && b.status !== plan.status) {
    await logActivity(prisma, plan.leadId, req.user!.id, "TREATMENT_PLAN", `Treatment plan marked ${b.status.toLowerCase()}`);
    if (b.status === "SHARED") await advanceStatusIfBehind(req.user!, plan.leadId, "TP_SHARED", "Treatment plan shared");
    if (b.status === "ACCEPTED") await advanceStatusIfBehind(req.user!, plan.leadId, "VIL_PENDING", "Treatment plan accepted");
  }
  ok(res, presentPlan(updated));
}

export async function createVisaLetter(req: Request, res: Response) {
  const lead = await getLeadForUser(req.user!, req.params.id as string);
  const b = res.locals.body;
  const now = new Date();
  const vil = await prisma.visaInvitationLetter.create({ data: { ...b, leadId: lead.id, createdById: req.user!.id, issuedAt: ["ISSUED", "SHARED"].includes(b.status) ? now : null, sharedAt: b.status === "SHARED" ? now : null } });
  await logActivity(prisma, lead.id, req.user!.id, "VISA_LETTER", `Visa invitation letter ${String(b.status ?? "PENDING").toLowerCase()}`);
  await advanceStatusIfBehind(req.user!, lead.id, b.status === "SHARED" ? "VIL_SHARED" : "VIL_PENDING", "Visa invitation letter");
  created(res, vil);
}

export async function updateVisaLetter(req: Request, res: Response) {
  const vil = await prisma.visaInvitationLetter.findUnique({ where: { id: req.params.id as string } });
  if (!vil) throw ApiError.notFound("Visa invitation letter");
  await getLeadForUser(req.user!, vil.leadId);
  const b = res.locals.body;
  const now = new Date();
  const updated = await prisma.visaInvitationLetter.update({ where: { id: vil.id }, data: { ...b, ...(b.status === "ISSUED" && !vil.issuedAt ? { issuedAt: now } : {}), ...(b.status === "SHARED" ? { sharedAt: vil.sharedAt ?? now, issuedAt: vil.issuedAt ?? now } : {}) } });
  if (b.status && b.status !== vil.status) {
    await logActivity(prisma, vil.leadId, req.user!.id, "VISA_LETTER", `Visa invitation letter marked ${b.status.toLowerCase()}`);
    if (b.status === "SHARED") await advanceStatusIfBehind(req.user!, vil.leadId, "VIL_SHARED", "Visa invitation letter shared");
  }
  ok(res, updated);
}
