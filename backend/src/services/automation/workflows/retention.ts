import crypto from "node:crypto";
import type { LeadStatus } from "@prisma/client";
import { env } from "../../../config/env.js";
import { logger } from "../../../config/logger.js";
import { prisma } from "../../../config/prisma.js";
import { getAdapter } from "../../../integrations/registry.js";
import type { AuthUser } from "../../../models/types.js";
import { sha256 } from "../../../utils/crypto.js";
import { ApiError } from "../../../utils/errors.js";
import { canReceiveMail } from "../../../utils/mail-domain.js";
import { automationState } from "../../ai-settings.service.js";
import { getCredentials, isConnected } from "../../integration.service.js";
import { leadInclude, logActivity } from "../../lead.service.js";
import { notify, notifyPermissionHolders } from "../../notification.service.js";
import { realtime } from "../../../realtime/socket.js";
import { localDateKey, zonedParts } from "../conditions.js";
import { emitAutomationEvent, onAutomationEvent } from "../events.js";
import { defineAutomationJob } from "../jobs.js";
import { cancelAutomationsForLead, scheduleAutomation, withAdvisoryLock } from "../queue.js";
import { ruleAllows } from "../rules.js";
import { recordRun } from "../run-log.js";
import { sendAutomated } from "../send.js";
import { getAutomationSettings } from "../settings.js";
import { createAutomationTask } from "../tasks.js";
import { TOUCHPOINTS } from "../touchpoints.js";
import { digestHtml, digestWhatsApp } from "./digest-email.js";
import { sendOwnerWhatsApp } from "./owner-whatsapp.js";
import { PermanentJobError } from "../../job-queue.service.js";

/**
 * Retention: feedback after the visit (4–5★ → review links, 1–3★ → sensitive case + escalation), referral codes after
 * a 5★ rating, birthday / treatment anniversary / festival greetings (opted-in patients only, never for sensitive
 * cases), and the morning and evening digest for managers.
 */

const DAY = 86_400_000;
const CLOSED: LeadStatus[] = ["DROPPED", "INVALID", "OPTED_OUT", "DEAD"];
const FEEDBACK_VALID_DAYS = 30;
const MARKETING_KEYS = TOUCHPOINTS.filter((t) => t.marketing).map((t) => t.key);

/** Where patients open public links: the first configured frontend origin (CORS_ORIGINS), preferring https. */
export function publicAppUrl() {
  const origins = env.CORS_ORIGINS.split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean);
  return origins.find((o) => o.startsWith("https://")) ?? origins[0] ?? "";
}

// ───────────────────────── Feedback ─────────────────────────

export async function scanFeedback(now = new Date()) {
  return withAdvisoryLock("feedback", async () => {
    const cfg = await getAutomationSettings();
    if (!cfg.feedback.enabled) return { queued: 0 };
    const before = new Date(now.getTime() - cfg.feedback.sendDaysAfterDischarge * DAY);
    const arrivals = await prisma.patientArrival.findMany({
      where: { status: { in: ["DISCHARGED", "DEPARTED"] }, dischargedAt: { lte: before, gte: new Date(before.getTime() - 30 * DAY) }, lead: { deletedAt: null, sensitiveCase: false } },
      select: { id: true, leadId: true, patientId: true },
    });
    let queued = 0;
    for (const a of arrivals) {
      if (await prisma.patientFeedback.findUnique({ where: { arrivalId: a.id }, select: { id: true } })) continue;
      const r = await scheduleAutomation("feedback_request", { leadId: a.leadId, patientId: a.patientId, arrivalId: a.id }, { key: `auto:feedback:${a.id}`, entityType: "PatientArrival", entityId: a.id });
      if (r.created) queued++;
    }
    return { queued };
  });
}

/**
 * Creates (or refreshes) the feedback record and sends the link. A retry before sending gets a new token: the old
 * one was never delivered. A possibly-delivered send is never retried automatically (NEEDS_REVIEW).
 */
async function sendFeedbackRequest(p: { leadId: string; arrivalId: string }, job: { id: string; idempotencyKey: string }) {
  const existing = await prisma.patientFeedback.findUnique({ where: { arrivalId: p.arrivalId } });
  if (existing?.status === "SUBMITTED") return recordRun({ key: job.idempotencyKey, trigger: "SCHEDULED_DAILY", jobId: job.id, entityType: "PatientArrival", entityId: p.arrivalId, leadId: p.leadId, status: "SKIPPED", reason: "ALREADY_DONE", summary: "Feedback: already answered" });
  const lead = await prisma.lead.findUniqueOrThrow({ where: { id: p.leadId }, select: { patientId: true } });
  const token = crypto.randomBytes(24).toString("base64url");
  const data = { tokenHash: sha256(token), sentAt: new Date(), expiresAt: new Date(Date.now() + FEEDBACK_VALID_DAYS * DAY), status: "SENT" as const };
  const fb = existing
    ? await prisma.patientFeedback.update({ where: { id: existing.id }, data })
    : await prisma.patientFeedback.create({ data: { ...data, leadId: p.leadId, patientId: lead.patientId, arrivalId: p.arrivalId } });
  return sendAutomated({
    leadId: p.leadId, key: "feedback_request", ruleKey: "feedback", runKey: job.idempotencyKey, jobId: job.id, trigger: "SCHEDULED_DAILY", entityType: "Feedback", entityId: fb.id,
    vars: { feedbackLink: `${publicAppUrl()}/p/feedback/${token}` },
  });
}

const feedbackByToken = (token: string) =>
  prisma.patientFeedback.findUnique({
    where: { tokenHash: sha256(token) },
    include: { lead: { select: { id: true, deletedAt: true, patient: { select: { fullName: true } }, hospital: { select: { name: true } }, treatment: { select: { name: true } } } } },
  });

/** What the public feedback page shows: first name and hospital only. */
export async function publicFeedback(token: string) {
  const fb = await feedbackByToken(token);
  if (!fb || fb.lead.deletedAt || fb.expiresAt < new Date()) return null;
  return {
    firstName: fb.lead.patient.fullName.trim().replace(/^(dr|mr|mrs|ms|miss)\.?\s+/i, "").split(/\s+/)[0],
    hospital: fb.lead.hospital?.name ?? null, treatment: fb.lead.treatment?.name ?? null,
    submitted: fb.status === "SUBMITTED", rating: fb.status === "SUBMITTED" ? fb.rating : null,
  };
}

export async function submitFeedback(token: string, input: { rating: number; comment?: string | null }) {
  const fb = await feedbackByToken(token);
  if (!fb || fb.lead.deletedAt || fb.expiresAt < new Date()) throw ApiError.notFound("Feedback link");
  // Claim: only the first answer counts (double clicks, two tabs).
  const { count } = await prisma.patientFeedback.updateMany({ where: { id: fb.id, status: "SENT" }, data: { status: "SUBMITTED", rating: input.rating, comment: input.comment?.slice(0, 2000) || null, submittedAt: new Date() } });
  if (!count) throw ApiError.conflict("Thank you, your feedback was already received");
  await logActivity(prisma, fb.leadId, null, "NOTE", `Patient feedback: ${input.rating}★${input.comment ? ` – "${input.comment.slice(0, 200)}"` : ""}`, { metadata: { feedbackId: fb.id, rating: input.rating } });
  emitAutomationEvent("FEEDBACK_SUBMITTED", { leadId: fb.leadId, patientId: fb.patientId, entityType: "Feedback", entityId: fb.id, eventId: `feedback:${fb.id}`, data: { rating: input.rating } });
  return { rating: input.rating };
}

/** 1–3★: the case becomes sensitive (no feedback, greetings or marketing), marketing jobs stop, and a person calls. */
async function escalateLowRating(feedbackId: string) {
  const fb = await prisma.patientFeedback.findUniqueOrThrow({ where: { id: feedbackId }, include: { lead: { select: { id: true, code: true, ownerId: true, patient: { select: { fullName: true } } } } } });
  if (fb.escalatedAt) return;
  await prisma.$transaction([
    prisma.lead.update({ where: { id: fb.leadId }, data: { sensitiveCase: true } }),
    prisma.patientFeedback.update({ where: { id: fb.id }, data: { escalatedAt: new Date() } }),
  ]);
  await cancelAutomationsForLead(fb.leadId, `Low rating (${fb.rating}★): marketing stopped`, [...new Set(MARKETING_KEYS.map(jobTypeForKey).filter((t) => t !== null))] as string[]);
  await logActivity(prisma, fb.leadId, null, "NOTE", `Marked sensitive case automatically after a ${fb.rating}★ rating`, { metadata: { automation: true, feedbackId: fb.id } });
  await createAutomationTask({ leadId: fb.leadId, title: `Call the patient about their ${fb.rating}★ rating`, category: "CALL_PATIENT", priority: "URGENT", dueAt: new Date(), notes: fb.comment ? `Patient wrote: "${fb.comment.slice(0, 500)}"` : undefined });
  await notifyPermissionHolders("leads.assign", { type: "feedback.low", title: `Low rating: ${fb.rating}★`, body: `${fb.lead.patient.fullName} (${fb.lead.code})`, link: `/leads/${fb.leadId}` });
  realtime.leadEvent("lead:updated", await prisma.lead.findUniqueOrThrow({ where: { id: fb.leadId }, include: leadInclude }));
}

/** Job types that carry a marketing message (touchpoint key → job type). */
function jobTypeForKey(key: string) {
  if (key.startsWith("tp_")) return key.startsWith("tp_expiry") ? "tp_expiry" : key === "tp_viewed_prompt" ? "tp_viewed" : "tp_followup";
  if (key === "referral_offer") return "referral";
  if (key.startsWith("wish_") || key === "treatment_anniversary" || key === "festival_greeting") return "wish";
  if (key === "feedback_request") return "feedback_request";
  if (key === "review_invite") return "review_invite";
  return null;
}

function reviewLinks(cfg: Awaited<ReturnType<typeof getAutomationSettings>>) {
  return [cfg.feedback.googleReviewUrl, cfg.feedback.trustpilotUrl, cfg.feedback.otherReviewUrl].map((u) => u.trim()).filter((u) => /^https:\/\//.test(u));
}

// ───────────────────────── Referral ─────────────────────────

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I

export function newReferralCode(prefix: string) {
  const bytes = crypto.randomBytes(5);
  return `${prefix}-${[...bytes].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join("")}`;
}

/** Codes in a message: PREFIX-XXXXX (case-insensitive, dash optional). */
export function findReferralCodes(text: string, prefix: string) {
  const re = new RegExp(`\\b${prefix}-?([${CODE_CHARS}]{5})\\b`, "gi");
  return [...text.matchAll(re)].map((m) => `${prefix}-${m[1].toUpperCase()}`);
}

async function ensureReferralCode(leadId: string, prefix: string) {
  const lead = await prisma.lead.findUniqueOrThrow({ where: { id: leadId }, select: { referralCode: true } });
  if (lead.referralCode) return lead.referralCode;
  for (let i = 0; i < 5; i++) {
    const code = newReferralCode(prefix);
    try {
      await prisma.lead.update({ where: { id: leadId }, data: { referralCode: code } });
      return code;
    } catch (e) {
      if ((e as { code?: string }).code !== "P2002") throw e;
    }
  }
  throw new Error("Could not create a unique referral code");
}

/** A new enquiry that quotes a referral code is linked to the referring lead (once). */
async function attributeReferral(leadId: string, text: string) {
  const cfg = await getAutomationSettings();
  const codes = findReferralCodes(text, cfg.referral.codePrefix);
  if (!codes.length) return;
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, select: { id: true, code: true, patientId: true, referredByLeadId: true, patient: { select: { fullName: true } } } });
  if (!lead || lead.referredByLeadId) return;
  const referrer = await prisma.lead.findFirst({ where: { referralCode: { in: codes }, id: { not: lead.id }, patientId: { not: lead.patientId } }, select: { id: true, code: true, ownerId: true, referralCode: true, patient: { select: { fullName: true } } } });
  if (!referrer) return;
  await prisma.lead.update({ where: { id: lead.id }, data: { referredByLeadId: referrer.id } });
  await logActivity(prisma, lead.id, null, "NOTE", `Referred by ${referrer.patient.fullName} (${referrer.code}) – code ${referrer.referralCode}`, { metadata: { automation: true, referrerLeadId: referrer.id } });
  await logActivity(prisma, referrer.id, null, "NOTE", `Referred a new patient: ${lead.patient.fullName} (${lead.code})`, { metadata: { automation: true, referredLeadId: lead.id } });
  if (referrer.ownerId) await notify(referrer.ownerId, { type: "referral.new", title: "New referral", body: `${referrer.patient.fullName} referred ${lead.patient.fullName}`, link: `/leads/${lead.id}` });
  await recordRun({ key: `auto:referral:attr:${lead.id}`, trigger: "LEAD_CREATED", entityType: "Lead", entityId: lead.id, leadId: lead.id, status: "SUCCESS", summary: `Referral linked to ${referrer.code}` });
}

// ───────────────────────── Greetings ─────────────────────────

/** Latest open lead of each patient (greetings are sent through it). */
async function openLeadFor(patientId: string) {
  return prisma.lead.findFirst({ where: { patientId, deletedAt: null, status: { notIn: CLOSED } }, orderBy: { lastActivityAt: "desc" }, select: { id: true, sensitiveCase: true } })
    ?? prisma.lead.findFirst({ where: { patientId, deletedAt: null, status: { notIn: ["OPTED_OUT", "INVALID"] } }, orderBy: { lastActivityAt: "desc" }, select: { id: true, sensitiveCase: true } });
}

export async function scanWishes(now = new Date()) {
  return withAdvisoryLock("wishes", async () => {
    const cfg = await getAutomationSettings();
    const tz = cfg.officeHours.timezone;
    const today = zonedParts(now, tz);
    const dateKey = localDateKey(now, tz);
    let queued = 0;
    const queue = async (key: string, leadId: string, patientId: string, wish: string, vars: Record<string, string> = {}, i = 0) => {
      const r = await scheduleAutomation("wish", { leadId, patientId, wish, vars }, { key, entityType: "Patient", entityId: patientId, runAt: new Date(now.getTime() + i * 2000) });
      if (r.created) queued++;
    };

    if (cfg.wishes.birthday) {
      const rows = await prisma.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Patient" WHERE "dateOfBirth" IS NOT NULL AND "messagingConsent" = 'OPTED_IN'
          AND EXTRACT(MONTH FROM "dateOfBirth") = ${today.month} AND EXTRACT(DAY FROM "dateOfBirth") = ${today.day}`;
      for (const r of rows) {
        const lead = await openLeadFor(r.id);
        if (lead && !lead.sensitiveCase) await queue(`auto:wish:birthday:${r.id}:${today.year}`, lead.id, r.id, "wish_birthday");
      }
    }
    if (cfg.wishes.treatmentAnniversary) {
      const from = new Date(now.getTime() - 366 * DAY);
      const to = new Date(now.getTime() - 364 * DAY);
      const arrivals = await prisma.patientArrival.findMany({ where: { dischargedAt: { gte: from, lte: to }, lead: { deletedAt: null, sensitiveCase: false }, patient: { messagingConsent: "OPTED_IN" } }, select: { id: true, leadId: true, patientId: true, dischargedAt: true } });
      for (const a of arrivals) {
        const d = zonedParts(a.dischargedAt!, tz);
        if (d.month === today.month && d.day === today.day) await queue(`auto:wish:anniv:${a.id}:${today.year}`, a.leadId, a.patientId, "treatment_anniversary");
      }
    }
    if (cfg.wishes.festivals) {
      for (const f of cfg.wishes.festivalCalendar.filter((x) => x.date === dateKey)) {
        const countries = f.countries.map((c) => c.toLowerCase());
        const patients = await prisma.patient.findMany({ where: { messagingConsent: "OPTED_IN", isDemo: false }, select: { id: true, country: true } });
        let i = 0;
        for (const p of patients) {
          if (countries.length && !countries.includes((p.country ?? "").toLowerCase())) continue;
          const lead = await openLeadFor(p.id);
          if (!lead || lead.sensitiveCase) continue;
          await queue(`auto:wish:festival:${f.date}:${sha256(f.name).slice(0, 8)}:${p.id}`, lead.id, p.id, "festival_greeting", { festival: f.name }, i++);
        }
      }
    }
    return { queued };
  });
}

const WISH_RULE: Record<string, string> = { wish_birthday: "wish_birthday", treatment_anniversary: "wish_anniversary", festival_greeting: "wish_festival" };

// ───────────────────────── Digest ─────────────────────────

type CountRow = { label: string; value: number };
export type LeadReport = { day: string; total: number; bySource: CountRow[]; byStatus: CountRow[]; leads: { id: string; code: string; name: string; phone: string | null; source: string; status: string; owner: string | null }[]; more: number };
export type Digest = {
  kind: "morning" | "evening"; title: string;
  /** What the report covers, e.g. "Sat, 26 Dec 2026, until 8:00 pm". */
  period: string;
  /** Messages, replies and follow-ups in that period. */
  activity: CountRow[];
  /** Overdue follow-ups and those due in the next 24 hours, oldest first. */
  followUps: { leadId: string; name: string; code: string; what: string; due: string; overdue: boolean; owner: string | null }[];
  moreFollowUps: number;
  /** Leads whose status moved in the period, and money received (one line per currency). */
  deals: { leadId: string; name: string; code: string; from: string; to: string }[];
  moreDeals: number;
  received: string[];
  lines: { label: string; value: number; link: string }[]; leadReport: LeadReport; text: string;
};

const REPORT_LIST_LIMIT = 60;
/** "TP_SHARED" → "Treatment plan shared", "VIL_PENDING" → "Visa letter pending". */
const statusLabel = (code: string) => {
  const s = code.replace(/^TP_/, "TREATMENT_PLAN_").replace(/^VIL_/, "VISA_LETTER_");
  return s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ");
};
export const CHANNEL_LABEL: Record<string, string> = { WHATSAPP: "WhatsApp", INSTAGRAM: "Instagram", FACEBOOK: "Facebook", GMAIL: "Gmail", WEBSITE: "Website", PHONE: "Phone", MANUAL: "Added by staff" };

/** Local midnight (office time zone) of the day `now` falls in, `daysBack` days earlier. */
function localDayStart(now: Date, tz: string, daysBack = 0) {
  const p = zonedParts(now, tz);
  const start = new Date(Math.floor(now.getTime() / 60_000) * 60_000 - p.minutes * 60_000);
  return new Date(start.getTime() - daysBack * DAY);
}

/** Leads created in one local day: totals by source and by current status, plus the list. */
export async function buildLeadReport(from: Date, to: Date, tz: string): Promise<LeadReport> {
  const where = { deletedAt: null, isDemo: false, createdAt: { gte: from, lt: to } };
  const [total, rows] = await Promise.all([
    prisma.lead.count({ where }),
    prisma.lead.findMany({
      where, orderBy: { createdAt: "desc" }, take: 500,
      select: { id: true, code: true, channel: true, status: true, source: { select: { name: true } }, patient: { select: { fullName: true, phone: true, whatsappNumber: true } }, owner: { select: { name: true } } },
    }),
  ]);
  const tally = (key: (r: (typeof rows)[number]) => string) => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
    return [...m].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  };
  const sourceOf = (r: (typeof rows)[number]) => r.source?.name || CHANNEL_LABEL[r.channel] || statusLabel(r.channel);
  return {
    day: localDateKey(from, tz),
    total,
    bySource: tally(sourceOf),
    byStatus: tally((r) => statusLabel(r.status)),
    leads: rows.slice(0, REPORT_LIST_LIMIT).map((r) => ({ id: r.id, code: r.code, name: r.patient.fullName, phone: r.patient.phone ?? r.patient.whatsappNumber, source: sourceOf(r), status: statusLabel(r.status), owner: r.owner?.name ?? null })),
    more: Math.max(0, total - REPORT_LIST_LIMIT),
  };
}

function leadReportText(r: LeadReport, heading: string) {
  if (!r.total) return `${heading}: no new leads.`;
  const list = r.leads.map((l, i) => `  ${i + 1}. ${l.code} · ${l.name} · ${l.source} · ${l.status}${l.owner ? ` · ${l.owner}` : " · not assigned"}`);
  return [
    `${heading}: ${r.total}`,
    "",
    "By source:",
    ...r.bySource.map((s) => `  • ${s.label}: ${s.value}`),
    "",
    "Status now:",
    ...r.byStatus.map((s) => `  • ${s.label}: ${s.value}`),
    "",
    "Leads (newest first):",
    ...list,
    ...(r.more ? [`  … and ${r.more} more in the CRM`] : []),
  ].join("\n");
}

const FOLLOW_UP_LIMIT = 25;

/** Messages in and out, and follow-ups done, between two moments. */
async function buildActivity(from: Date, to: Date): Promise<CountRow[]> {
  const createdAt = { gte: from, lt: to };
  const [rows, ai, followUpsDone] = await Promise.all([
    prisma.message.findMany({
      where: { createdAt, kind: { notIn: ["INTERNAL_NOTE", "SYSTEM", "CALL_LOG"] }, status: { notIn: ["FAILED", "QUEUED"] }, conversation: { isDemo: false } },
      select: { direction: true, conversation: { select: { channel: true } } },
    }),
    prisma.message.count({ where: { createdAt, direction: "OUTBOUND", automationSource: { startsWith: "ai" }, status: { notIn: ["FAILED", "QUEUED"] } } }),
    prisma.followUp.count({ where: { status: "COMPLETED", completedAt: createdAt } }),
  ]);
  const count = (direction: string, ...channels: string[]) => rows.filter((r) => r.direction === direction && channels.includes(r.conversation.channel)).length;
  return [
    { label: "Emails received", value: count("INBOUND", "GMAIL") },
    { label: "WhatsApp messages received", value: count("INBOUND", "WHATSAPP") },
    { label: "Instagram and Facebook messages received", value: count("INBOUND", "INSTAGRAM", "FACEBOOK") },
    { label: "Emails sent", value: count("OUTBOUND", "GMAIL") },
    { label: "WhatsApp messages sent", value: count("OUTBOUND", "WHATSAPP") },
    { label: "Replies written by AI", value: ai },
    { label: "Follow-ups completed", value: followUpsDone },
  ];
}

const DEAL_LIMIT = 40;

/** Status changes (the latest per lead) and payments received between two moments. Leads that only went quiet are left out. */
async function buildDeals(from: Date, to: Date) {
  const window = { gte: from, lt: to };
  const [changes, payments] = await Promise.all([
    prisma.leadActivity.findMany({
      where: { type: "STATUS_CHANGED", createdAt: window, toStatus: { notIn: ["DORMANT", "DEAD", "INVALID", "OPTED_OUT"] }, lead: { deletedAt: null, isDemo: false } },
      orderBy: { createdAt: "asc" }, take: 1000,
      select: { leadId: true, fromStatus: true, toStatus: true, lead: { select: { code: true, patient: { select: { fullName: true } } } } },
    }),
    prisma.payment.groupBy({ by: ["currency"], where: { direction: "RECEIVED", status: "PROCESSED", receivedAt: window, lead: { deletedAt: null, isDemo: false } }, _sum: { amount: true }, _count: { _all: true } }),
  ]);
  const byLead = new Map<string, Digest["deals"][number]>();
  for (const c of changes) {
    if (!c.toStatus) continue;
    const first = byLead.get(c.leadId);
    byLead.delete(c.leadId); // the newest change goes last
    byLead.set(c.leadId, { leadId: c.leadId, name: c.lead.patient.fullName, code: c.lead.code, from: first?.from ?? (c.fromStatus ? statusLabel(c.fromStatus) : "—"), to: statusLabel(c.toStatus) });
  }
  const all = [...byLead.values()].reverse();
  return {
    deals: all.slice(0, DEAL_LIMIT), moreDeals: Math.max(0, all.length - DEAL_LIMIT),
    received: payments.map((p) => `${p.currency} ${Number(p._sum.amount ?? 0).toLocaleString("en-IN")} (${p._count._all} payment${p._count._all === 1 ? "" : "s"})`),
  };
}

async function dueFollowUps(now: Date, tz: string) {
  const where = { status: "PENDING" as const, dueAt: { lt: new Date(now.getTime() + DAY) }, lead: { deletedAt: null, isDemo: false } };
  const [total, rows] = await Promise.all([
    prisma.followUp.count({ where }),
    prisma.followUp.findMany({
      where, orderBy: { dueAt: "asc" }, take: FOLLOW_UP_LIMIT,
      select: { type: true, title: true, dueAt: true, assignedTo: { select: { name: true } }, lead: { select: { id: true, code: true, patient: { select: { fullName: true } } } } },
    }),
  ]);
  return {
    followUps: rows.map((f) => ({
      leadId: f.lead.id, name: f.lead.patient.fullName, code: f.lead.code, what: f.title || statusLabel(f.type), overdue: f.dueAt < now, owner: f.assignedTo?.name ?? null,
      due: f.dueAt.toLocaleString("en-IN", { timeZone: tz, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }),
    })),
    moreFollowUps: Math.max(0, total - rows.length),
  };
}

export async function buildDigest(kind: "morning" | "evening", now = new Date()): Promise<Digest> {
  const since = new Date(now.getTime() - DAY);
  const tz = (await getAutomationSettings()).officeHours.timezone;
  // Evening: today's leads so far. Morning: all of yesterday's leads.
  const reportFrom = localDayStart(now, tz, kind === "morning" ? 1 : 0);
  const reportTo = kind === "morning" ? localDayStart(now, tz) : now;
  const endOfTomorrow = new Date(now.getTime() + 2 * DAY);
  const [newLeads, untouched, hot, dueToday, overdue, arrivals, approvals, failed, payments, overdueDues] = await Promise.all([
    prisma.lead.count({ where: { deletedAt: null, isDemo: false, createdAt: { gte: since } } }),
    prisma.lead.count({ where: { deletedAt: null, isDemo: false, status: "NEW_LEAD", firstResponseAt: null, createdAt: { gte: new Date(now.getTime() - 7 * DAY) } } }),
    prisma.lead.count({ where: { deletedAt: null, leadTier: "HOT", status: { notIn: CLOSED } } }),
    prisma.followUp.count({ where: { status: "PENDING", dueAt: { gte: now, lt: new Date(now.getTime() + DAY) } } }),
    prisma.followUp.count({ where: { status: "PENDING", dueAt: { lt: now } } }),
    prisma.patientArrival.count({ where: { status: { in: ["EXPECTED", "CONFIRMED"] }, expectedArrivalDate: { gte: new Date(now.getTime() - DAY / 2), lt: endOfTomorrow } } }),
    prisma.automationApproval.count({ where: { status: "PENDING" } }),
    prisma.automationRun.count({ where: { status: "FAILED", createdAt: { gte: since } } }),
    prisma.payment.count({ where: { direction: "RECEIVED", status: "PROCESSED", receivedAt: { gte: since } } }),
    prisma.paymentDue.count({ where: { status: { in: ["OPEN", "PARTIALLY_PAID"] }, dueDate: { lt: now } } }),
  ]);
  const [leadReport, activity, due, deals] = await Promise.all([buildLeadReport(reportFrom, reportTo, tz), buildActivity(reportFrom, reportTo), dueFollowUps(now, tz), buildDeals(reportFrom, reportTo)]);
  const lines = kind === "morning"
    ? [
        { label: "New leads in the last 24 hours", value: newLeads, link: "/leads" },
        { label: "New leads nobody has answered", value: untouched, link: "/leads?status=NEW_LEAD" },
        { label: "Hot leads open", value: hot, link: "/leads" },
        { label: "Follow-ups due today", value: dueToday, link: "/follow-ups" },
        { label: "Overdue follow-ups", value: overdue, link: "/follow-ups" },
        { label: "Visits today and tomorrow", value: arrivals, link: "/arrivals" },
        { label: "Approvals waiting", value: approvals, link: "/automations?tab=approvals" },
        { label: "Overdue patient payments", value: overdueDues, link: "/accounts" },
      ]
    : [
        { label: "New leads today", value: newLeads, link: "/leads" },
        { label: "Still unanswered", value: untouched, link: "/leads?status=NEW_LEAD" },
        { label: "Overdue follow-ups", value: overdue, link: "/follow-ups" },
        { label: "Payments received", value: payments, link: "/accounts" },
        { label: "Automations failed or needing review", value: failed, link: "/automations?tab=runs" },
        { label: "Approvals waiting", value: approvals, link: "/automations?tab=approvals" },
        { label: "Visits tomorrow", value: arrivals, link: "/arrivals" },
      ];
  const day = reportFrom.toLocaleDateString("en-IN", { timeZone: tz, weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const period = kind === "morning" ? `${day}, full day` : `${day}, until ${now.toLocaleTimeString("en-IN", { timeZone: tz, hour: "numeric", minute: "2-digit" })}`;
  const title = `LWE CRM report – ${day}`;
  const heading = `${kind === "morning" ? "Yesterday's new leads" : "Today's new leads"} (${leadReport.day})`;
  const text = `${title}\n${period}\n\n${activity.map((a) => `• ${a.label}: ${a.value}`).join("\n")}\n\n${lines.map((l) => `• ${l.label}: ${l.value}`).join("\n")}\n\n${leadReportText(leadReport, heading)}\n\nDeals and status changes:\n${[...deals.received.map((r) => `  • Received ${r}`), ...deals.deals.map((d) => `  • ${d.name} (${d.code}): ${d.from} → ${d.to}`)].join("\n") || "  None."}\n\nFollow-ups:\n${due.followUps.map((f) => `  • ${f.name} (${f.code}) · ${f.what} · ${f.due}${f.overdue ? " · overdue" : ""}`).join("\n") || "  None due."}\n\nOpen the CRM for details.`;
  return { kind, title, period, activity, ...due, ...deals, lines, leadReport, text };
}

/** Recipients: those chosen in settings, else everyone who assigns leads (managers). */
async function digestRecipients() {
  const cfg = await getAutomationSettings();
  if (cfg.digest.recipientUserIds.length) {
    return prisma.user.findMany({ where: { id: { in: cfg.digest.recipientUserIds }, isActive: true }, select: { id: true, email: true, name: true } });
  }
  return prisma.user.findMany({ where: { isActive: true, role: { permissions: { some: { permission: { key: "leads.assign" } } } } }, select: { id: true, email: true, name: true } });
}

/** Staff email through the connected Gmail account (never stored as a patient conversation). */
export async function sendStaffEmail(to: string, subject: string, body: string, html?: string) {
  if (!(await canReceiveMail(to))) throw new PermanentJobError(`${to} is not a real mailbox (its domain takes no email)`);
  const adapter = getAdapter("GMAIL");
  if (!adapter?.send) throw new Error("Email sending is not available");
  const { creds } = await getCredentials("GMAIL");
  await adapter.send(creds, { threadId: `new:digest:${Date.now()}`, contactHandle: to, subject, exactSubject: true, html }, body);
}

export async function sendDigest(kind: "morning" | "evening", runKey: string, jobId?: string) {
  const cfg = await getAutomationSettings();
  const digest = await buildDigest(kind);
  const recipients = await digestRecipients();
  const channels = cfg.digest.channels;
  const staffEmails = new Set(recipients.map((u) => u.email?.toLowerCase()).filter(Boolean));
  const extraEmails = [...new Set([...cfg.leadAlert.emails, ...cfg.digest.extraEmails])].filter((e) => !staffEmails.has(e));
  const emailOk = channels.includes("EMAIL") && (await isConnected("GMAIL"));
  let inApp = 0;
  let emails = 0;
  const failures: string[] = [];
  const html = digestHtml(digest, publicAppUrl());
  const notMailboxes: string[] = [];
  for (const u of recipients) {
    if (channels.includes("IN_APP")) { await notify(u.id, { type: "automation.digest", title: digest.title, body: digest.lines.filter((l) => l.value).map((l) => `${l.label}: ${l.value}`).join(" · ") || "Nothing needs attention.", link: "/dashboard" }); inApp++; }
    // Some CRM logins are only a user name in the form of an email address: mail there would bounce.
    if (emailOk && u.email && !(await canReceiveMail(u.email))) notMailboxes.push(u.email);
    else if (emailOk && u.email) {
      try { await sendStaffEmail(u.email, digest.title, digest.text, html); emails++; } catch (e) { failures.push((e as Error).message.slice(0, 120)); }
    }
  }
  // Extra addresses get the email whatever "Send by" says: they have no CRM login to see it in-app.
  const gmailOk = extraEmails.length > 0 && (emailOk || (await isConnected("GMAIL")));
  for (const to of gmailOk ? extraEmails : []) {
    try { await sendStaffEmail(to, digest.title, digest.text, html); emails++; } catch (e) { failures.push((e as Error).message.slice(0, 120)); }
  }
  // The owner's WhatsApp: the full report inside WhatsApp's 24-hour window, otherwise the approved template.
  const wa = digestWhatsApp(digest, publicAppUrl());
  let whatsapp = 0;
  for (const to of cfg.digest.ownerWhatsapp ? new Set(cfg.leadAlert.whatsappNumbers) : []) {
    try { await sendOwnerWhatsApp(to, wa.text, { name: cfg.digest.whatsappTemplate, language: cfg.digest.whatsappTemplateLanguage, params: wa.params }, true); whatsapp++; }
    catch (e) { failures.push(`${to}: ${(e as Error).message.slice(0, 200)}`); }
  }
  const notes = [notMailboxes.length ? `not emailed, no real mailbox: ${notMailboxes.join(", ")}` : null, ...failures.slice(0, 3), (channels.includes("EMAIL") || extraEmails.length) && !emailOk && !gmailOk ? "email skipped: Gmail is not connected" : null].filter(Boolean);
  await recordRun({ key: runKey, jobId, trigger: "SCHEDULED_DAILY", entityType: "System", entityId: `digest:${kind}`, status: failures.length && !inApp && !emails && !whatsapp ? "FAILED" : "SUCCESS", summary: `${kind === "morning" ? "Morning" : "Evening"} digest: ${inApp} in-app, ${emails} email, ${whatsapp} WhatsApp`, details: { notes, failures: failures.slice(0, 5), lines: digest.lines, leads: { total: digest.leadReport.total, bySource: digest.leadReport.bySource, byStatus: digest.leadReport.byStatus } } });
  return { ...digest, recipients: recipients.length, inApp, emails, whatsapp, notes };
}

export async function scanDigest(now = new Date()) {
  return withAdvisoryLock("digest", async () => {
    const cfg = await getAutomationSettings();
    if (!(await ruleAllows("digest")).allowed || (await automationState()).paused) return { queued: 0 };
    const tz = cfg.officeHours.timezone;
    const p = zonedParts(now, tz);
    const minutes = p.minutes;
    const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    let queued = 0;
    for (const kind of ["morning", "evening"] as const) {
      const enabled = kind === "morning" ? cfg.digest.morningEnabled : cfg.digest.eveningEnabled;
      const at = toMin(kind === "morning" ? cfg.digest.morningTime : cfg.digest.eveningTime);
      // Due from its time until 3 hours later (a server that was down at 09:00 still sends it at 10:30, not at night).
      if (!enabled || minutes < at || minutes > at + 180) continue;
      const r = await scheduleAutomation("digest", { kind }, { key: `auto:digest:${kind}:${p.dateKey}`, entityType: "System", entityId: `digest:${kind}` });
      if (r.created) queued++;
    }
    return { queued };
  });
}

// ───────────────────────── Wiring ─────────────────────────

export function registerRetentionWorkflows() {
  onAutomationEvent("FEEDBACK_SUBMITTED", "feedback_outcome", async (e) => {
    const cfg = await getAutomationSettings();
    const fb = await prisma.patientFeedback.findUnique({ where: { id: e.entityId }, select: { id: true, rating: true, leadId: true, patientId: true } });
    if (!fb?.rating) return;
    const payload = { leadId: fb.leadId, patientId: fb.patientId, feedbackId: fb.id };
    if (fb.rating <= 3) {
      await escalateLowRating(fb.id);
      if (cfg.feedback.lowRatingApology) await scheduleAutomation("feedback_apology", payload, { key: `auto:feedback:apology:${fb.id}`, entityType: "Feedback", entityId: fb.id });
      return;
    }
    if (reviewLinks(cfg).length) await scheduleAutomation("review_invite", payload, { key: `auto:feedback:review:${fb.id}`, entityType: "Feedback", entityId: fb.id });
    if (fb.rating === 5 && cfg.referral.enabled) {
      await scheduleAutomation("referral", payload, { key: `auto:referral:${fb.leadId}`, entityType: "Lead", entityId: fb.leadId, runAt: new Date(Date.now() + cfg.referral.delayDays * DAY) });
    }
  });

  onAutomationEvent("LEAD_CREATED", "referral_attribution", async (e) => {
    if (!e.leadId) return;
    const lead = await prisma.lead.findUnique({ where: { id: e.leadId }, select: { enquiry: true, notes: true } });
    if (lead) await attributeReferral(e.leadId, `${lead.enquiry ?? ""} ${lead.notes ?? ""}`);
  });
  onAutomationEvent("MESSAGE_RECEIVED", "referral_attribution", async (e) => {
    const messageId = (e.data as { messageId?: string } | undefined)?.messageId;
    if (!e.leadId || !messageId) return;
    const msg = await prisma.message.findUnique({ where: { id: messageId }, select: { body: true } });
    if (msg) await attributeReferral(e.leadId, msg.body);
  });

  defineAutomationJob<{ leadId: string; arrivalId: string }>("feedback_request", false, (p, job) => sendFeedbackRequest(p, job));

  defineAutomationJob<{ leadId: string; feedbackId: string }>("review_invite", false, async (p, job) => {
    const cfg = await getAutomationSettings();
    const links = reviewLinks(cfg);
    return sendAutomated({ leadId: p.leadId, key: "review_invite", ruleKey: "feedback", runKey: job.idempotencyKey, jobId: job.id, trigger: "FEEDBACK_SUBMITTED", entityType: "Feedback", entityId: p.feedbackId, vars: { reviewLink: links.join(" ") }, urgent: true });
  });

  defineAutomationJob<{ leadId: string; feedbackId: string }>("feedback_apology", false, (p, job) =>
    // The patient just answered: replying now is expected, so the send window does not apply. The case is sensitive, so only this non-marketing apology can go out.
    sendAutomated({ leadId: p.leadId, key: "low_rating_apology", ruleKey: "feedback", runKey: job.idempotencyKey, jobId: job.id, trigger: "FEEDBACK_SUBMITTED", entityType: "Feedback", entityId: p.feedbackId, urgent: true }));

  defineAutomationJob<{ leadId: string; feedbackId: string }>("referral", false, async (p, job) => {
    const cfg = await getAutomationSettings();
    const base = { key: job.idempotencyKey, trigger: "FEEDBACK_SUBMITTED", jobId: job.id, entityType: "Lead", entityId: p.leadId, leadId: p.leadId };
    if (!cfg.referral.enabled) return recordRun({ ...base, status: "SKIPPED", reason: "SETTING_OFF", summary: "Referral offer: off in settings" });
    if (!(await ruleAllows("referral")).allowed) return recordRun({ ...base, status: "SKIPPED", reason: "RULE_OFF", summary: "Referral offer: rule is off" });
    const code = await ensureReferralCode(p.leadId, cfg.referral.codePrefix);
    return sendAutomated({ leadId: p.leadId, key: "referral_offer", ruleKey: "referral", runKey: job.idempotencyKey, jobId: job.id, trigger: "FEEDBACK_SUBMITTED", vars: { referralCode: code, referralOffer: cfg.referral.offerText } });
  });

  defineAutomationJob<{ leadId: string; wish: string; vars: Record<string, string> }>("wish", false, (p, job) =>
    sendAutomated({ leadId: p.leadId, key: p.wish, ruleKey: WISH_RULE[p.wish] ?? p.wish, runKey: job.idempotencyKey, jobId: job.id, trigger: "SCHEDULED_DAILY", vars: p.vars }));

  defineAutomationJob<{ kind: "morning" | "evening" }>("digest", true, (p, job) => sendDigest(p.kind, job.idempotencyKey, job.id));
}

/** "Send now" from Automations: the digest goes to the configured recipients immediately. */
export async function sendDigestNow(user: AuthUser, kind: "morning" | "evening") {
  const out = await sendDigest(kind, `auto:digest:${kind}:manual:${Date.now()}`);
  logger.info({ kind, by: user.id }, "Digest sent manually");
  return out;
}
