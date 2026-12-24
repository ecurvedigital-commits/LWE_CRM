import fs from "node:fs";
import type { Request, Response } from "express";
import { verifyFileToken } from "../services/assistant-files.service.js";
import { z } from "zod";
import { recordPlanView } from "../services/automation/workflows/sales.js";
import { publicFeedback, submitFeedback } from "../services/automation/workflows/retention.js";
import { firstName } from "../services/ai-context.service.js";
import { ApiError } from "../utils/errors.js";
import { ok } from "../utils/response.js";

/**
 * Patient-facing read-only pages (no login). The token in the URL is compared by its SHA-256 hash; responses carry only
 * what the patient needs to see — never reports, contact details, notes or other patients' data.
 */
export const tokenParam = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,80}$/) });

const noStore = (res: Response) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
};

export async function viewPlan(_req: Request, res: Response) {
  noStore(res);
  const plan = await recordPlanView((res.locals.params as { token: string }).token);
  if (!plan) throw ApiError.notFound("Treatment plan");
  ok(res, {
    patientFirstName: firstName(plan.lead.patient.fullName),
    leadCode: plan.lead.code,
    treatment: plan.lead.treatment?.name ?? null,
    hospital: plan.hospital ? { name: plan.hospital.name, city: plan.hospital.city } : null,
    doctor: plan.doctor ? { name: plan.doctor.name, specialization: plan.doctor.specialization } : null,
    durationDays: plan.durationDays,
    estimatedCostInr: plan.estimatedCostInr,
    details: plan.details,
    validUntil: plan.validUntil,
    status: plan.status,
    sharedAt: plan.sharedAt,
  });
}

export const feedbackSchema = z.object({ rating: z.coerce.number().int().min(1).max(5), comment: z.string().trim().max(2000).optional() }).strict();

/** Patient feedback page: first name and hospital only. */
export async function viewFeedback(_req: Request, res: Response) {
  noStore(res);
  const fb = await publicFeedback((res.locals.params as { token: string }).token);
  if (!fb) throw ApiError.notFound("Feedback link");
  ok(res, fb);
}

export async function postFeedback(_req: Request, res: Response) {
  noStore(res);
  ok(res, await submitFeedback((res.locals.params as { token: string }).token, res.locals.body));
}

export const fileTokenParam = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,400}\.[a-f0-9]{32}$/) });

/** A file sent to a patient on Instagram: Meta fetches it from this signed link, which expires after 24 hours. */
export async function attachmentFile(_req: Request, res: Response) {
  const f = verifyFileToken(res.locals.params.token);
  if (!fs.existsSync(f.path)) throw ApiError.notFound("File");
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.type(f.mimeType);
  res.sendFile(f.path);
}
