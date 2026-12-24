import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { audit } from "../services/audit.service.js";
import { getLeadForUser } from "../services/lead.service.js";
import {
  broadcastAdvisory, createHospitalRequest, sendHospitalRequest, updateHospitalRequestDraft,
} from "../services/automation/workflows/care.js";
import { ApiError } from "../utils/errors.js";
import { created, ok } from "../utils/response.js";
import { nullableString, optionalDate, optionalString } from "../validators/common.js";

const arrivalStatus = z.enum(["EXPECTED", "CONFIRMED", "ARRIVED", "ADMITTED", "IN_TREATMENT", "DISCHARGED", "DEPARTED", "CANCELLED"]);

export const hospitalRequestSchema = z.object({
  kind: z.enum(["OPINION_ESTIMATE", "VISA_INVITATION", "ADMISSION"]),
  hospitalId: z.string().min(1),
  documentIds: z.array(z.string().min(1)).max(20).optional(),
  note: nullableString,
  toEmail: z.preprocess((v) => (v === "" ? null : v), z.string().trim().email().nullable().optional()),
});
export const hospitalRequestPatchSchema = z.object({
  subject: z.string().trim().min(3).max(200).optional(),
  body: z.string().trim().min(10).max(10_000).optional(),
  toEmail: z.string().trim().email().optional(),
  documentIds: z.array(z.string().min(1)).max(20).optional(),
});
export const broadcastSchema = z.object({
  text: z.string().trim().min(10, "Write the advisory").max(1000),
  dryRun: z.boolean().default(true),
  urgent: z.boolean().default(false),
  filters: z.object({
    hospitalId: optionalString, doctorId: optionalString, city: optionalString, country: optionalString,
    statuses: z.array(arrivalStatus).max(8).optional(), from: optionalDate, to: optionalDate,
  }).default({}),
});

const requestInclude = { hospital: { select: { id: true, name: true, email: true } } } as const;

export async function listHospitalRequests(req: Request, res: Response) {
  const lead = await getLeadForUser(req.user!, req.params.id as string);
  ok(res, await prisma.hospitalRequest.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: "desc" }, include: requestInclude }));
}

export async function postHospitalRequest(req: Request, res: Response) {
  const lead = await getLeadForUser(req.user!, req.params.id as string);
  const row = await createHospitalRequest(req.user!, lead.id, res.locals.body);
  await audit(req, "hospital_request.create", "HospitalRequest", row.id, { kind: row.kind, hospitalId: row.hospitalId, documents: row.documentIds.length });
  created(res, row);
}

async function requestFor(req: Request) {
  const r = await prisma.hospitalRequest.findUnique({ where: { id: req.params.id as string } });
  if (!r) throw ApiError.notFound("Hospital request");
  await getLeadForUser(req.user!, r.leadId);
  return r;
}

export async function patchHospitalRequest(req: Request, res: Response) {
  const r = await requestFor(req);
  const out = await updateHospitalRequestDraft(r.id, res.locals.body);
  await audit(req, "hospital_request.update", "HospitalRequest", r.id);
  ok(res, out);
}

export async function sendHospitalRequestHandler(req: Request, res: Response) {
  const r = await requestFor(req);
  const out = await sendHospitalRequest(req.user!, r.id);
  await audit(req, out.status === "SENT" ? "hospital_request.send" : "hospital_request.approval", "HospitalRequest", r.id);
  ok(res, out);
}

export async function cancelHospitalRequest(req: Request, res: Response) {
  const r = await requestFor(req);
  if (!["DRAFT", "FAILED", "PENDING_APPROVAL"].includes(r.status)) throw ApiError.conflict("A sent request cannot be cancelled");
  await prisma.automationApproval.updateMany({ where: { kind: "HOSPITAL_REQUEST", entityId: r.id, status: "PENDING" }, data: { status: "REJECTED", note: "Request cancelled", reviewedById: req.user!.id, reviewedAt: new Date(), secretPayload: null } });
  ok(res, await prisma.hospitalRequest.update({ where: { id: r.id }, data: { status: "CANCELLED" } }));
}

export async function broadcast(req: Request, res: Response) {
  const out = await broadcastAdvisory(req.user!, res.locals.body);
  if (!out.dryRun) await audit(req, "automation.broadcast", "Broadcast", (out as { broadcastId?: string }).broadcastId ?? null, { recipients: out.recipients, filters: res.locals.body.filters });
  ok(res, out);
}
