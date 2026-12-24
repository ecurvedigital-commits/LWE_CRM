import type { MessagingConsent } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { ApiError } from "../utils/errors.js";
import { cancelQueuedJobsForPatient } from "./job-queue.service.js";
import { CONVERTED, logActivity, syncNextFollowUp } from "./lead.service.js";
import { notify } from "./notification.service.js";

/**
 * Opt-out keywords. A message opts the patient out only when it is one of these and nothing else
 * (case, spaces and punctuation ignored), so "please stop the reminders for Tuesday" does not.
 */
const STOP_KEYWORDS = new Set([
  "stop", "stop all", "stopall", "unsubscribe", "opt out", "optout", "opt-out",
  "stop messages", "stop messaging", "no more messages",
  "توقف", "الغاء الاشتراك", // Arabic
  "стоп", "отписаться", // Russian
  "arrêter", "arreter", "arrêt", "arret", // French
  "রোকো", "बंद करो", "रोकें", // Bengali / Hindi
]);

export function isStopMessage(body: string | null | undefined) {
  if (!body) return false;
  const normalised = body.normalize("NFC").toLowerCase().replace(/[\s.!?,;:'"()\u0964-]+$/u, "").replace(/^[\s.!?,;:'"()]+/u, "").replace(/\s+/g, " ").trim();
  return STOP_KEYWORDS.has(normalised);
}

/**
 * Records a permanent opt-out: consent OPTED_OUT, open (not yet converted) leads move to OPTED_OUT,
 * pending automatic messages and queued jobs are cancelled, and the lead owner is told.
 */
export async function optOutPatient(patientId: string, source: string, actorUserId: string | null = null) {
  const patient = await prisma.patient.findUnique({ where: { id: patientId }, select: { id: true, fullName: true, messagingConsent: true } });
  if (!patient) throw ApiError.notFound("Patient");
  if (patient.messagingConsent === "OPTED_OUT") return { alreadyOptedOut: true, leadIds: [] as string[] };

  const now = new Date();
  const leads = await prisma.lead.findMany({ where: { patientId, deletedAt: null }, select: { id: true, code: true, status: true, ownerId: true } });
  await prisma.$transaction(async (tx) => {
    await tx.patient.update({ where: { id: patientId }, data: { messagingConsent: "OPTED_OUT", consentSource: source, consentUpdatedAt: now } });
    for (const lead of leads) {
      // A patient already travelling or in treatment keeps their journey status; only messaging stops.
      if (!CONVERTED.includes(lead.status) && !["DROPPED", "INVALID", "OPTED_OUT"].includes(lead.status)) {
        await tx.lead.update({ where: { id: lead.id }, data: { status: "OPTED_OUT", statusChangedAt: now } });
        await logActivity(tx, lead.id, actorUserId, "STATUS_CHANGED", `Patient opted out of messages (${source})`, { fromStatus: lead.status, toStatus: "OPTED_OUT" });
      } else {
        await logActivity(tx, lead.id, actorUserId, "NOTE", `Patient opted out of messages (${source}); journey status kept`);
      }
      await tx.followUp.updateMany({
        where: { leadId: lead.id, status: "PENDING", autoSend: true },
        data: { status: "CANCELLED", outcome: "Patient opted out of messages", completedAt: now },
      });
      await syncNextFollowUp(tx, lead.id);
    }
    await cancelQueuedJobsForPatient(patientId, "Patient opted out of messages", tx);
  });
  for (const ownerId of new Set(leads.map((l) => l.ownerId).filter(Boolean))) {
    await notify(ownerId, { type: "patient.opted_out", title: "Patient opted out", body: `${patient.fullName} asked not to be messaged. Automatic messages to them are stopped.`, link: leads[0] ? `/leads/${leads[0].id}` : undefined });
  }
  return { alreadyOptedOut: false, leadIds: leads.map((l) => l.id) };
}

/**
 * Staff change a patient's consent. Opting back in after an opt-out needs `ai.manage` (an admin)
 * and a recorded source, because the patient previously asked to stop.
 */
export async function setConsent(patientId: string, consent: MessagingConsent, source: string, actor: { id: string; canManageAi: boolean }) {
  const patient = await prisma.patient.findUnique({ where: { id: patientId }, select: { messagingConsent: true } });
  if (!patient) throw ApiError.notFound("Patient");
  if (consent === "OPTED_OUT") return optOutPatient(patientId, source, actor.id).then(() => prisma.patient.findUniqueOrThrow({ where: { id: patientId } }));
  if (patient.messagingConsent === "OPTED_OUT" && !actor.canManageAi) {
    throw ApiError.forbidden("This patient opted out. Only an admin can record a new opt-in.");
  }
  return prisma.patient.update({ where: { id: patientId }, data: { messagingConsent: consent, consentSource: source, consentUpdatedAt: new Date() } });
}

/**
 * REPLY: answering a patient who wrote to us. OUTREACH: anything we start (follow-ups, re-engagement,
 * campaigns, greetings), which needs a recorded opt-in. TRANSACTIONAL: information about the patient's own
 * appointment, visit, payment or refund. Nothing is ever sent to an opted-out patient.
 */
export type SendPurpose = "REPLY" | "OUTREACH" | "TRANSACTIONAL";

export function messagingDecision(consent: MessagingConsent, purpose: SendPurpose): { allowed: true } | { allowed: false; reason: string } {
  if (consent === "OPTED_OUT") return { allowed: false, reason: "The patient opted out of messages" };
  if (purpose === "OUTREACH" && consent !== "OPTED_IN") return { allowed: false, reason: "The patient has not opted in to proactive messages" };
  return { allowed: true };
}
