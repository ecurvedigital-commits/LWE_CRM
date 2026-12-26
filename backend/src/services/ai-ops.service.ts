import type { LeadStatus, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { redisStatus } from "../config/redis.js";
import { stageOf } from "../config/pipeline.js";
import { ApiError } from "../utils/errors.js";
import { aiConfigured } from "./ai-client.service.js";
import { enqueueJob } from "./job-queue.service.js";
import { logActivity, syncNextFollowUp } from "./lead.service.js";

// ───────────────────────── Onboarded patients ─────────────────────────

/** Quote sent onwards: the patient is being onboarded. */
export const ONBOARDED_STATUSES: LeadStatus[] = ["TP_SHARED", "VIL_PENDING", "VIL_SHARED", "ARRIVAL", "TREATMENT_IN_PROGRESS", "TREATMENT_DONE"];

const onboardingInclude = {
  patient: { select: { id: true, code: true, fullName: true, country: true, phone: true, whatsappNumber: true, email: true, passportNumber: true, preferredLanguage: true, messagingConsent: true } },
  owner: { select: { id: true, name: true } },
  treatment: { select: { name: true } },
  hospital: { select: { name: true } },
  documents: { select: { type: true } },
  treatmentPlans: { select: { status: true } },
  visaLetters: { select: { status: true } },
  arrival: { select: { status: true, expectedArrivalDate: true, flightDetails: true, pickupArranged: true, accommodation: true } },
  followUps: { where: { status: "PENDING" as const }, select: { id: true, title: true, category: true, dueAt: true, priority: true } },
} satisfies Prisma.LeadInclude;

type OnboardingLead = Prisma.LeadGetPayload<{ include: typeof onboardingInclude }>;

type Item = { key: string; label: string; category: string; done: boolean };

const TASK_TITLE: Record<string, string> = {
  hospital: "Assign a hospital", reports: "Collect medical reports", quote: "Share the treatment plan / quote", passport: "Collect passport copy",
  vil: "Issue and share the visa invitation letter", travel: "Get flight details", pickup: "Arrange airport pickup", postcare: "Post-care check-in call",
};

/**
 * What the patient still needs, read only from CRM records (never guessed). Documents uploaded to the patient
 * count even if they were attached to another lead.
 */
export function onboardingChecklist(lead: OnboardingLead, patientDocTypes: Set<string>): Item[] {
  const docs = new Set([...lead.documents.map((d) => d.type), ...patientDocTypes]);
  const s = lead.status;
  const after = (statuses: LeadStatus[]) => statuses.includes(s);
  const items: Item[] = [
    { key: "treatment", label: "Treatment recorded", category: "OTHER", done: !!lead.treatment },
    { key: "hospital", label: "Hospital assigned", category: "ASSIGN_HOSPITAL", done: !!lead.hospital },
    { key: "reports", label: "Medical reports received", category: "COLLECT_REPORTS", done: docs.has("MEDICAL_REPORT") },
    { key: "quote", label: "Treatment plan / quote shared", category: "SEND_QUOTE", done: lead.treatmentPlans.some((p) => p.status === "SHARED" || p.status === "ACCEPTED") },
    { key: "passport", label: "Passport copy received", category: "COLLECT_PASSPORT", done: docs.has("PASSPORT") || !!lead.patient.passportNumber },
    { key: "vil", label: "Visa invitation letter shared", category: "VISA_LETTER", done: lead.visaLetters.some((v) => v.status === "SHARED" || v.status === "ISSUED") },
  ];
  if (after(["VIL_SHARED", "ARRIVAL", "TREATMENT_IN_PROGRESS", "TREATMENT_DONE"]) || lead.arrival) {
    items.push(
      { key: "travel", label: "Flight details received", category: "TRAVEL_DETAILS", done: !!lead.arrival?.flightDetails || docs.has("TRAVEL") },
      { key: "pickup", label: "Airport pickup arranged", category: "AIRPORT_PICKUP", done: !!lead.arrival?.pickupArranged },
    );
  }
  if (s === "TREATMENT_DONE") items.push({ key: "postcare", label: "Post-care check-in", category: "POST_CARE_CHECKIN", done: false });
  return items;
}

async function patientDocTypes(patientIds: string[]) {
  const rows = await prisma.patientDocument.findMany({ where: { patientId: { in: patientIds } }, select: { patientId: true, type: true } });
  const map = new Map<string, Set<string>>();
  for (const r of rows) map.set(r.patientId, (map.get(r.patientId) ?? new Set()).add(r.type));
  return map;
}

function present(lead: OnboardingLead, docTypes: Set<string>) {
  const checklist = onboardingChecklist(lead, docTypes);
  return {
    id: lead.id, code: lead.code, status: lead.status, stage: stageOf(lead.status), patient: lead.patient, owner: lead.owner,
    treatment: lead.treatment?.name ?? null, hospital: lead.hospital?.name ?? null, arrival: lead.arrival,
    checklist, missing: checklist.filter((i) => !i.done), openTasks: lead.followUps,
  };
}

export async function listOnboarded(scope: Prisma.LeadWhereInput) {
  const leads = await prisma.lead.findMany({ where: { ...scope, status: { in: ONBOARDED_STATUSES } }, include: onboardingInclude, orderBy: { statusChangedAt: "desc" }, take: 100 });
  const docs = await patientDocTypes(leads.map((l) => l.patientId));
  return leads.map((l) => present(l, docs.get(l.patientId) ?? new Set()));
}

/**
 * Creates the next tasks for an onboarded patient (one per missing item, never duplicated) and, when the AI is
 * connected, asks it for a message draft about the most important missing item. The draft always waits for staff.
 */
export async function planOnboarding(scope: Prisma.LeadWhereInput, leadId: string, userId: string) {
  const lead = await prisma.lead.findFirst({ where: { ...scope, id: leadId }, include: onboardingInclude });
  if (!lead) throw ApiError.notFound("Lead");
  if (!ONBOARDED_STATUSES.includes(lead.status)) throw ApiError.badRequest("Only onboarded patients (quote sent onwards) have an onboarding plan");
  const docs = (await patientDocTypes([lead.patientId])).get(lead.patientId) ?? new Set();
  const view = present(lead, docs);
  const open = new Set(lead.followUps.map((f) => f.category).filter(Boolean));
  const created: string[] = [];
  for (const item of view.missing) {
    if (item.category === "OTHER" || open.has(item.category)) continue;
    await prisma.followUp.create({
      data: { leadId, assignedToId: lead.ownerId ?? userId, createdById: userId, type: "OTHER", title: TASK_TITLE[item.key] ?? item.label, category: item.category, priority: item.key === "pickup" || item.key === "vil" ? "HIGH" : "MEDIUM", source: "AI", dueAt: new Date(Date.now() + 24 * 3_600_000) },
    });
    open.add(item.category);
    created.push(item.label);
  }
  if (created.length) {
    await syncNextFollowUp(prisma, leadId);
    await logActivity(prisma, leadId, userId, "FOLLOWUP_SCHEDULED", `Onboarding plan: tasks created for ${created.join(", ")}`, { metadata: { ai: true, onboarding: true } });
  }
  let draftQueued = false;
  const conv = await prisma.conversation.findFirst({ where: { leadId, channel: { in: ["WHATSAPP", "GMAIL"] } }, orderBy: { lastMessageAt: "desc" } });
  if (view.missing.length && conv && (await aiConfigured())) {
    const instruction = `Onboarding message. The patient is at stage "${view.stage.label}". Items the CRM shows as missing: ${view.missing.map((m) => m.label.toLowerCase()).join("; ")}. Write one short, friendly message that asks only for the single most important missing item the patient can provide (not items the team must do). Do not create tasks for items already listed. Do not invent dates, names or prices.`;
    const day = new Date().toISOString().slice(0, 10);
    const r = await enqueueJob("ai.onboarding", { leadId, conversationId: conv.id, patientId: lead.patientId, instruction }, { idempotencyKey: `ai.onboarding:${leadId}:${day}` });
    draftQueued = r.created;
  }
  return { ...view, tasksCreated: created, draftQueued, needsConversation: !conv };
}

// ───────────────────────── Dashboard ─────────────────────────

/** Claude requests by purpose, most expensive first. */
async function usageByFeature(since: Date) {
  const rows = await prisma.aiUsage.groupBy({ by: ["feature", "reused"], where: { createdAt: { gte: since } }, _count: true, _sum: { inputTokens: true, cachedTokens: true, outputTokens: true, costUsd: true } });
  const out = new Map<string, { feature: string; calls: number; reused: number; inputTokens: number; cachedTokens: number; outputTokens: number; usd: number }>();
  for (const r of rows) {
    const f = out.get(r.feature) ?? { feature: r.feature, calls: 0, reused: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, usd: 0 };
    if (r.reused) f.reused += r._count; else f.calls += r._count;
    f.inputTokens += r._sum.inputTokens ?? 0; f.cachedTokens += r._sum.cachedTokens ?? 0; f.outputTokens += r._sum.outputTokens ?? 0; f.usd += Number(r._sum.costUsd ?? 0);
    out.set(r.feature, f);
  }
  return [...out.values()].sort((a, b) => b.usd - a.usd);
}

export async function aiDashboard(days: number) {
  const since = new Date(Date.now() - days * 24 * 3_600_000);
  const [byStatus, auto, dryRun, analyses, handoffs, emergencies, analysisCost, draftCost, revived, conversions, jobs, followUpsSent] = await Promise.all([
    prisma.aiDraft.groupBy({ by: ["status"], where: { createdAt: { gte: since } }, _count: true }),
    prisma.aiDraft.count({ where: { createdAt: { gte: since }, status: "SENT", autoSent: true, dryRun: false } }),
    prisma.aiDraft.count({ where: { createdAt: { gte: since }, dryRun: true } }),
    prisma.aiAnalysis.count({ where: { createdAt: { gte: since } } }),
    prisma.aiAnalysis.count({ where: { createdAt: { gte: since }, handoff: true } }),
    prisma.aiAnalysis.count({ where: { createdAt: { gte: since }, emergency: true } }),
    prisma.aiAnalysis.aggregate({ where: { createdAt: { gte: since } }, _sum: { costUsd: true, inputTokens: true, outputTokens: true } }),
    prisma.aiDraft.aggregate({ where: { createdAt: { gte: since } }, _sum: { costUsd: true, inputTokens: true, outputTokens: true } }),
    prisma.leadActivity.count({ where: { createdAt: { gte: since }, type: "STATUS_CHANGED", metadata: { path: ["revived"], equals: true } } }),
    // Conversions among leads the AI worked on: reached Arrival or later in the period.
    prisma.lead.count({ where: { convertedAt: { gte: since }, aiDrafts: { some: {} } } }),
    prisma.job.groupBy({ by: ["status"], where: { createdAt: { gte: since } }, _count: true }),
    prisma.leadActivity.count({ where: { createdAt: { gte: since }, type: "MESSAGE", metadata: { path: ["followUpRule"], equals: true } } }),
  ]);
  // CRM Assistant chats keep a running total, so chats active in the period are counted whole.
  const chatCost = await prisma.copilotChat.aggregate({ where: { updatedAt: { gte: since } }, _sum: { costUsd: true, inputTokens: true, outputTokens: true } });
  const count = (s: string) => byStatus.find((r) => r.status === s)?._count ?? 0;
  const sent = count("SENT");
  return {
    days,
    replies: { drafted: byStatus.reduce((a, r) => a + r._count, 0), pending: count("PENDING"), sent: sent - dryRun, autoSent: auto, approvedSent: Math.max(0, sent - dryRun - auto), rejected: count("REJECTED"), failed: count("FAILED"), skipped: count("SKIPPED"), dryRun },
    messagesRead: analyses, handoffs, emergencies, revivedLeads: revived, conversions, followUpsSent,
    jobs: Object.fromEntries(jobs.map((j) => [j.status, j._count])),
    usage: await usageByFeature(since),
    redis: redisStatus(),
    cost: {
      usd: Number(analysisCost._sum.costUsd ?? 0) + Number(draftCost._sum.costUsd ?? 0) + Number(chatCost._sum.costUsd ?? 0),
      inputTokens: (analysisCost._sum.inputTokens ?? 0) + (draftCost._sum.inputTokens ?? 0) + (chatCost._sum.inputTokens ?? 0),
      outputTokens: (analysisCost._sum.outputTokens ?? 0) + (draftCost._sum.outputTokens ?? 0) + (chatCost._sum.outputTokens ?? 0),
      assistantChatUsd: Number(chatCost._sum.costUsd ?? 0),
    },
  };
}

// ───────────────────────── Timeline ─────────────────────────

/** Everything the AI did for one lead, newest first: readings, drafts and AI/rule activity. */
export async function leadAiTimeline(leadId: string) {
  const [analyses, drafts, activities] = await Promise.all([
    prisma.aiAnalysis.findMany({ where: { leadId }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, createdAt: true, language: true, intent: true, urgency: true, stage: true, summary: true, confidence: true, interested: true, handoff: true, handoffReason: true, emergency: true } }),
    prisma.aiDraft.findMany({ where: { leadId }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, createdAt: true, kind: true, body: true, language: true, riskLevel: true, status: true, autoSent: true, dryRun: true, error: true, rejectionReason: true, proposedActions: true, reviewedAt: true } }),
    prisma.leadActivity.findMany({
      where: { leadId, OR: [{ metadata: { path: ["ai"], equals: true } }, { metadata: { path: ["followUpRule"], equals: true } }, { metadata: { path: ["automatic"], equals: true } }] },
      orderBy: { createdAt: "desc" }, take: 50, select: { id: true, createdAt: true, type: true, description: true },
    }),
  ]);
  return [
    ...analyses.map((a) => ({ kind: "analysis" as const, at: a.createdAt, ...a })),
    ...drafts.map(({ kind: draftKind, ...d }) => ({ kind: "draft" as const, draftKind, at: d.createdAt, ...d })),
    ...activities.map((a) => ({ kind: "activity" as const, at: a.createdAt, ...a })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
}
