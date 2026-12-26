import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { DocumentType, PatientDocument } from "@prisma/client";
import * as z4 from "zod/v4";
import { prisma } from "../../../config/prisma.js";
import { fetchGmailAttachment } from "../../../integrations/gmail.js";
import { loadWhatsAppMedia } from "../../whatsapp-media.service.js";
import { uploadDir } from "../../../middleware/upload.js";
import type { AuthUser } from "../../../models/types.js";
import { ApiError } from "../../../utils/errors.js";
import { aiConfigured, aiModels, AiRefusalError, callClaude, describeAiError, matches, textOf } from "../../ai-client.service.js";
import { getCredentials } from "../../integration.service.js";
import { logActivity } from "../../lead.service.js";
import { documentPath } from "../../pdf.service.js";
import { createApproval, registerApprovalKind, type ApprovalKind } from "../approvals.js";
import { mask, recordRun } from "../run-log.js";
import { getAutomationSettings } from "../settings.js";
import { recordPayment } from "./accounts.js";

/**
 * "Read with AI" for documents: Claude reads an image or PDF and proposes what to file. Nothing changes until a person
 * approves each suggestion (document type, payment, passport / ID details, visit details, insurance). Medical reports
 * are only filed (kind, date, issuer): Claude never interprets them. Off until an admin turns on document reading,
 * because the file (which may contain health data) is sent to Claude.
 *
 * Voice notes are never transcribed here: Claude does not take audio, and no speech-to-text service is configured.
 */

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
export const TRANSCRIPTION_NOTE = "Voice notes are not transcribed: no speech-to-text service is configured. Listen to it in the Inbox.";

const date = () => z4.string().nullable().describe("YYYY-MM-DD, or null if not shown");
const ParseSchema = z4.object({
  document_kind: z4.enum(["APPOINTMENT_SLIP", "ADMISSION_LETTER", "PAYMENT_SLIP", "PASSPORT", "ID_CARD", "INSURANCE_CARD", "MEDICAL_REPORT", "TRAVEL_TICKET", "INVITATION_LETTER", "OTHER"]),
  confidence: z4.number().describe("0–1: how sure you are about the kind and the values"),
  payment: z4.object({
    amount: z4.number().nullable(), currency: z4.string().nullable().describe("ISO 4217 code, e.g. INR, USD"), date: date(),
    reference: z4.string().nullable().describe("UTR / SWIFT / transaction id exactly as printed"), method: z4.enum(["WIRE", "CARD", "UPI", "CASH", "MONEY_TRANSFER", "OTHER"]).nullable(),
  }).nullable().describe("Only for a payment slip, bank transfer confirmation or receipt the patient paid"),
  identity: z4.object({
    full_name: z4.string().nullable(), document_number: z4.string().nullable(), nationality: z4.string().nullable().describe("Country, English name"),
    date_of_birth: date(), expiry_date: date(),
  }).nullable().describe("Only for a passport or national ID"),
  visit: z4.object({
    appointment_date: date(), appointment_time: z4.string().nullable().describe("HH:MM 24-hour"), hospital: z4.string().nullable(), doctor: z4.string().nullable(),
    flight_number: z4.string().nullable(), arrival_date: date(),
  }).nullable().describe("For an appointment slip, admission letter or travel ticket"),
  insurance: z4.object({ insurer: z4.string().nullable(), policy_number: z4.string().nullable(), valid_until: date() }).nullable(),
  report: z4.object({
    report_date: date(), report_kind: z4.string().nullable().describe("What kind of report it is in a few words, e.g. 'Blood test', 'MRI knee' – never findings or results"),
    issued_by: z4.string().nullable().describe("Hospital, lab or doctor that issued it"),
  }).nullable().describe("For medical reports: filing details only"),
});
type Parsed = z4.infer<typeof ParseSchema>;

const PARSE_SYSTEM = `You read documents that patients of LWE, a medical CRM in India, send to the patient care team, so staff can file them.
Return the kind of document and only the values printed on it. Never guess: use null when a value is not clearly shown.
For medical reports return ONLY the filing details (kind of report, date, issuer). Never read out, summarise or interpret findings, results, values or diagnoses, and never give medical advice.
Copy numbers (passport, policy, transaction references) exactly as printed.`;

const KIND_TO_TYPE: Record<Parsed["document_kind"], DocumentType | null> = {
  APPOINTMENT_SLIP: null, ADMISSION_LETTER: null, PAYMENT_SLIP: "RECEIPT", PASSPORT: "PASSPORT", ID_CARD: "PASSPORT", INSURANCE_CARD: null,
  MEDICAL_REPORT: "MEDICAL_REPORT", TRAVEL_TICKET: "TRAVEL", INVITATION_LETTER: "INVITATION_LETTER", OTHER: null,
};

const validDate = (s: string | null | undefined) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : null);

/** Approvals proposed for a parsed document (pure: used by the parser and tests). Secrets never go in `payload`. */
export function suggestionsFor(p: Parsed, doc: Pick<PatientDocument, "type">) {
  const out: { kind: ApprovalKind; title: string; payload: Record<string, unknown>; secret?: Record<string, unknown> }[] = [];
  const type = KIND_TO_TYPE[p.document_kind];
  if (type && type !== doc.type) out.push({ kind: "DOCUMENT_TYPE", title: `File as ${type.replace(/_/g, " ").toLowerCase()}`, payload: { from: doc.type, to: type } });
  if (p.document_kind === "PAYMENT_SLIP" && p.payment?.amount && p.payment.amount > 0) {
    out.push({
      kind: "PAYMENT_SUGGESTION", title: `Record payment of ${p.payment.currency ?? "INR"} ${p.payment.amount.toLocaleString("en-IN")}`,
      payload: { amount: p.payment.amount, currency: (p.payment.currency ?? "INR").toUpperCase().slice(0, 3), date: validDate(p.payment.date), reference: p.payment.reference, method: p.payment.method ?? "OTHER" },
    });
  }
  if ((p.document_kind === "PASSPORT" || p.document_kind === "ID_CARD") && p.identity) {
    out.push({
      kind: "PASSPORT_SUGGESTION", title: `Save ${p.document_kind === "PASSPORT" ? "passport" : "ID"} details`,
      payload: { fullName: p.identity.full_name, documentNumber: mask(p.identity.document_number), nationality: p.identity.nationality, dateOfBirth: validDate(p.identity.date_of_birth), expiryDate: validDate(p.identity.expiry_date) },
      secret: p.identity.document_number ? { documentNumber: p.identity.document_number.replace(/\s/g, "") } : undefined,
    });
  }
  if (p.visit && ["APPOINTMENT_SLIP", "ADMISSION_LETTER", "TRAVEL_TICKET"].includes(p.document_kind) && (p.visit.appointment_date || p.visit.arrival_date || p.visit.flight_number)) {
    out.push({
      kind: "ARRIVAL_SUGGESTION", title: "Update the visit details",
      payload: { appointmentDate: validDate(p.visit.appointment_date), appointmentTime: p.visit.appointment_time, hospital: p.visit.hospital, doctor: p.visit.doctor, flightNumber: p.visit.flight_number, arrivalDate: validDate(p.visit.arrival_date), admission: p.document_kind === "ADMISSION_LETTER" },
    });
  }
  if (p.document_kind === "INSURANCE_CARD" && p.insurance && (p.insurance.insurer || p.insurance.policy_number)) {
    out.push({
      kind: "INSURANCE_SUGGESTION", title: `Save insurance details${p.insurance.insurer ? ` (${p.insurance.insurer})` : ""}`,
      payload: { insurer: p.insurance.insurer, policyNumber: mask(p.insurance.policy_number), validUntil: validDate(p.insurance.valid_until) },
      secret: p.insurance.policy_number ? { policyNumber: p.insurance.policy_number } : undefined,
    });
  }
  return out;
}

function contentBlock(doc: PatientDocument, bytes: Buffer): Anthropic.Beta.BetaContentBlockParam {
  if (doc.mimeType === "application/pdf") {
    if (bytes.length > MAX_PDF_BYTES) throw ApiError.badRequest("PDFs over 10 MB cannot be read by AI");
    return { type: "document", source: { type: "base64", media_type: "application/pdf", data: bytes.toString("base64") } };
  }
  if ((IMAGE_TYPES as readonly string[]).includes(doc.mimeType)) {
    if (bytes.length > MAX_IMAGE_BYTES) throw ApiError.badRequest("Images over 5 MB cannot be read by AI");
    return { type: "image", source: { type: "base64", media_type: doc.mimeType as (typeof IMAGE_TYPES)[number], data: bytes.toString("base64") } };
  }
  if (doc.mimeType.startsWith("audio/")) throw new ApiError(422, TRANSCRIPTION_NOTE, "TRANSCRIPTION_NOT_CONFIGURED");
  throw ApiError.badRequest("Only images (JPG, PNG, WEBP, GIF) and PDFs can be read by AI");
}

export async function parseDocument(user: AuthUser, documentId: string) {
  const cfg = await getAutomationSettings();
  if (!cfg.ai.documentParsing) throw ApiError.conflict("Reading documents with AI is off. An admin can turn it on in Automations › Settings › AI (the file is sent to Claude).");
  if (!(await aiConfigured())) throw ApiError.conflict("Claude is not connected. Add the API key in Settings › AI Assistant.");
  const doc = await prisma.patientDocument.findUnique({ where: { id: documentId } });
  if (!doc) throw ApiError.notFound("Document");
  const file = documentPath(doc.storageKey);
  if (!fs.existsSync(file)) throw ApiError.notFound("File");
  const block = contentBlock(doc, fs.readFileSync(file));
  const leadId = doc.leadId ?? (await prisma.lead.findFirst({ where: { patientId: doc.patientId, deletedAt: null }, orderBy: { createdAt: "desc" }, select: { id: true } }))?.id ?? null;

  const models = await aiModels();
  const format = zodOutputFormat(ParseSchema);
  let parsed: Parsed;
  let costUsd = 0;
  try {
    const { response, usage } = await callClaude({
      feature: "document_reading", model: models.reply, system: PARSE_SYSTEM, effort: "low", maxTokens: 1500,
      reuse: (t) => matches(ParseSchema, t),
      format: { type: "json_schema", schema: format.schema as Record<string, unknown> },
      messages: [{ role: "user", content: [block, { type: "text", text: `File name: ${doc.fileName.slice(0, 120)}. Currently filed as: ${doc.type}. Read the document.` }] }],
    });
    costUsd = usage.costUsd;
    const r = ParseSchema.safeParse(JSON.parse(textOf(response) || "null"));
    if (!r.success) throw new ApiError(502, "Claude's answer did not match the expected format; try again", "AI_ERROR");
    parsed = r.data;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof AiRefusalError) throw ApiError.badRequest("Claude declined to read this document; file it by hand");
    throw new ApiError(502, describeAiError(e), "AI_ERROR");
  }

  const suggestions = suggestionsFor(parsed, doc);
  const run = await recordRun({
    trigger: "MANUAL", status: suggestions.length ? "PENDING_APPROVAL" : "SUCCESS", entityType: "PatientDocument", entityId: doc.id, leadId, costUsd,
    summary: `Document read by AI: ${parsed.document_kind.replace(/_/g, " ").toLowerCase()} (${suggestions.length} suggestion${suggestions.length === 1 ? "" : "s"})`,
    details: { kind: parsed.document_kind, confidence: parsed.confidence, report: parsed.report },
  });
  const approvals = [];
  for (const s of suggestions) {
    approvals.push(await createApproval({
      kind: s.kind, entityType: "PatientDocument", entityId: doc.id, leadId, title: `${s.title} – ${doc.fileName.slice(0, 60)}`,
      payload: { ...s.payload, documentId: doc.id, patientId: doc.patientId, leadId, confidence: parsed.confidence }, secret: s.secret ?? null, requestedById: user.id, runId: run?.id ?? null,
    }));
  }
  await prisma.patientDocument.update({ where: { id: doc.id }, data: { aiParsedAt: new Date() } });
  if (leadId) await logActivity(prisma, leadId, user.id, "DOCUMENT", `${doc.fileName} read with AI: ${suggestions.length} suggestion(s) waiting for approval`);
  return { kind: parsed.document_kind, confidence: parsed.confidence, report: parsed.document_kind === "MEDICAL_REPORT" ? parsed.report : null, approvals: approvals.map((a) => ({ id: a.id, kind: a.kind, title: a.title })), costUsd };
}

type Attachment = { name?: string; mimeType?: string; providerMediaId?: string; providerMessageId?: string };

/** Reads a file attached to a chat message: it is saved to the patient's documents first, then parsed. */
export async function parseMessageAttachment(user: AuthUser, conversationId: string, messageId: string, index = 0) {
  const msg = await prisma.message.findFirst({ where: { id: messageId, conversationId }, include: { conversation: { select: { channel: true, patientId: true, leadId: true } } } });
  if (!msg) throw ApiError.notFound("Message");
  const att = ((msg.attachments as Attachment[] | null) ?? [])[index];
  if (!att) throw ApiError.badRequest("This message has no attachment");
  if ((att.mimeType ?? "").startsWith("audio/")) {
    await recordRun({ trigger: "MANUAL", status: "SKIPPED", reason: "TRANSCRIPTION_NOT_CONFIGURED", summary: "Voice note not transcribed (no speech-to-text service)", entityType: "Message", entityId: msg.id, leadId: msg.conversation.leadId });
    return { transcribed: false, note: TRANSCRIPTION_NOTE };
  }
  if (!msg.conversation.patientId) throw ApiError.badRequest("Link this conversation to a patient first");
  const existing = await prisma.patientDocument.findFirst({ where: { patientId: msg.conversation.patientId, fileName: (att.name ?? "").slice(0, 200), createdAt: { gte: msg.createdAt } } });
  let doc = existing;
  if (!doc) {
    let bytes: Buffer;
    let mimeType = att.mimeType ?? "application/octet-stream";
    if (msg.conversation.channel === "WHATSAPP" && att.providerMediaId) {
      const f = await loadWhatsAppMedia(att.providerMediaId);
      bytes = f.buffer;
      mimeType = att.mimeType ?? f.mimeType ?? mimeType;
    } else if (msg.conversation.channel === "GMAIL" && att.providerMessageId && att.providerMediaId) {
      bytes = await fetchGmailAttachment((await getCredentials("GMAIL")).creds, att.providerMessageId, att.providerMediaId);
    } else {
      throw ApiError.badRequest("This attachment cannot be downloaded from the channel");
    }
    const ext = mimeType === "application/pdf" ? ".pdf" : `.${(mimeType.split("/")[1] ?? "bin").replace(/[^a-z0-9]/gi, "").slice(0, 5)}`;
    const storageKey = `${Date.now()}-${crypto.randomBytes(8).toString("hex")}${ext}`;
    fs.writeFileSync(path.join(uploadDir, storageKey), bytes);
    doc = await prisma.patientDocument.create({
      data: { patientId: msg.conversation.patientId, leadId: msg.conversation.leadId, type: "OTHER", fileName: (att.name ?? `attachment${ext}`).slice(0, 200), storageKey, mimeType, sizeBytes: bytes.length, uploadedById: user.id },
    });
  }
  return { transcribed: null, documentId: doc.id, ...(await parseDocument(user, doc.id)) };
}

// ───────────────────────── Approval kinds ─────────────────────────

type DocPayload = { documentId: string; patientId: string; leadId: string | null };

export function registerDocumentWorkflows() {
  registerApprovalKind("DOCUMENT_TYPE", {
    title: "File a document", permissions: ["documents.write"],
    apply: async (a, _s, _r, edits) => {
      const p = a.payload as DocPayload & { to: DocumentType };
      const to = (edits.to as DocumentType | undefined) ?? p.to;
      await prisma.patientDocument.update({ where: { id: p.documentId }, data: { type: to } });
      return { type: to };
    },
  });
  registerApprovalKind("PAYMENT_SUGGESTION", {
    title: "Record a payment from a document", permissions: ["accounts.manage"],
    apply: async (a, _s, reviewer, edits) => {
      const p = a.payload as DocPayload & { amount: number; currency: string; date: string | null; reference: string | null; method: "WIRE" | "CARD" | "UPI" | "CASH" | "MONEY_TRANSFER" | "OTHER" };
      if (!p.leadId) throw ApiError.badRequest("The document is not linked to a lead");
      const pay = await recordPayment(reviewer, p.leadId, {
        direction: "RECEIVED", dueId: (edits.dueId as string | undefined) ?? null, amount: Number(edits.amount ?? p.amount), currency: String(edits.currency ?? p.currency),
        method: (edits.method as typeof p.method | undefined) ?? p.method, reference: (edits.reference as string | undefined) ?? p.reference,
        receivedAt: p.date ? new Date(p.date) : new Date(), notes: "Recorded from a payment slip read by AI",
      });
      return { paymentId: pay.id, receiptNo: pay.receiptNo };
    },
  });
  registerApprovalKind("PASSPORT_SUGGESTION", {
    title: "Save passport / ID details", permissions: ["patients.write"],
    apply: async (a, secret) => {
      const p = a.payload as DocPayload & { nationality: string | null; dateOfBirth: string | null };
      const patient = await prisma.patient.findUniqueOrThrow({ where: { id: p.patientId } });
      // Only empty fields are filled: what staff typed is never overwritten.
      const number = (secret as { documentNumber?: string } | null)?.documentNumber;
      const data = {
        ...(number && !patient.passportNumber ? { passportNumber: number } : {}),
        ...(p.dateOfBirth && !patient.dateOfBirth ? { dateOfBirth: new Date(p.dateOfBirth) } : {}),
        ...(p.nationality && !patient.country ? { country: p.nationality } : {}),
      };
      if (Object.keys(data).length) await prisma.patient.update({ where: { id: patient.id }, data });
      return { filled: Object.keys(data) };
    },
  });
  registerApprovalKind("ARRIVAL_SUGGESTION", {
    title: "Update visit details", permissions: ["arrivals.write"],
    apply: async (a) => {
      const p = a.payload as DocPayload & { appointmentDate: string | null; flightNumber: string | null; arrivalDate: string | null; admission: boolean };
      if (!p.leadId) throw ApiError.badRequest("The document is not linked to a lead");
      const arrival = await prisma.patientArrival.findUnique({ where: { leadId: p.leadId } });
      if (!arrival) throw ApiError.badRequest("Plan the visit (Patient Arrivals) first, then approve again");
      const data = {
        ...(p.flightNumber ? { flightNumber: p.flightNumber } : {}),
        ...(p.arrivalDate ? { expectedArrivalDate: new Date(p.arrivalDate) } : {}),
        ...(p.admission && p.appointmentDate && !arrival.admissionDate ? { admissionDate: new Date(p.appointmentDate) } : {}),
      };
      if (Object.keys(data).length) await prisma.patientArrival.update({ where: { id: arrival.id }, data });
      return { updated: Object.keys(data) };
    },
  });
  registerApprovalKind("INSURANCE_SUGGESTION", {
    title: "Save insurance details", permissions: ["patients.write"],
    apply: async (a) => {
      const p = a.payload as DocPayload & { insurer: string | null; policyNumber: string | null; validUntil: string | null };
      // Kept in the patient notes with the policy number masked (there is no insurance field yet).
      const line = `Insurance: ${p.insurer ?? "insurer not shown"}${p.policyNumber ? `, policy ${p.policyNumber}` : ""}${p.validUntil ? `, valid until ${p.validUntil}` : ""}`;
      const patient = await prisma.patient.findUniqueOrThrow({ where: { id: p.patientId }, select: { notes: true } });
      if (!patient.notes?.includes(line)) await prisma.patient.update({ where: { id: p.patientId }, data: { notes: [patient.notes, line].filter(Boolean).join("\n") } });
      return { saved: true };
    },
  });
}
