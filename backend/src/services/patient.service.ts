import { Prisma, type Patient } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "../config/prisma.js";
import { can } from "../middleware/auth.js";
import type { AuthUser } from "../models/types.js";
import { ApiError } from "../utils/errors.js";
import { normalizePhone } from "../utils/phone.js";
import type { patientInput } from "../validators/lead.validators.js";
import { findDuplicatePatient, patientData } from "./lead.service.js";

/** Which patients a user may see and change: everyone, or only those of their own leads. */
export function patientScope(user: AuthUser): Prisma.PatientWhereInput {
  if (can(user, "leads.read.all")) return {};
  return { OR: [{ leads: { some: { ownerId: user.id, deletedAt: null } } }, { createdById: user.id }] };
}

export type PatientChanges = Partial<z.infer<typeof patientInput>>;

/**
 * Checks a change to a patient and returns the cleaned values: numbers normalised, email in small letters, and a
 * clear 409 when another patient already has the new phone or email. Nothing is written.
 */
export async function checkPatientChanges(user: AuthUser, current: Patient, input: PatientChanges): Promise<Prisma.PatientUncheckedUpdateInput> {
  if (input.whatsappNumber && !normalizePhone(input.whatsappNumber)) throw ApiError.badRequest("WhatsApp number is invalid – include the country code, e.g. +258 84 123 4567");
  const data = patientData(input) as Prisma.PatientUncheckedUpdateInput;
  // Only a value that really changes can clash: records that already share a number stay editable.
  const clashes = [
    ["phone number", data.phone !== current.phone ? (data.phone as string | null | undefined) : null, "phone"],
    ["email", data.email !== current.email ? (data.email as string | null | undefined) : null, "email"],
  ] as const;
  for (const [label, value, field] of clashes) {
    const other = value ? await findDuplicatePatient(prisma, { [field]: value }, current.id) : null;
    if (!other) continue;
    const visible = await prisma.patient.count({ where: { id: other.id, ...patientScope(user) } });
    throw ApiError.conflict(`Another patient (${visible ? `${other.fullName}, ` : ""}${other.code}) already uses ${label} ${value}`);
  }
  return data;
}

/** Updates a patient with the user's own access. The CRM screens and the CRM Assistant both use this. */
export async function updatePatient(user: AuthUser, id: string, input: PatientChanges) {
  const current = await prisma.patient.findFirst({ where: { id, ...patientScope(user) } });
  if (!current) throw ApiError.notFound("Patient");
  const data = await checkPatientChanges(user, current, input);
  const updated = await prisma.patient.update({ where: { id }, data }).catch((e: unknown) => {
    // Someone saved the same phone or email a moment ago.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw ApiError.conflict("Another patient already uses this phone or email");
    throw e;
  });
  // The inbox shows the same name as the patient record.
  if (updated.fullName !== current.fullName) await prisma.conversation.updateMany({ where: { patientId: id }, data: { contactName: updated.fullName } });
  return updated;
}
