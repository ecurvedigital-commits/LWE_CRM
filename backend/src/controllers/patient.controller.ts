import fs from "node:fs";
import path from "node:path";
import type { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { can } from "../middleware/auth.js";
import { removeFile, uploadDir } from "../middleware/upload.js";
import type { AuthUser } from "../models/types.js";
import { audit } from "../services/audit.service.js";
import { storeUploadedFiles } from "../services/document.service.js";
import { findDuplicatePatient, leadScope, patientData } from "../services/lead.service.js";
import { ApiError } from "../utils/errors.js";
import { skipTake } from "../utils/pagination.js";
import { nextCode } from "../utils/sequence.js";
import { created, ok, paginationMeta } from "../utils/response.js";
import { optionalString } from "../validators/common.js";

export const listPatientsSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: optionalString,
  country: optionalString,
});
export const duplicateQuery = z.object({ phone: optionalString, email: optionalString, excludeId: optionalString });
export const uploadDocSchema = z.object({
  type: z.enum(["MEDICAL_REPORT", "PASSPORT", "VISA", "TREATMENT_PLAN", "INVITATION_LETTER", "TRAVEL", "INVOICE", "OTHER"]).default("MEDICAL_REPORT"),
  leadId: optionalString,
});

export function patientScope(user: AuthUser): Prisma.PatientWhereInput {
  if (can(user, "leads.read.all")) return {};
  return { OR: [{ leads: { some: { ownerId: user.id, deletedAt: null } } }, { createdById: user.id }] };
}

const maskPassport = <T extends { passportNumber: string | null }>(p: T) => ({ ...p, passportNumber: p.passportNumber ? `•••• ${p.passportNumber.slice(-3)}` : null });

async function getPatient(user: AuthUser, id: string) {
  const p = await prisma.patient.findFirst({ where: { id, ...patientScope(user) } });
  if (!p) throw ApiError.notFound("Patient");
  return p;
}

export async function list(req: Request, res: Response) {
  const q = res.locals.query;
  const and: Prisma.PatientWhereInput[] = [patientScope(req.user!)];
  if (q.country) and.push({ country: { equals: q.country, mode: "insensitive" } });
  if (q.search) and.push({ OR: [{ fullName: { contains: q.search, mode: "insensitive" } }, { email: { contains: q.search, mode: "insensitive" } }, { phone: { contains: q.search.replace(/[^\d+]/g, "") || q.search } }, { code: { contains: q.search, mode: "insensitive" } }] });
  const where = { AND: and };
  const [total, rows] = await Promise.all([
    prisma.patient.count({ where }),
    prisma.patient.findMany({ where, orderBy: { createdAt: "desc" }, ...skipTake(q.page, q.pageSize), include: { _count: { select: { leads: true, documents: true } } } }),
  ]);
  ok(res, rows.map(maskPassport), paginationMeta(q.page, q.pageSize, total));
}

export async function checkDuplicate(req: Request, res: Response) {
  const q = res.locals.query;
  const dupe = await findDuplicatePatient(prisma, { phone: q.phone, email: q.email }, q.excludeId);
  if (!dupe) return ok(res, { duplicate: false });
  const visible = await prisma.patient.findFirst({ where: { id: dupe.id, ...patientScope(req.user!) }, select: { id: true } });
  const openLead = await prisma.lead.findFirst({ where: { patientId: dupe.id, deletedAt: null, status: { notIn: ["DROPPED", "INVALID", "TREATMENT_DONE"] } }, select: { id: true, code: true, owner: { select: { name: true } } } });
  ok(res, { duplicate: true, patient: { id: dupe.id, code: dupe.code, fullName: visible ? dupe.fullName : "Existing patient (restricted)" }, openLead });
}

export async function create(req: Request, res: Response) {
  const b = res.locals.body;
  const dupe = await findDuplicatePatient(prisma, b);
  if (dupe) throw ApiError.conflict(`Patient already exists (${dupe.code})`, { patientId: dupe.id });
  const p = await prisma.$transaction(async (tx) => tx.patient.create({ data: { ...(patientData(b) as Prisma.PatientUncheckedCreateInput), fullName: b.fullName, code: await nextCode(tx, "patient"), createdById: req.user!.id } }));
  await audit(req, "patient.create", "Patient", p.id);
  created(res, p);
}

export async function getOne(req: Request, res: Response) {
  const p = await getPatient(req.user!, req.params.id as string);
  const [leads, documents, arrivals] = await Promise.all([
    prisma.lead.findMany({ where: { patientId: p.id, ...leadScope(req.user!) }, orderBy: { createdAt: "desc" }, include: { treatment: { select: { name: true } }, owner: { select: { name: true } } } }),
    can(req.user, "documents.read") ? prisma.patientDocument.findMany({ where: { patientId: p.id }, orderBy: { createdAt: "desc" }, include: { uploadedBy: { select: { name: true } } } }) : Promise.resolve([]),
    prisma.patientArrival.findMany({ where: { patientId: p.id }, include: { hospital: { select: { name: true } } } }),
  ]);
  await audit(req, "patient.view", "Patient", p.id);
  ok(res, { ...p, leads, documents, arrivals });
}

export async function update(req: Request, res: Response) {
  const p = await getPatient(req.user!, req.params.id as string);
  const data = patientData(res.locals.body);
  const dupe = await findDuplicatePatient(prisma, { phone: data.phone as string, email: data.email as string }, p.id);
  if (dupe) throw ApiError.conflict(`Another patient (${dupe.code}) already uses this phone or email`);
  const updated = await prisma.patient.update({ where: { id: p.id }, data });
  // The inbox shows the same name as the patient record.
  if (updated.fullName !== p.fullName) await prisma.conversation.updateMany({ where: { patientId: p.id }, data: { contactName: updated.fullName } });
  await audit(req, "patient.update", "Patient", p.id, Object.keys(res.locals.body));
  ok(res, updated);
}

export async function listDocuments(req: Request, res: Response) {
  const p = await getPatient(req.user!, req.params.id as string);
  ok(res, await prisma.patientDocument.findMany({ where: { patientId: p.id }, orderBy: { createdAt: "desc" }, include: { uploadedBy: { select: { name: true } } } }));
}

export async function uploadDocuments(req: Request, res: Response) {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  try {
    if (!files.length) throw ApiError.badRequest("Choose at least one file");
    const p = await getPatient(req.user!, req.params.id as string);
    const { type, leadId } = res.locals.body;
    if (leadId && !(await prisma.lead.findFirst({ where: { id: leadId, patientId: p.id } }))) throw ApiError.badRequest("Lead does not belong to this patient");
    const docs = await storeUploadedFiles(files, { patientId: p.id, leadId, type, userId: req.user!.id });
    if (leadId && type === "MEDICAL_REPORT") {
      const lead = await prisma.lead.findUnique({ where: { id: leadId }, select: { status: true } });
      if (lead && ["NEW_LEAD", "CONTACTED", "REPORTS_PENDING"].includes(lead.status)) {
        const { changeStatus } = await import("../services/lead.service.js");
        await changeStatus(req.user!, leadId, "REPORTS_RECEIVED", "Medical reports uploaded");
      }
    }
    await audit(req, "document.upload", "Patient", p.id, { files: docs.map((d) => d.fileName) });
    created(res, docs);
  } catch (e) {
    for (const f of files) if (!(await prisma.patientDocument.findUnique({ where: { storageKey: f.filename } }))) removeFile(f.filename);
    throw e;
  }
}

export async function getDocument(user: AuthUser, id: string) {
  const doc = await prisma.patientDocument.findUnique({ where: { id } });
  if (!doc) throw ApiError.notFound("Document");
  await getPatient(user, doc.patientId); // enforces patient visibility
  return doc;
}

export async function downloadDocument(req: Request, res: Response) {
  const doc = await getDocument(req.user!, req.params.id as string);
  const file = path.join(uploadDir, path.basename(doc.storageKey));
  if (!fs.existsSync(file)) throw ApiError.notFound("File");
  await audit(req, "document.download", "PatientDocument", doc.id);
  res.setHeader("Content-Type", doc.mimeType);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Disposition", `${req.query.inline === "1" && /^(image\/|application\/pdf)/.test(doc.mimeType) ? "inline" : "attachment"}; filename="${encodeURIComponent(doc.fileName)}"`);
  fs.createReadStream(file).pipe(res);
}

export async function deleteDocument(req: Request, res: Response) {
  const doc = await getDocument(req.user!, req.params.id as string);
  await prisma.patientDocument.delete({ where: { id: doc.id } });
  removeFile(doc.storageKey);
  await audit(req, "document.delete", "PatientDocument", doc.id, { fileName: doc.fileName });
  ok(res, { deleted: true });
}
