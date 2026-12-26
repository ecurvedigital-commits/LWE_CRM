import crypto from "node:crypto";
import fs from "node:fs";
import { Prisma, type ArrivalStatus, type Conversation, type HospitalRequestKind } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import type { InboundMessage, OutboundAttachment } from "../../../integrations/types.js";
import type { AuthUser } from "../../../models/types.js";
import { realtime } from "../../../realtime/socket.js";
import { ApiError } from "../../../utils/errors.js";
import { normalizeEmail } from "../../../utils/phone.js";
import { looksLikeEmergency } from "../../ai-assistant.service.js";
import { messagingDecision } from "../../consent.service.js";
import { isConnected, sendViaChannel } from "../../integration.service.js";
import { logActivity } from "../../lead.service.js";
import { notify, notifyPermissionHolders } from "../../notification.service.js";
import { documentPath } from "../../pdf.service.js";
import { createApproval, registerApprovalKind } from "../approvals.js";
import { calendarDaysBetween, localDateKey } from "../conditions.js";
import { onAutomationEvent } from "../events.js";
import { defineAutomationJob } from "../jobs.js";
import { cancelAutomations, scheduleAutomation, withAdvisoryLock } from "../queue.js";
import { ruleAllows } from "../rules.js";
import { recordRun } from "../run-log.js";
import { sendAutomated } from "../send.js";
import { getAutomationSettings } from "../settings.js";
import { createAutomationTask } from "../tasks.js";

/**
 * Visits and care: the visit checklist, hospital requests (opinion + estimate, invitation letter, admission slot),
 * reminders 7 / 3 / 1 days before the visit, a care check-in during the stay, post-discharge check-ins, and patient
 * advisories. Nothing here gives medical advice: a worrying reply is handed to the coordinator, never answered
 * automatically.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const IN_STAY: ArrivalStatus[] = ["ADMITTED", "IN_TREATMENT"];
const UPCOMING: ArrivalStatus[] = ["EXPECTED", "CONFIRMED"];
const fmtDate = (d: Date, tz = "Asia/Kolkata") => new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(d);
const fmtTime = (d: Date, tz = "Asia/Kolkata") => new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(d);

// ───────────────────────── Visit checklist ─────────────────────────

export type ChecklistInput = {
  patientCountry: string | null; patientCity: string | null; hospitalCity: string | null;
  treatmentName: string | null; treatmentCategory: string | null; attendants: number;
  docTypes: Set<string>; vilDone: boolean; pickupArranged: boolean; hasFlight: boolean; hasAccommodation: boolean;
  extraByCategory: Record<string, string[]>;
};
export type ChecklistItem = { title: string; category: string };

export const isAbroad = (country: string | null) => !!country && !/^\s*india\s*$/i.test(country);

/** Patient travels for the visit: from another country, or from another city than the hospital's. */
export function isTraveller(i: Pick<ChecklistInput, "patientCountry" | "patientCity" | "hospitalCity">) {
  if (isAbroad(i.patientCountry)) return true;
  return !!i.patientCity && !!i.hospitalCity && i.patientCity.trim().toLowerCase() !== i.hospitalCity.trim().toLowerCase();
}

/** Coordinator tasks for a confirmed visit. Items already done (documents on file, letter shared…) are left out. */
export function buildVisitChecklist(i: ChecklistInput): ChecklistItem[] {
  const items: ChecklistItem[] = [
    { title: "Confirm the doctor appointment (date and time)", category: "OTHER" },
    { title: "Confirm the admission slot with the hospital", category: "OTHER" },
    { title: "Confirm the pre-admission tests with the hospital", category: "OTHER" },
  ];
  if (!i.docTypes.has("PASSPORT")) items.push({ title: "Collect the patient's ID proof", category: "COLLECT_PASSPORT" });
  if (!i.docTypes.has("MEDICAL_REPORT")) items.push({ title: "Collect the latest medical reports", category: "COLLECT_REPORTS" });
  items.push({ title: "Check insurance or payment readiness", category: "OTHER" });

  const text = `${i.treatmentCategory ?? ""} ${i.treatmentName ?? ""}`;
  if (/cardi|heart|bypass|valve|angio/i.test(text) || /onco|cancer|tumou?r|chemo|radiation/i.test(text)) {
    items.push({ title: "Collect fitness reports and the blood group", category: "COLLECT_REPORTS" });
  }
  if (/transplant/i.test(text)) {
    items.push({ title: "Collect donor documents", category: "COLLECT_REPORTS" }, { title: "Prepare the file for the transplant authorisation committee", category: "OTHER" });
  }
  if (isTraveller(i)) {
    if (isAbroad(i.patientCountry)) {
      if (!i.vilDone) items.push({ title: "Request the visa invitation letter from the hospital", category: "VISA_LETTER" });
      if (!i.docTypes.has("PASSPORT")) items.push({ title: "Collect the passport copy", category: "COLLECT_PASSPORT" });
    }
    if (!i.hasFlight && !i.docTypes.has("TRAVEL")) items.push({ title: "Collect the travel details", category: "TRAVEL_DETAILS" });
    if (!i.pickupArranged) items.push({ title: "Arrange the pickup", category: "AIRPORT_PICKUP" });
    if (!i.hasAccommodation) items.push({ title: "Arrange the accommodation", category: "TRAVEL_DETAILS" });
    if (isAbroad(i.patientCountry)) items.push({ title: "Check whether an interpreter is needed", category: "OTHER" });
  }
  if (i.attendants > 0) {
    items.push({ title: `Collect attendant details (${i.attendants})`, category: "OTHER" });
    if (isAbroad(i.patientCountry)) items.push({ title: "Collect attendant passport copies for the visas", category: "COLLECT_PASSPORT" });
  }
  for (const [category, extra] of Object.entries(i.extraByCategory)) {
    if (i.treatmentCategory && category.trim().toLowerCase() === i.treatmentCategory.trim().toLowerCase()) {
      for (const title of extra) items.push({ title, category: "OTHER" });
    }
  }
  // Same title twice (e.g. a custom item repeating a built-in one) → one task.
  return items.filter((it, idx) => items.findIndex((x) => x.title.toLowerCase() === it.title.toLowerCase()) === idx);
}

const arrivalInclude = {
  patient: true,
  hospital: { select: { id: true, name: true, city: true, address: true, phone: true } },
  coordinator: { select: { id: true, name: true, phone: true } },
  lead: {
    select: {
      id: true, code: true, patientId: true, status: true, deletedAt: true, ownerId: true,
      treatment: { select: { name: true, category: true } },
      visaLetters: { select: { status: true, sharedAt: true } },
      treatmentPlans: { where: { status: { in: ["SHARED", "ACCEPTED"] } }, orderBy: { updatedAt: "desc" }, take: 1, select: { doctor: { select: { name: true } } } },
    },
  },
} satisfies Prisma.PatientArrivalInclude;

type ArrivalFull = Prisma.PatientArrivalGetPayload<{ include: typeof arrivalInclude }>;

const loadArrival = (id: string) => prisma.patientArrival.findUnique({ where: { id }, include: arrivalInclude });

async function docTypesFor(patientId: string) {
  const rows = await prisma.patientDocument.findMany({ where: { patientId }, select: { type: true }, distinct: ["type"] });
  return new Set(rows.map((r) => r.type as string));
}

async function createVisitChecklist(arrivalId: string, runKey: string, jobId?: string) {
  const cfg = await getAutomationSettings();
  const a = await loadArrival(arrivalId);
  const base = { key: runKey, trigger: "ARRIVAL_CONFIRMED", jobId, entityType: "PatientArrival", entityId: arrivalId, leadId: a?.leadId };
  if (!a || a.lead.deletedAt || a.status === "CANCELLED") return recordRun({ ...base, status: "SKIPPED", reason: "LEAD_CLOSED", summary: "Visit checklist: visit cancelled" });
  if (a.checklistCreatedAt) return recordRun({ ...base, status: "SKIPPED", reason: "ALREADY_DONE", summary: "Visit checklist: already created" });
  if (!cfg.arrivals.checklistEnabled) return recordRun({ ...base, status: "SKIPPED", reason: "SETTING_OFF", summary: "Visit checklist: off in settings" });
  const items = buildVisitChecklist({
    patientCountry: a.patient.country, patientCity: a.patient.city, hospitalCity: a.hospital?.city ?? null,
    treatmentName: a.lead.treatment?.name ?? null, treatmentCategory: a.lead.treatment?.category ?? null, attendants: a.attendants,
    docTypes: await docTypesFor(a.patientId), vilDone: a.lead.visaLetters.some((v) => v.status === "ISSUED" || v.status === "SHARED"),
    pickupArranged: a.pickupArranged, hasFlight: !!(a.flightDetails || a.flightNumber), hasAccommodation: !!a.accommodation, extraByCategory: cfg.arrivals.checklistByCategory,
  });
  // Due two days before the visit (or in an hour when the visit is sooner).
  const dueAt = new Date(Math.max(Date.now() + HOUR, a.expectedArrivalDate.getTime() - 2 * DAY));
  let created = 0;
  for (const it of items) {
    const t = await createAutomationTask({ leadId: a.leadId, title: it.title, category: it.category, dueAt, priority: "HIGH", assignTo: "coordinator", type: "OTHER", notifyAssignee: false });
    if (t) created++;
  }
  await prisma.patientArrival.update({ where: { id: a.id }, data: { checklistCreatedAt: new Date() } });
  const assignee = a.coordinatorId ?? a.lead.ownerId;
  if (assignee) await notify(assignee, { type: "automation.task", title: "Visit checklist created", body: `${a.patient.fullName}: ${created} tasks for the visit on ${fmtDate(a.expectedArrivalDate)}`, link: `/leads/${a.leadId}` });
  return recordRun({ ...base, status: "SUCCESS", summary: `Visit checklist: ${created} tasks`, details: { items: items.map((i) => i.title) } });
}

// ───────────────────────── Pre-visit reminders ─────────────────────────

export const pickupComplete = (a: { pickupDriverName: string | null; pickupDriverPhone: string | null; pickupVehicleNumber: string | null; pickupPoint: string | null; pickupTime: Date | null }) =>
  !!(a.pickupDriverName && a.pickupDriverPhone && a.pickupVehicleNumber && a.pickupPoint && a.pickupTime);

function visitVars(a: ArrivalFull, tz: string): Record<string, string> {
  return {
    hospital: a.hospital?.name ?? "the hospital",
    city: a.hospital?.city ?? "",
    hospitalAddress: a.hospital?.address ?? "",
    arrivalDate: fmtDate(a.expectedArrivalDate, tz),
    coordinatorName: a.coordinator?.name ?? "our patient care team",
    coordinatorPhone: a.coordinator?.phone ?? "this number",
    doctor: a.lead.treatmentPlans[0]?.doctor?.name ?? "",
  };
}

/** Documents a patient should still send before the visit, in words. */
function missingDocuments(a: ArrivalFull, docs: Set<string>) {
  const out: string[] = [];
  if (!docs.has("MEDICAL_REPORT")) out.push("medical reports");
  if (!docs.has("PASSPORT")) out.push(isAbroad(a.patient.country) ? "passport copy" : "ID proof");
  if (isAbroad(a.patient.country) && !a.flightDetails && !a.flightNumber && !docs.has("TRAVEL")) out.push("flight details");
  return out.length ? out.join(", ") : "nothing – thank you";
}

export async function scanPreVisit(now = new Date()) {
  return withAdvisoryLock("pre_visit", async () => {
    const cfg = await getAutomationSettings();
    const tz = cfg.officeHours.timezone;
    const arrivals = await prisma.patientArrival.findMany({
      where: { status: "CONFIRMED", expectedArrivalDate: { gte: new Date(now.getTime() - DAY), lte: new Date(now.getTime() + 8 * DAY) }, lead: { deletedAt: null } },
      select: { id: true, leadId: true, patientId: true, expectedArrivalDate: true },
    });
    let queued = 0;
    for (const a of arrivals) {
      const left = calendarDaysBetween(now, a.expectedArrivalDate, tz);
      const step = left === 7 && cfg.arrivals.t7 ? 7 : left === 3 && cfg.arrivals.t3 ? 3 : left === 1 && cfg.arrivals.t1 ? 1 : null;
      if (!step) continue;
      const dateKey = localDateKey(a.expectedArrivalDate, tz);
      const r = await scheduleAutomation("pre_visit", { leadId: a.leadId, patientId: a.patientId, arrivalId: a.id, step, dateKey }, {
        key: `auto:previsit:${a.id}:${dateKey}:t${step}`, entityType: "PatientArrival", entityId: a.id,
      });
      if (r.created) queued++;
    }
    return { queued };
  });
}

async function preVisit(p: { arrivalId: string; step: 7 | 3 | 1; dateKey: string; leadId: string }, job: { id: string; idempotencyKey: string }) {
  const cfg = await getAutomationSettings();
  const tz = cfg.officeHours.timezone;
  const a = await loadArrival(p.arrivalId);
  const base = { key: job.idempotencyKey, trigger: "SCHEDULED_DAILY", jobId: job.id, entityType: "PatientArrival", entityId: p.arrivalId, leadId: p.leadId };
  if (!a || a.status !== "CONFIRMED") return recordRun({ ...base, status: "SKIPPED", reason: "VISIT_CHANGED", summary: `Visit reminder (T-${p.step}): the visit is no longer confirmed` });
  if (localDateKey(a.expectedArrivalDate, tz) !== p.dateKey) return recordRun({ ...base, status: "SKIPPED", reason: "RESCHEDULED", summary: `Visit reminder (T-${p.step}): the visit date changed` });
  const vars = visitVars(a, tz);
  const send = (key: string, runKey: string, extra: Record<string, string> = {}) =>
    sendAutomated({ leadId: a.leadId, key, ruleKey: "pre_visit", runKey, jobId: job.id, trigger: "SCHEDULED_DAILY", entityType: "PatientArrival", entityId: a.id, vars: { ...vars, ...extra } });

  if (p.step === 7) return send("pre_visit_t7", job.idempotencyKey, { missingDocuments: missingDocuments(a, await docTypesFor(a.patientId)) });
  if (p.step === 3) return send("pre_visit_t3", job.idempotencyKey);

  const result = await send("pre_visit_t1", job.idempotencyKey);
  const traveller = isTraveller({ patientCountry: a.patient.country, patientCity: a.patient.city, hospitalCity: a.hospital?.city ?? null });
  if (pickupComplete(a)) {
    await send("pre_visit_t1_pickup", `${job.idempotencyKey}:pickup`, {
      pickupTime: fmtTime(a.pickupTime!, tz), pickupPoint: a.pickupPoint!, driverName: a.pickupDriverName!, driverPhone: a.pickupDriverPhone!, vehicleNumber: a.pickupVehicleNumber!,
    });
  } else if (a.pickupArranged || traveller) {
    // Never send half the pickup details: the patient gets the reminder without them and the coordinator a task.
    await createAutomationTask({ leadId: a.leadId, title: "Pickup details missing for tomorrow's visit", category: "AIRPORT_PICKUP", priority: "URGENT", dueAt: new Date(Date.now() + 2 * HOUR), assignTo: "coordinator", notes: "Driver name, driver phone, vehicle number, pickup point and time are needed before the pickup details are sent." });
  }
  return result;
}

// ───────────────────────── Care check-ins ─────────────────────────

/** Words in a patient's reply that mean a person should call them (pain, fever, unhappy…). Never answered by automation. */
const WORRY = /\b(pain|painful|bleed|bleeding|fever|vomit|vomiting|dizzy|dizziness|breath|breathless|swelling|swollen|infection|pus|faint|unconscious|worse|worried|scared|problem|issue|complain|complaint|unhappy|not (?:ok|okay|good|well|happy)|bad|help|urgent|emergency|doctor not|no one|nobody)\b/i;
export const looksWorrying = (text: string) => WORRY.test(text) || looksLikeEmergency(text);

async function careCheckin(p: { arrivalId: string; leadId: string; kind: "stay" | "discharge"; day: number }, job: { id: string; idempotencyKey: string }) {
  const a = await loadArrival(p.arrivalId);
  const base = { key: job.idempotencyKey, trigger: "SCHEDULED_DAILY", jobId: job.id, entityType: "PatientArrival", entityId: p.arrivalId, leadId: p.leadId };
  const wanted: ArrivalStatus[] = p.kind === "stay" ? IN_STAY : ["DISCHARGED", "DEPARTED"];
  if (!a || !wanted.includes(a.status)) return recordRun({ ...base, status: "SKIPPED", reason: "VISIT_CHANGED", summary: `Care check-in: visit status is ${a?.status.toLowerCase() ?? "unknown"}` });
  return sendAutomated({
    leadId: a.leadId, key: p.kind === "stay" ? "in_treatment_checkin" : "post_discharge_checkin", ruleKey: p.kind === "stay" ? "in_treatment_checkin" : "post_discharge",
    runKey: job.idempotencyKey, jobId: job.id, trigger: "SCHEDULED_DAILY", entityType: "PatientArrival", entityId: a.id, vars: visitVars(a, "Asia/Kolkata"),
  });
}

/** A reply within 3 days of a care check-in that sounds worrying → urgent task and alert for the coordinator. */
async function careReplyAlert(leadId: string, messageId: string) {
  const msg = await prisma.message.findUnique({ where: { id: messageId }, select: { body: true, conversationId: true } });
  if (!msg || !looksWorrying(msg.body)) return;
  const since = new Date(Date.now() - 3 * DAY);
  const checkin = await prisma.message.findFirst({
    where: { conversation: { leadId }, direction: "OUTBOUND", automationSource: { in: ["auto:in_treatment_checkin", "auto:post_discharge_checkin"] }, createdAt: { gte: since } },
    select: { id: true },
  });
  const arrival = await prisma.patientArrival.findUnique({ where: { leadId }, select: { status: true, coordinatorId: true, patient: { select: { fullName: true } }, lead: { select: { code: true } } } });
  if (!arrival || (!checkin && !IN_STAY.includes(arrival.status))) return;
  await createAutomationTask({
    leadId, title: "Call the patient now – worrying reply to the care check-in", category: "CALL_PATIENT", priority: "URGENT", dueAt: new Date(), assignTo: "coordinator", type: "CALL",
    notes: `Patient wrote: "${msg.body.slice(0, 300)}". Do not reply with medical advice; involve the treating doctor if needed.`,
  });
  const alert = { type: "automation.care", title: `Urgent: ${arrival.patient.fullName} needs a call`, body: `Worrying reply during care (${arrival.lead.code})`, link: `/inbox?c=${msg.conversationId}` };
  if (arrival.coordinatorId) await notify(arrival.coordinatorId, alert);
  else await notifyPermissionHolders("arrivals.write", alert);
  await recordRun({ key: `auto:care:alert:${messageId}`, trigger: "MESSAGE_RECEIVED", entityType: "Lead", entityId: leadId, leadId, status: "SUCCESS", summary: "Care check-in: worrying reply handed to the coordinator" });
}

/** Plans the check-ins that follow a visit status change, and drops the ones that no longer apply. */
async function onArrivalStatus(arrivalId: string, to: ArrivalStatus) {
  const cfg = await getAutomationSettings();
  const a = await prisma.patientArrival.findUnique({ where: { id: arrivalId }, select: { id: true, leadId: true, patientId: true, admissionDate: true, dischargedAt: true } });
  if (!a) return;
  const payload = { leadId: a.leadId, patientId: a.patientId, arrivalId: a.id };
  if (to === "CANCELLED") return cancelAutomations("PatientArrival", a.id, "The visit was cancelled");
  if (IN_STAY.includes(to) && cfg.arrivals.inTreatmentCheckinDay > 0) {
    const admitted = a.admissionDate ?? new Date();
    const runAt = new Date(admitted.getTime() + (cfg.arrivals.inTreatmentCheckinDay - 1) * DAY);
    await scheduleAutomation("care_checkin", { ...payload, kind: "stay", day: cfg.arrivals.inTreatmentCheckinDay }, {
      key: `auto:care:stay:${a.id}:${admitted.toISOString().slice(0, 10)}`, runAt: runAt.getTime() < Date.now() ? new Date(Date.now() + HOUR) : runAt, entityType: "PatientArrival", entityId: a.id,
    });
  }
  if (to === "DISCHARGED" || to === "DEPARTED") {
    await cancelAutomations("PatientArrival", a.id, "The patient was discharged", ["care_checkin"]).catch(() => 0);
    const discharged = a.dischargedAt ?? new Date();
    for (const day of cfg.arrivals.postDischargeDays) {
      const runAt = new Date(discharged.getTime() + day * DAY);
      if (runAt.getTime() < Date.now() - DAY) continue;
      await scheduleAutomation("care_checkin", { ...payload, kind: "discharge", day }, { key: `auto:care:discharge:${a.id}:d${day}`, runAt, entityType: "PatientArrival", entityId: a.id });
    }
  }
}

// ───────────────────────── Hospital requests ─────────────────────────

export const HOSPITAL_REQUEST_LABEL: Record<HospitalRequestKind, string> = {
  OPINION_ESTIMATE: "Opinion and estimate",
  VISA_INVITATION: "Visa invitation letter",
  ADMISSION: "Admission slot",
};

const age = (dob: Date | null) => (dob ? Math.floor((Date.now() - dob.getTime()) / (365.25 * DAY)) : null);

/** The email text. Only what the hospital needs: no passport number, phone or email of the patient. */
export function hospitalRequestText(kind: HospitalRequestKind, x: {
  hospitalName: string; contactPerson: string | null; leadCode: string; patientName: string; patientAge: number | null; gender: string | null; country: string | null;
  treatment: string | null; enquiry: string | null; attendants: number; visitDate: Date | null; attachments: number; note: string | null; senderName: string;
}) {
  const subject = `${HOSPITAL_REQUEST_LABEL[kind]} request – ${x.patientName} (${x.leadCode})`;
  const facts = [
    `Patient: ${x.patientName}${x.patientAge !== null ? `, ${x.patientAge} years` : ""}${x.gender ? `, ${x.gender.toLowerCase()}` : ""}`,
    x.country ? `Country: ${x.country}` : null,
    x.treatment ? `Treatment: ${x.treatment}` : null,
    kind !== "OPINION_ESTIMATE" && x.visitDate ? `Planned visit: ${fmtDate(x.visitDate)}` : null,
    kind === "VISA_INVITATION" ? `Attendants: ${x.attendants}` : null,
    `Our reference: ${x.leadCode}`,
  ].filter(Boolean).join("\n");
  const ask = {
    OPINION_ESTIMATE: `Could you please share the doctor's opinion and a cost estimate for this patient?${x.attachments ? ` The patient's medical reports are attached (${x.attachments} file${x.attachments > 1 ? "s" : ""}).` : ""}`,
    VISA_INVITATION: "Could you please issue the visa invitation letter for this patient and the attendants? We will share the passport copies on request.",
    ADMISSION: "Could you please confirm an admission slot for this patient around the planned date?",
  }[kind];
  const body = [
    `Dear ${x.contactPerson || `${x.hospitalName} team`},`, "", ask, "", facts,
    x.enquiry && kind === "OPINION_ESTIMATE" ? `\nPatient's enquiry: ${x.enquiry.slice(0, 600)}` : null,
    x.note ? `\n${x.note}` : null,
    "", "Please reply to this email. Thank you.", "", `Regards,\n${x.senderName}\nLWE`,
  ].filter((l) => l !== null).join("\n");
  return { subject, body };
}

export async function createHospitalRequest(user: AuthUser, leadId: string, input: { kind: HospitalRequestKind; hospitalId: string; documentIds?: string[]; note?: string | null; toEmail?: string | null }) {
  const cfg = await getAutomationSettings();
  if (!cfg.hospitalRequests.enabled || !(await ruleAllows("hospital_request")).allowed) throw ApiError.conflict("Hospital requests are turned off in Automations");
  const lead = await prisma.lead.findUniqueOrThrow({ where: { id: leadId }, include: { patient: true, treatment: { select: { name: true } }, arrival: { select: { expectedArrivalDate: true, attendants: true } } } });
  const hospital = await prisma.hospital.findUnique({ where: { id: input.hospitalId } });
  if (!hospital) throw ApiError.badRequest("Hospital not found");
  const toEmail = normalizeEmail(input.toEmail || hospital.email);
  if (!toEmail) throw ApiError.badRequest(`${hospital.name} has no email address. Add it on the hospital, or type one.`);
  const documentIds = [...new Set(input.documentIds ?? [])];
  if (documentIds.length) {
    const n = await prisma.patientDocument.count({ where: { id: { in: documentIds }, patientId: lead.patientId } });
    if (n !== documentIds.length) throw ApiError.badRequest("Attach only this patient's documents");
  }
  const { subject, body } = hospitalRequestText(input.kind, {
    hospitalName: hospital.name, contactPerson: hospital.contactPerson, leadCode: lead.code, patientName: lead.patient.fullName, patientAge: age(lead.patient.dateOfBirth),
    gender: lead.patient.gender, country: lead.patient.country, treatment: lead.treatment?.name ?? null, enquiry: lead.enquiry, attendants: lead.arrival?.attendants ?? 0,
    visitDate: lead.arrival?.expectedArrivalDate ?? null, attachments: documentIds.length, note: input.note ?? null, senderName: user.name,
  });
  const row = await prisma.hospitalRequest.create({ data: { leadId, hospitalId: hospital.id, kind: input.kind, subject, body, toEmail, documentIds, requestedById: user.id } });
  await logActivity(prisma, leadId, user.id, "NOTE", `${HOSPITAL_REQUEST_LABEL[input.kind]} request drafted for ${hospital.name}`);
  return row;
}

export async function updateHospitalRequestDraft(id: string, patch: { subject?: string; body?: string; toEmail?: string; documentIds?: string[] }) {
  const r = await prisma.hospitalRequest.findUnique({ where: { id } });
  if (!r) throw ApiError.notFound("Hospital request");
  if (!["DRAFT", "FAILED"].includes(r.status)) throw ApiError.conflict("Only a draft (or a failed request) can be edited");
  if (patch.documentIds) {
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: r.leadId }, select: { patientId: true } });
    const n = await prisma.patientDocument.count({ where: { id: { in: patch.documentIds }, patientId: lead.patientId } });
    if (n !== new Set(patch.documentIds).size) throw ApiError.badRequest("Attach only this patient's documents");
  }
  return prisma.hospitalRequest.update({ where: { id }, data: { ...patch, ...(patch.toEmail ? { toEmail: normalizeEmail(patch.toEmail) ?? r.toEmail } : {}) } });
}

/** Sending medical reports to a hospital needs a second look when the setting is on; everything else goes out now. */
export async function sendHospitalRequest(user: AuthUser, id: string) {
  const cfg = await getAutomationSettings();
  const r = await prisma.hospitalRequest.findUnique({ where: { id }, include: { hospital: { select: { name: true } }, lead: { select: { code: true, patient: { select: { fullName: true } } } } } });
  if (!r) throw ApiError.notFound("Hospital request");
  if (!["DRAFT", "FAILED"].includes(r.status)) throw ApiError.conflict(`This request is already ${r.status.toLowerCase().replace("_", " ")}`);
  const reports = r.documentIds.length ? await prisma.patientDocument.count({ where: { id: { in: r.documentIds }, type: "MEDICAL_REPORT" } }) : 0;
  if (reports && cfg.hospitalRequests.requireApproval) {
    await prisma.hospitalRequest.update({ where: { id }, data: { status: "PENDING_APPROVAL", error: null } });
    const approval = await createApproval({
      kind: "HOSPITAL_REQUEST", entityType: "HospitalRequest", entityId: r.id, leadId: r.leadId, requestedById: user.id,
      title: `Send ${r.documentIds.length} document(s) incl. medical reports to ${r.hospital.name} – ${r.lead.patient.fullName} (${r.lead.code})`,
      payload: { requestId: r.id, kind: r.kind, hospital: r.hospital.name, toEmail: r.toEmail, subject: r.subject, documents: r.documentIds.length },
    });
    return { status: "PENDING_APPROVAL" as const, approvalId: approval.id };
  }
  return deliverHospitalRequest(r.id, user);
}

export async function deliverHospitalRequest(id: string, actor: Pick<AuthUser, "id">) {
  const r = await prisma.hospitalRequest.findUniqueOrThrow({ where: { id }, include: { hospital: { select: { id: true, name: true } } } });
  if (!(await isConnected("GMAIL"))) throw new ApiError(409, "Email (Gmail) is not connected. Connect it in Settings › Channels to email hospitals.", "CHANNEL_NOT_CONNECTED");
  const docs = r.documentIds.length ? await prisma.patientDocument.findMany({ where: { id: { in: r.documentIds } } }) : [];
  const files: OutboundAttachment[] = [];
  for (const d of docs) {
    const p = documentPath(d.storageKey);
    if (!fs.existsSync(p)) throw ApiError.badRequest(`The file ${d.fileName} is missing; remove it from the request`);
    files.push({ path: p, name: d.fileName, mimeType: d.mimeType, size: d.sizeBytes });
  }
  // A hospital thread is never linked to the patient or lead: patient automations and replies must not use it.
  const conv = await prisma.conversation.create({
    data: { channel: "GMAIL", externalThreadId: `new:${r.toEmail}:hr:${r.id}:${crypto.randomBytes(3).toString("hex")}`, contactName: r.hospital.name, contactHandle: r.toEmail, subject: r.subject, assignedToId: r.requestedById ?? actor.id, status: "RESOLVED" },
  });
  const sender = await prisma.user.findUnique({ where: { id: r.requestedById ?? actor.id }, select: { name: true } });
  const msg = await sendViaChannel(actor, conv.id, r.body, files.length ? files : undefined, files.length ? docs.map((d) => ({ name: d.fileName, mimeType: d.mimeType, documentId: d.id })) as Prisma.InputJsonValue : undefined, { to: r.toEmail, subject: r.subject, ...(sender ? { blocks: { footerNote: `Prepared by ${sender.name}` } } : {}) });
  if (msg.status === "FAILED") {
    await prisma.hospitalRequest.update({ where: { id }, data: { status: "FAILED", error: (msg.errorMessage ?? "Send failed").slice(0, 500), conversationId: conv.id } });
    throw new ApiError(502, `The email to ${r.hospital.name} failed: ${msg.errorMessage ?? "unknown error"}`, "SEND_FAILED");
  }
  const now = new Date();
  const done = await prisma.hospitalRequest.update({ where: { id }, data: { status: "SENT", requestedAt: now, error: null, conversationId: conv.id } });
  await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: now, lastMessagePreview: r.subject.slice(0, 160) } });
  if (r.kind === "VISA_INVITATION") {
    const vil = await prisma.visaInvitationLetter.findFirst({ where: { leadId: r.leadId, hospitalId: r.hospitalId, status: { in: ["PENDING", "REQUESTED"] } }, orderBy: { createdAt: "desc" } });
    if (vil) await prisma.visaInvitationLetter.update({ where: { id: vil.id }, data: { status: "REQUESTED", requestedAt: now } });
    else await prisma.visaInvitationLetter.create({ data: { leadId: r.leadId, hospitalId: r.hospitalId, status: "REQUESTED", requestedAt: now, createdById: actor.id } });
  }
  await logActivity(prisma, r.leadId, actor.id, "NOTE", `${HOSPITAL_REQUEST_LABEL[r.kind]} request emailed to ${r.hospital.name}${docs.length ? ` with ${docs.length} document(s)` : ""}`);
  await recordRun({ key: `auto:hr:${r.id}:sent`, trigger: "MANUAL_BROADCAST", entityType: "HospitalRequest", entityId: r.id, leadId: r.leadId, status: "SUCCESS", summary: `Hospital request sent to ${r.hospital.name}` });
  return { status: "SENT" as const, request: done };
}

/**
 * An email from a hospital's or doctor's address (that is not a patient's) is a hospital reply: it is stored in a
 * hospital thread, linked to the latest open request, and never creates a patient or lead. Returns null when the
 * message is not from a hospital.
 */
export async function handleHospitalEmail(m: InboundMessage, conv: Conversation | null) {
  if (m.channel !== "GMAIL" || (m.direction ?? "INBOUND") !== "INBOUND" || conv?.patientId) return null;
  const email = normalizeEmail(m.email ?? m.contactHandle);
  if (!email) return null;
  if (await prisma.patient.findFirst({ where: { email }, select: { id: true } })) return null;
  const hospital = (await prisma.hospital.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true, name: true } }))
    ?? (await prisma.doctor.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { hospital: { select: { id: true, name: true } } } }))?.hospital;
  if (!hospital) return null;

  const open = await prisma.hospitalRequest.findMany({
    where: { hospitalId: hospital.id, status: { in: ["SENT", "RESPONDED"] }, requestedAt: { gte: new Date(Date.now() - 120 * DAY) } },
    orderBy: { requestedAt: "desc" }, take: 20, include: { lead: { select: { code: true } } },
  });
  const request = open.find((r) => m.subject?.includes(r.lead.code)) ?? open.find((r) => r.status === "SENT") ?? null;

  let thread = conv;
  if (!thread) {
    thread = await prisma.conversation.create({
      data: { channel: "GMAIL", externalThreadId: m.threadId, contactName: hospital.name, contactHandle: email, subject: m.subject, assignedToId: request?.requestedById ?? null },
    });
  }
  try {
    await prisma.message.create({ data: { conversationId: thread.id, direction: "INBOUND", kind: m.kind ?? "EMAIL", body: m.body, attachments: m.attachments as Prisma.InputJsonValue | undefined, status: "RECEIVED", externalId: m.externalEventId, createdAt: m.timestamp } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { duplicate: true, conversationId: thread.id };
    throw e;
  }
  await prisma.conversation.update({ where: { id: thread.id }, data: { unreadCount: { increment: 1 }, lastMessageAt: m.timestamp, lastInboundAt: m.timestamp, lastMessagePreview: m.body.slice(0, 160), status: "OPEN", ...(m.subject ? { subject: m.subject } : {}) } });
  if (request) {
    await prisma.hospitalRequest.update({ where: { id: request.id }, data: { status: "RESPONDED", respondedAt: request.respondedAt ?? m.timestamp, conversationId: thread.id } });
    await logActivity(prisma, request.leadId, null, "NOTE", `${hospital.name} replied to the ${HOSPITAL_REQUEST_LABEL[request.kind].toLowerCase()} request`, { metadata: { conversationId: thread.id, hospitalRequestId: request.id } });
    const n = { type: "hospital.reply", title: `${hospital.name} replied`, body: `${HOSPITAL_REQUEST_LABEL[request.kind]} – ${request.lead.code}`, link: `/inbox?c=${thread.id}` };
    if (request.requestedById) await notify(request.requestedById, n);
    else await notifyPermissionHolders("leads.assign", n);
  }
  realtime.conversationEvent(conv ? "message:new" : "conversation:new", { id: thread.id, assignedToId: thread.assignedToId, leadOwnerId: null });
  return { duplicate: false, conversationId: thread.id, hospitalRequestId: request?.id ?? null };
}

// ───────────────────────── Patient advisories (broadcast) ─────────────────────────

export type BroadcastFilters = { hospitalId?: string; doctorId?: string; city?: string; country?: string; statuses?: ArrivalStatus[]; from?: Date; to?: Date };
export const BROADCAST_APPROVAL_THRESHOLD = 50;

function broadcastWhere(f: BroadcastFilters): Prisma.PatientArrivalWhereInput {
  return {
    status: { in: f.statuses?.length ? f.statuses : [...UPCOMING, "ARRIVED", ...IN_STAY] },
    lead: { deletedAt: null, ...(f.doctorId ? { treatmentPlans: { some: { doctorId: f.doctorId } } } : {}) },
    ...(f.hospitalId ? { hospitalId: f.hospitalId } : {}),
    ...(f.city ? { hospital: { city: { equals: f.city, mode: "insensitive" } } } : {}),
    ...(f.country ? { patient: { country: { equals: f.country, mode: "insensitive" } } } : {}),
    ...(f.from || f.to ? { expectedArrivalDate: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}) } } : {}),
  };
}

/** Recipients with the reason each would be skipped (consent, no contact), and three rendered samples. */
export async function previewBroadcast(f: BroadcastFilters, text: string) {
  const rows = await prisma.patientArrival.findMany({
    where: broadcastWhere(f), take: 5000,
    select: { id: true, leadId: true, patientId: true, patient: { select: { fullName: true, messagingConsent: true, phone: true, whatsappNumber: true, email: true } } },
  });
  const skips: Record<string, number> = {};
  const eligible: typeof rows = [];
  for (const r of rows) {
    const decision = messagingDecision(r.patient.messagingConsent, "TRANSACTIONAL");
    const reason = !decision.allowed ? "OPTED_OUT" : !(r.patient.phone || r.patient.whatsappNumber || r.patient.email) ? "NO_CHANNEL" : null;
    if (reason) skips[reason] = (skips[reason] ?? 0) + 1;
    else eligible.push(r);
  }
  const samples = eligible.slice(0, 3).map((r) => {
    const first = r.patient.fullName.trim().replace(/^(dr|mr|mrs|ms|miss)\.?\s+/i, "").split(/\s+/)[0];
    return { patient: r.patient.fullName, text: `Hello ${first}, an important update about your visit: ${text} Your coordinator will contact you if anything changes for you.` };
  });
  return { matched: rows.length, eligible, recipients: eligible.length, skipped: skips, samples };
}

export async function broadcastAdvisory(user: AuthUser, input: { filters: BroadcastFilters; text: string; dryRun: boolean; urgent?: boolean }) {
  if (!(await ruleAllows("advisory")).allowed) throw ApiError.conflict("Patient advisories are turned off in Automations");
  const preview = await previewBroadcast(input.filters, input.text);
  const summary = { matched: preview.matched, recipients: preview.recipients, skipped: preview.skipped, samples: preview.samples };
  if (input.dryRun) return { dryRun: true, ...summary };
  if (!preview.recipients) throw ApiError.badRequest("No patient matches these filters (or none can be messaged)");
  const broadcastId = `bc_${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;
  const payload = { broadcastId, text: input.text, urgent: !!input.urgent, filters: input.filters, leadIds: preview.eligible.map((r) => r.leadId) };
  if (preview.recipients > BROADCAST_APPROVAL_THRESHOLD) {
    const approval = await createApproval({
      kind: "BROADCAST", entityType: "Broadcast", entityId: broadcastId, requestedById: user.id,
      title: `Patient advisory to ${preview.recipients} patients`, payload: { ...summary, text: input.text, urgent: !!input.urgent }, secret: payload,
    });
    return { dryRun: false, status: "PENDING_APPROVAL", approvalId: approval.id, broadcastId, ...summary };
  }
  const queued = await queueBroadcast(payload, user.id);
  return { dryRun: false, status: "QUEUED", broadcastId, queued, ...summary };
}

async function queueBroadcast(p: { broadcastId: string; text: string; urgent: boolean; leadIds: string[] }, actorId: string) {
  let queued = 0;
  const leads = await prisma.lead.findMany({ where: { id: { in: p.leadIds } }, select: { id: true, patientId: true } });
  for (const [i, l] of leads.entries()) {
    // Spread out (2 s apart) so a large advisory never bursts past the provider's limits; the hourly cap still applies.
    const r = await scheduleAutomation("advisory", { leadId: l.id, patientId: l.patientId, broadcastId: p.broadcastId, text: p.text, urgent: p.urgent }, {
      key: `auto:broadcast:${p.broadcastId}:${l.id}`, runAt: new Date(Date.now() + i * 2000), entityType: "Broadcast", entityId: p.broadcastId,
    });
    if (r.created) queued++;
  }
  await recordRun({ key: `auto:broadcast:${p.broadcastId}`, trigger: "MANUAL_BROADCAST", entityType: "Broadcast", entityId: p.broadcastId, status: "SUCCESS", summary: `Patient advisory queued for ${queued} patients`, details: { actorId, text: p.text.slice(0, 500) } });
  return queued;
}

// ───────────────────────── Wiring ─────────────────────────

type ArrivalJob = { leadId: string; patientId: string; arrivalId: string };

export function registerCareWorkflows() {
  onAutomationEvent("ARRIVAL_CONFIRMED", "visit_checklist", async (e) => {
    const a = await prisma.patientArrival.findUnique({ where: { id: e.entityId }, select: { id: true, leadId: true, patientId: true, checklistCreatedAt: true } });
    if (!a || a.checklistCreatedAt) return;
    await scheduleAutomation("visit_checklist", { leadId: a.leadId, patientId: a.patientId, arrivalId: a.id }, { key: `auto:visit:checklist:${a.id}`, entityType: "PatientArrival", entityId: a.id });
  });
  onAutomationEvent("ARRIVAL_STATUS_CHANGED", "care_plan", (e) => onArrivalStatus(e.entityId, (e.data as { to: ArrivalStatus }).to));
  onAutomationEvent("MESSAGE_RECEIVED", "care_reply", async (e) => {
    const d = e.data as { messageId?: string; kind?: string } | undefined;
    if (e.leadId && d?.messageId && d.kind !== "CALL_LOG") await careReplyAlert(e.leadId, d.messageId);
  });

  defineAutomationJob<ArrivalJob>("visit_checklist", true, (p, job) => createVisitChecklist(p.arrivalId, job.idempotencyKey, job.id));
  defineAutomationJob<ArrivalJob & { step: 7 | 3 | 1; dateKey: string }>("pre_visit", false, (p, job) => preVisit(p, job));
  defineAutomationJob<ArrivalJob & { kind: "stay" | "discharge"; day: number }>("care_checkin", false, (p, job) => careCheckin(p, job));
  defineAutomationJob<{ leadId: string; broadcastId: string; text: string; urgent: boolean }>("advisory", false, (p, job) =>
    sendAutomated({ leadId: p.leadId, key: "patient_advisory", ruleKey: "advisory", runKey: job.idempotencyKey, jobId: job.id, trigger: "MANUAL_BROADCAST", entityType: "Broadcast", entityId: p.broadcastId, vars: { advisory: p.text }, urgent: p.urgent }));

  registerApprovalKind("HOSPITAL_REQUEST", {
    title: "Send medical reports to a hospital",
    permissions: ["leads.update"],
    apply: async (a, _secret, reviewer) => {
      const r = await deliverHospitalRequest(a.entityId, reviewer);
      return { status: r.status, requestId: a.entityId };
    },
    onReject: async (a) => {
      await prisma.hospitalRequest.updateMany({ where: { id: a.entityId, status: "PENDING_APPROVAL" }, data: { status: "DRAFT" } });
    },
  });
  registerApprovalKind("BROADCAST", {
    title: "Large patient advisory",
    permissions: ["automation.broadcast"],
    requireDifferentReviewer: true,
    apply: async (a, secret, reviewer) => {
      if (!secret) throw ApiError.badRequest("This advisory can no longer be sent; create it again");
      const queued = await queueBroadcast(secret as { broadcastId: string; text: string; urgent: boolean; leadIds: string[] }, reviewer.id);
      return { queued };
    },
  });
}

/** Called by the arrival controller after a create / update (never fails the request). */
export function arrivalEventsFor(before: { status: ArrivalStatus } | null, after: { id: string; leadId: string; patientId: string; status: ArrivalStatus; updatedAt: Date }, emit: (t: "ARRIVAL_CONFIRMED" | "ARRIVAL_STATUS_CHANGED", e: { leadId: string; patientId: string; entityType: string; entityId: string; eventId: string; data?: Record<string, unknown> }) => void) {
  const base = { leadId: after.leadId, patientId: after.patientId, entityType: "PatientArrival", entityId: after.id };
  if (before && before.status === after.status) return;
  if (before) emit("ARRIVAL_STATUS_CHANGED", { ...base, eventId: `arrival:${after.id}:${after.status}:${after.updatedAt.getTime()}`, data: { from: before.status, to: after.status } });
  if (after.status === "CONFIRMED") emit("ARRIVAL_CONFIRMED", { ...base, eventId: `arrival:${after.id}:confirmed` });
  else if (!before && IN_STAY.includes(after.status)) emit("ARRIVAL_STATUS_CHANGED", { ...base, eventId: `arrival:${after.id}:${after.status}:${after.updatedAt.getTime()}`, data: { from: null, to: after.status } });
}

