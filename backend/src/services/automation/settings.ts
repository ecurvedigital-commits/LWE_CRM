import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { ApiError } from "../../utils/errors.js";
import { normalizePhone } from "../../utils/phone.js";

/**
 * Automation configuration (Automations › Settings). One row, validated by this schema and completed with defaults,
 * so new settings added in later releases appear with their default value on existing installations.
 *
 * Pause, dry-run and the patient send window are NOT here: they stay in AiSettings (automationState()) so there is
 * a single switch for everything automated.
 */

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24-hour)");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const positiveDays = z.array(z.number().int().min(0).max(365)).max(10);
/** "9876543210", "09876543210" and "+91 98765 43210" are the same Indian mobile; other countries need their code. */
const alertPhone = z.string().trim().transform((v, ctx) => {
  const bare = v.replace(/[\s\-().]/g, "");
  const phone = normalizePhone(/^0?[6-9]\d{9}$/.test(bare) ? `+91${bare.slice(-10)}` : v);
  if (!phone) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Enter a WhatsApp number with its country code" });
  return phone ?? z.NEVER;
});
const TASK_CATEGORY = z.enum(["COLLECT_REPORTS", "SEND_QUOTE", "VISA_LETTER", "COLLECT_PASSPORT", "TRAVEL_DETAILS", "AIRPORT_PICKUP", "ASSIGN_HOSPITAL", "CALL_PATIENT", "POST_CARE_CHECKIN", "OTHER"]);

export const automationConfigSchema = z.object({
  /** Automation-only switch. AiSettings.globalPause still stops everything automated. */
  enabled: z.boolean().default(true),
  officeHours: z.object({
    timezone: z.string().default("Asia/Kolkata"),
    /** 0 = Sunday … 6 = Saturday */
    days: z.array(z.number().int().min(0).max(6)).default([1, 2, 3, 4, 5, 6]),
    start: time.default("09:30"),
    end: time.default("19:00"),
    holidays: z.array(day).max(100).default([]),
  }).default({}),
  rateLimits: z.object({
    maxAutomatedPerPatientPer24h: z.number().int().min(1).max(20).default(3),
    maxGlobalWhatsAppPerHour: z.number().int().min(1).max(5000).default(120),
  }).default({}),
  /** Every new lead is sent to these people as it arrives. No emails here = the daily report's extra addresses. */
  /** Owner updates: these addresses and numbers get every new lead at once, and the daily report. */
  leadAlert: z.object({
    enabled: z.boolean().default(true),
    emails: z.array(z.string().trim().toLowerCase().email()).max(20).default([]),
    whatsappNumbers: z.array(alertPhone).max(10).default([]),
    /** Meta-approved template with five values: name, phone, source, message, lead number. */
    whatsappTemplate: z.string().trim().max(512).regex(/^[a-z0-9_]*$/, "Small letters, digits and _ only").default(""),
    whatsappTemplateLanguage: z.string().trim().min(2).max(10).default("en"),
  }).default({}),
  welcome: z.object({
    enabled: z.boolean().default(true),
    channels: z.array(z.enum(["WHATSAPP", "INSTAGRAM", "FACEBOOK", "GMAIL", "WEBSITE"])).default(["WHATSAPP", "INSTAGRAM", "FACEBOOK", "GMAIL", "WEBSITE"]),
    delaySeconds: z.number().int().min(0).max(3600).default(30),
  }).default({}),
  offHours: z.object({ createMorningTask: z.boolean().default(true) }).default({}),
  statusTasks: z.object({
    enabled: z.boolean().default(true),
    map: z.record(z.string(), z.array(TASK_CATEGORY)).default({
      REPORTS_PENDING: ["COLLECT_REPORTS"],
      REPORTS_RECEIVED: ["ASSIGN_HOSPITAL", "SEND_QUOTE"],
      TP_SHARED: ["CALL_PATIENT"],
      VIL_PENDING: ["VISA_LETTER", "COLLECT_PASSPORT"],
      VIL_SHARED: ["TRAVEL_DETAILS"],
      TREATMENT_DONE: ["POST_CARE_CHECKIN"],
    }),
  }).default({}),
  planFollowUp: z.object({
    enabled: z.boolean().default(true),
    days: positiveDays.default([1, 3, 7]),
    expiryReminderHours: z.number().int().min(1).max(240).default(24),
    defaultValidityDays: z.number().int().min(1).max(365).default(30),
    publicLinkEnabled: z.boolean().default(true),
    viewedPromptEnabled: z.boolean().default(false),
  }).default({}),
  escalation: z.object({
    enabled: z.boolean().default(true),
    untouchedOfficeHours: z.number().min(0.5).max(72).default(4),
    autoReassign: z.boolean().default(false),
  }).default({}),
  ai: z.object({
    autoExtract: z.boolean().default(true),
    autoScore: z.boolean().default(true),
    suggestionsEnabled: z.boolean().default(true),
    contactAskEnabled: z.boolean().default(true),
    planDraftEnabled: z.boolean().default(true),
    /** Sends uploaded images/PDFs (which may contain health data) to Claude when staff click "Read with AI". Off until an admin turns it on. */
    documentParsing: z.boolean().default(false),
  }).default({}),
  pricing: z.object({
    /** Multipliers on Treatment.avgCostInr for hospital tiers in AI-drafted plans. Staff review every draft. */
    tierMultipliers: z.object({ STANDARD: z.number().min(0.1).max(10).default(1), PREMIUM: z.number().min(0.1).max(10).default(1.25), SUPER_SPECIALTY: z.number().min(0.1).max(10).default(1.5) }).default({}),
  }).default({}),
  arrivals: z.object({
    checklistEnabled: z.boolean().default(true),
    /** Extra checklist items by Treatment.category, e.g. { "Cardiology": ["Pre-admission fitness reports"] } */
    checklistByCategory: z.record(z.string(), z.array(z.string().min(2).max(120)).max(20)).default({}),
    t7: z.boolean().default(true),
    t3: z.boolean().default(true),
    t1: z.boolean().default(true),
    /** Day of the hospital stay (admission day = 1) on which the care check-in is sent; 0 = off. */
    inTreatmentCheckinDay: z.number().int().min(0).max(30).default(2),
    postDischargeDays: positiveDays.default([1, 7, 30]),
  }).default({}),
  hospitalRequests: z.object({ enabled: z.boolean().default(true), requireApproval: z.boolean().default(true) }).default({}),
  /** Shown in the header and footer of emails to patients. Empty lines are left out. */
  brand: z.object({
    name: z.string().trim().max(120).default(""),
    phone: z.string().trim().max(40).default(""),
    /** Number with country code, or a link. */
    whatsapp: z.string().trim().max(200).default(""),
    email: z.string().trim().toLowerCase().email().or(z.literal("")).default(""),
    website: z.string().trim().max(200).default(""),
    address: z.string().trim().max(400).default(""),
    supportHours: z.string().trim().max(120).default(""),
    /** Only used when backend/assets/email-logo.png is missing. */
    logoUrl: z.string().trim().max(500).regex(/^(https:\/\/\S+)?$/i, "Use a link that starts with https://").default(""),
  }).default({}),
  accounts: z.object({
    reminderDaysBefore: positiveDays.default([7, 3, 1]),
    autoReceipt: z.boolean().default(true),
    invoiceMode: z.enum(["OFF", "APPROVAL", "AUTO"]).default("APPROVAL"),
    taxLabel: z.string().max(40).default(""),
    taxRatePercent: z.number().min(0).max(50).default(0),
    taxRegistrationNo: z.string().max(40).default(""),
    companyLegalName: z.string().max(160).default(""),
    companyAddress: z.string().max(400).default(""),
    partnerAlertDaysBefore: z.number().int().min(0).max(60).default(2),
    autoRefundNotification: z.boolean().default(true),
  }).default({}),
  feedback: z.object({
    enabled: z.boolean().default(false),
    sendDaysAfterDischarge: z.number().int().min(0).max(60).default(3),
    googleReviewUrl: z.string().max(500).default(""),
    trustpilotUrl: z.string().max(500).default(""),
    otherReviewUrl: z.string().max(500).default(""),
    lowRatingApology: z.boolean().default(true),
  }).default({}),
  referral: z.object({
    enabled: z.boolean().default(false),
    delayDays: z.number().int().min(0).max(120).default(10),
    codePrefix: z.string().regex(/^[A-Z0-9]{2,10}$/, "2–10 capital letters or digits").default("LWEREF"),
    offerText: z.string().max(500).default(""),
  }).default({}),
  wishes: z.object({
    treatmentAnniversary: z.boolean().default(false),
    festivals: z.boolean().default(false),
    festivalCalendar: z.array(z.object({ date: day, name: z.string().min(2).max(80), countries: z.array(z.string().max(80)).max(100).default([]) })).max(100).default([]),
  }).default({}),
  digest: z.object({
    morningEnabled: z.boolean().default(true),
    morningTime: time.default("09:00"),
    eveningEnabled: z.boolean().default(true),
    eveningTime: time.default("20:00"),
    recipientUserIds: z.array(z.string()).max(50).default([]),
    /** Extra addresses (e.g. the owner's personal email) that get the email digest even without a CRM login. */
    extraEmails: z.array(z.string().trim().toLowerCase().email()).max(20).default([]),
    channels: z.array(z.enum(["EMAIL", "WHATSAPP", "IN_APP"])).default(["EMAIL", "IN_APP"]),
    /** Also send the report to the owner's WhatsApp numbers (leadAlert.whatsappNumbers). */
    ownerWhatsapp: z.boolean().default(true),
    /** Meta-approved template with five values: day, new leads, messages, deals, follow-ups. */
    whatsappTemplate: z.string().trim().max(512).regex(/^[a-z0-9_]*$/, "Small letters, digits and _ only").default(""),
    whatsappTemplateLanguage: z.string().trim().min(2).max(10).default("en"),
  }).default({}),
  /** The full CRM report for the previous month, emailed on the 1st. Not stopped by pause, dry-run or `enabled` above. */
  monthlyReport: z.object({
    enabled: z.boolean().default(true),
    time: time.default("09:00"),
    /** Empty = the addresses of the owner's other reports (leadAlert.emails and digest.extraEmails). */
    emails: z.array(z.string().trim().toLowerCase().email()).max(10).default([]),
  }).default({}),
});

export type AutomationConfig = z.infer<typeof automationConfigSchema>;

/** Defaults, also used when the stored row cannot be parsed (it never blocks automation). */
export const DEFAULT_AUTOMATION_CONFIG: AutomationConfig = automationConfigSchema.parse({});

/** Deep merge for partial updates (arrays and records are replaced, objects merged). */
export function mergeConfig(base: unknown, patch: unknown): unknown {
  if (Array.isArray(patch) || patch === null || typeof patch !== "object") return patch;
  if (typeof base !== "object" || base === null || Array.isArray(base)) return patch;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    // Records keyed by user data (status map, checklist map) are replaced as a whole.
    out[k] = k === "map" || k === "checklistByCategory" ? v : mergeConfig(out[k], v);
  }
  return out;
}

export function parseConfig(raw: unknown): AutomationConfig {
  const r = automationConfigSchema.safeParse(raw ?? {});
  return r.success ? r.data : DEFAULT_AUTOMATION_CONFIG;
}

let cache: { at: number; value: AutomationConfig } | null = null;
const TTL_MS = 30_000;

export async function getAutomationSettings(): Promise<AutomationConfig> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  const row = await prisma.automationSettings.findUnique({ where: { id: "default" } });
  const value = parseConfig(row?.config);
  cache = { at: Date.now(), value };
  return value;
}

export function clearAutomationSettingsCache() {
  cache = null;
}

export async function updateAutomationSettings(patch: unknown, actorUserId: string) {
  const row = await prisma.automationSettings.findUnique({ where: { id: "default" } });
  const merged = mergeConfig(parseConfig(row?.config), patch);
  const parsed = automationConfigSchema.safeParse(merged);
  if (!parsed.success) throw ApiError.badRequest("Invalid automation settings", parsed.error.flatten());
  const config = parsed.data as unknown as Prisma.InputJsonValue;
  await prisma.automationSettings.upsert({ where: { id: "default" }, update: { config, updatedById: actorUserId }, create: { id: "default", config, updatedById: actorUserId } });
  cache = null;
  return parsed.data;
}
