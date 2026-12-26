import type Anthropic from "@anthropic-ai/sdk";
import { prisma } from "../config/prisma.js";
import { stageOf } from "../config/pipeline.js";
import { isRealName } from "../utils/phone.js";

/**
 * Builds what Claude sees about a lead. Data minimisation: first name, country, language, journey stage,
 * treatment and hospital names, which documents exist (not their content), recent messages and approved
 * knowledge. Never phone numbers, emails, passport numbers, dates of birth or internal notes.
 */

const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 1500;

export const firstName = (full: string) => full.trim().replace(/^(dr|mr|mrs|ms|miss)\.?\s+/i, "").split(/\s+/)[0] ?? full;

/** Escapes angle brackets so message text cannot close or open the tags that mark it as data. */
const asData = (s: string) => s.replace(/</g, "‹").replace(/>/g, "›");

export async function leadContext(leadId: string, conversationId?: string) {
  const lead = await prisma.lead.findUniqueOrThrow({
    where: { id: leadId },
    include: {
      patient: { select: { fullName: true, country: true, preferredLanguage: true, documents: { select: { type: true } } } },
      treatment: { select: { name: true } },
      hospital: { select: { name: true, city: true } },
      treatmentPlans: { select: { status: true } },
      visaLetters: { select: { status: true } },
      arrival: { select: { status: true, expectedArrivalDate: true, pickupArranged: true } },
    },
  });
  const messages = await prisma.message.findMany({
    where: conversationId ? { conversationId } : { conversation: { leadId } },
    orderBy: { createdAt: "desc" },
    take: MAX_MESSAGES,
    select: { direction: true, body: true, kind: true, createdAt: true, attachments: true },
  });
  const docTypes = [...new Set(lead.patient.documents.map((d) => d.type))];
  const profile = {
    // A WhatsApp contact without a profile name is stored under the phone number, which is never sent.
    patient_first_name: isRealName(lead.patient.fullName) ? firstName(lead.patient.fullName) : "unknown",
    country: lead.patient.country ?? "unknown",
    preferred_language: lead.patient.preferredLanguage ?? "unknown",
    journey_stage: stageOf(lead.status).label,
    treatment: lead.treatment?.name ?? "not chosen yet",
    hospital: lead.hospital ? `${lead.hospital.name}, ${lead.hospital.city}` : "not assigned yet",
    documents_received: docTypes.length ? docTypes : ["none"],
    treatment_plan: lead.treatmentPlans.map((t) => t.status).join(", ") || "none",
    visa_invitation_letter: lead.visaLetters.map((v) => v.status).join(", ") || "none",
    arrival: lead.arrival ? { status: lead.arrival.status, expected: lead.arrival.expectedArrivalDate.toISOString().slice(0, 10), pickup_arranged: lead.arrival.pickupArranged } : "not planned",
  };
  const transcript = messages
    .reverse()
    .filter((m) => m.kind !== "INTERNAL_NOTE")
    .map((m) => {
      const who = m.direction === "INBOUND" ? "patient" : "us";
      const files = Array.isArray(m.attachments) && m.attachments.length ? ` [attached ${m.attachments.length} file(s)]` : "";
      return `<message from="${who}" at="${m.createdAt.toISOString()}">${asData(m.body.slice(0, MAX_MESSAGE_CHARS))}${files}</message>`;
    })
    .join("\n");
  return { lead, profile, transcript };
}

/** Approved, active knowledge items, plus the active treatment and hospital catalogue (names only, no prices). */
export async function knowledgeBase() {
  const [items, treatments, hospitals] = await Promise.all([
    prisma.knowledgeItem.findMany({ where: { approved: true, active: true }, orderBy: [{ category: "asc" }, { title: "asc" }], take: 200 }),
    prisma.treatment.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { name: true, category: true, description: true }, take: 200 }),
    prisma.hospital.findMany({ where: { status: "ACTIVE" }, orderBy: [{ name: "asc" }, { city: "asc" }], select: { name: true, city: true, accreditations: true, departments: true }, take: 100 }),
  ]);
  const kb = items.map((i) => `<item id="${i.id}" category="${i.category}" title="${asData(i.title)}">${asData(i.content)}</item>`).join("\n");
  const catalogue = [
    ...treatments.map((t) => `- Treatment: ${t.name} (${t.category})${t.description ? `: ${t.description}` : ""}`),
    ...hospitals.map((h) => `- Hospital: ${h.name}, ${h.city}${h.accreditations.length ? ` (${h.accreditations.join(", ")})` : ""}`),
  ].join("\n");
  return { kb, catalogue, ids: new Set(items.map((i) => i.id)) };
}

/**
 * One user turn holding the context as clearly marked data. Knowledge and catalogue are the same for every patient, so
 * they come first and are cached at Anthropic: later calls pay about a twentieth for them. Anything about the patient
 * must stay after them, or the cache never matches.
 */
export function contextMessage(parts: { profile: unknown; transcript: string; kb?: string; catalogue?: string; task: string; ttl?: "1h" }): Anthropic.Beta.BetaMessageParam {
  const shared = [
    parts.kb !== undefined ? `<approved_knowledge>\n${parts.kb || "(no approved items yet)"}\n</approved_knowledge>` : "",
    parts.catalogue !== undefined ? `<catalogue>\n${parts.catalogue || "(empty)"}\n</catalogue>` : "",
  ].filter(Boolean).join("\n\n");
  const patient = [
    `<lead_profile>\n${JSON.stringify(parts.profile, null, 2)}\n</lead_profile>`,
    `<conversation>\n${parts.transcript || "(no messages yet)"}\n</conversation>`,
    parts.task,
  ].join("\n\n");
  if (!shared) return { role: "user", content: patient };
  return { role: "user", content: [
    { type: "text", text: shared, cache_control: { type: "ephemeral", ...(parts.ttl ? { ttl: parts.ttl } : {}) } },
    { type: "text", text: patient },
  ] };
}
