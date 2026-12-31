import type { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { IntegrationError } from "../../../integrations/types.js";
import { ApiError } from "../../../utils/errors.js";
import { emailLogo, emailBrand } from "../../email-brand.service.js";
import { getCredentials, isConnected } from "../../integration.service.js";
import { DeferJobError, PermanentJobError, UncertainOutcomeError } from "../../job-queue.service.js";
import { CLOSED_LOST, CONVERTED, STATUS_LABEL } from "../../lead.service.js";
import { officeTimeWithin, resolveMonthWindow, zonedParts, zonedToUtc, type MonthWindow } from "../conditions.js";
import { defineAutomationJob } from "../jobs.js";
import { scheduleAutomation, withAdvisoryLock } from "../queue.js";
import { recordRun } from "../run-log.js";
import { getAutomationSettings, type AutomationConfig } from "../settings.js";
import { monthlyReportHtml, monthlyReportText } from "./monthly-report-email.js";
import { CHANNEL_LABEL, publicAppUrl, sendStaffEmail } from "./retention.js";

/**
 * The full CRM report for the previous month, emailed to the owner on the 1st. It is an internal report, so pausing the
 * AI, dry-run and "Automations are on" do not stop it; only its own switch does.
 *
 * In this CRM a "booking" is a planned hospital visit (PatientArrival) and a "quote" a treatment plan that was shared.
 * Amounts in different currencies are never added together.
 */

const LIVE = { deletedAt: null, isDemo: false } satisfies Prisma.LeadWhereInput;
const GRACE_MINUTES = 12 * 60;
const TOP = 10;
const RETRY_MS = 15 * 60_000;

export type ReportTable = { title: string; note?: string; columns: string[]; rows: string[][]; empty: string };
export type MonthlyReport = { month: MonthWindow; title: string; kpis: { label: string; value: string; note?: string }[]; tables: ReportTable[] };

// ───────────────────────── Numbers ─────────────────────────

const num = (d: Prisma.Decimal | number | null | undefined) => Number(d ?? 0);
const count = (n: number) => n.toLocaleString("en-IN");
const money = (currency: string, n: number) => `${currency} ${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
const percent = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 1000) / 10}%` : "–");
const average = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
const minutes = (n: number | null) => (n === null ? "–" : n < 90 ? `${Math.round(n)} min` : `${(n / 60).toFixed(1)} h`);

/** Amounts per currency. */
class Totals {
  private by = new Map<string, number>();
  add(currency: string, n: number) { this.by.set(currency, (this.by.get(currency) ?? 0) + n); return this; }
  get(currency: string) { return this.by.get(currency) ?? 0; }
  toString() {
    const rows = [...this.by].filter(([, n]) => Math.abs(n) >= 0.005).sort(([a], [b]) => a.localeCompare(b));
    return rows.length ? rows.map(([c, n]) => money(c, n)).join(" + ") : money("INR", 0);
  }
}

function tally<T>(rows: T[], key: (r: T) => string) {
  const m = new Map<string, number>();
  for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
const shares = (rows: [string, number][]) => {
  const total = rows.reduce((n, [, v]) => n + v, 0);
  return rows.map(([label, v]) => [label, count(v), percent(v, total)]);
};

const METHOD: Record<string, string> = { UPI: "UPI", WIRE: "Bank transfer", CARD: "Card", CASH: "Cash", MONEY_TRANSFER: "Money transfer service", OTHER: "Other" };

type Tally = { enquiries: number; booked: number; quotes: number; bookings: number; travellers: number; value: number; commission: number; hasMargin: boolean; waits: number[]; slaMet: number; slaTotal: number };
const emptyTally = (): Tally => ({ enquiries: 0, booked: 0, quotes: 0, bookings: 0, travellers: 0, value: 0, commission: 0, hasMargin: false, waits: [], slaMet: 0, slaTotal: 0 });
const bucket = (m: Map<string, Tally>, key: string) => {
  let t = m.get(key);
  if (!t) m.set(key, (t = emptyTally()));
  return t;
};

// ───────────────────────── Building ─────────────────────────

export async function buildMonthlyReport(month: MonthWindow, now = new Date()): Promise<MonthlyReport> {
  const cfg = await getAutomationSettings();
  const tz = cfg.officeHours.timezone;
  const inMonth = { gte: month.from, lt: month.to };
  const [leads, plans, visits, payments, dues, lost, perPatient, staff] = await Promise.all([
    prisma.lead.findMany({
      where: { ...LIVE, createdAt: inMonth },
      select: { ownerId: true, status: true, channel: true, createdAt: true, firstResponseAt: true, source: { select: { name: true } }, treatment: { select: { name: true } }, patient: { select: { country: true } } },
    }),
    prisma.treatmentPlan.findMany({ where: { sharedAt: inMonth, lead: LIVE }, select: { lead: { select: { ownerId: true } } } }),
    prisma.patientArrival.findMany({
      where: { createdAt: inMonth, status: { not: "CANCELLED" }, lead: LIVE },
      select: {
        attendants: true,
        lead: {
          select: {
            id: true, ownerId: true, estimatedValueInr: true, treatment: { select: { name: true } },
            treatmentPlans: { where: { status: { in: ["ACCEPTED", "SHARED"] }, estimatedCostInr: { not: null } }, orderBy: { sharedAt: { sort: "desc", nulls: "last" } }, select: { status: true, estimatedCostInr: true } },
            partnerEntries: { where: { status: { not: "WRITTEN_OFF" } }, select: { kind: true, currency: true, amount: true } },
          },
        },
      },
    }),
    prisma.payment.groupBy({ by: ["direction", "method", "currency"], where: { status: "PROCESSED", receivedAt: inMonth, lead: LIVE }, _sum: { amount: true } }),
    prisma.paymentDue.findMany({
      where: { status: { in: ["OPEN", "PARTIALLY_PAID"] }, lead: LIVE },
      select: {
        currency: true, amount: true, payments: { where: { status: "PROCESSED" }, select: { direction: true, amount: true } },
        lead: { select: { id: true, code: true, patient: { select: { fullName: true } }, owner: { select: { name: true } }, arrival: { select: { status: true, expectedArrivalDate: true } } } },
      },
    }),
    prisma.lead.findMany({ where: { ...LIVE, status: { in: CLOSED_LOST }, statusChangedAt: inMonth }, select: { status: true, lostReason: true } }),
    prisma.patientArrival.groupBy({ by: ["patientId"], where: { status: { not: "CANCELLED" }, lead: LIVE }, _count: { _all: true } }),
    prisma.user.findMany({ where: { isActive: true, role: { permissions: { some: { permission: { key: "leads.update" } } } } }, select: { id: true } }),
  ]);

  const all = emptyTally();
  const byOwner = new Map<string, Tally>();
  const byTreatment = new Map<string, Tally>();
  const NO_OWNER = "";
  for (const u of staff) bucket(byOwner, u.id);

  const target = cfg.escalation.untouchedOfficeHours;
  for (const l of leads) {
    const groups = [all, bucket(byOwner, l.ownerId ?? NO_OWNER), bucket(byTreatment, l.treatment?.name ?? "Not chosen yet")];
    // Leads still waiting count against the target only once it has passed; worked leads without a recorded reply are left out.
    const waiting = !l.firstResponseAt && l.status === "NEW_LEAD";
    const met = l.firstResponseAt || waiting ? officeTimeWithin(l.createdAt, l.firstResponseAt ?? now, target, cfg.officeHours) : null;
    for (const g of groups) {
      g.enquiries++;
      if (CONVERTED.includes(l.status)) g.booked++;
      if (l.firstResponseAt) g.waits.push(Math.max(0, l.firstResponseAt.getTime() - l.createdAt.getTime()) / 60_000);
      if (met !== null && !(waiting && met)) { g.slaTotal++; if (met) g.slaMet++; }
    }
  }
  for (const p of plans) { all.quotes++; bucket(byOwner, p.lead.ownerId ?? NO_OWNER).quotes++; }
  const otherMargin = new Totals();
  for (const { lead, attendants } of visits) {
    // The accepted plan's estimate, else the newest shared one, else the value on the lead.
    const plan = lead.treatmentPlans.find((p) => p.status === "ACCEPTED") ?? lead.treatmentPlans[0];
    const value = num(plan?.estimatedCostInr ?? lead.estimatedValueInr);
    let commission = 0;
    let hasMargin = false;
    for (const e of lead.partnerEntries) {
      const signed = e.kind === "HOSPITAL_COMMISSION_RECEIVABLE" ? num(e.amount) : -num(e.amount);
      if (e.currency === "INR") { commission += signed; hasMargin = true; } else otherMargin.add(e.currency, signed);
    }
    for (const g of [all, bucket(byOwner, lead.ownerId ?? NO_OWNER), bucket(byTreatment, lead.treatment?.name ?? "Not chosen yet")]) {
      g.bookings++; g.travellers += 1 + attendants; g.value += value; g.commission += commission; g.hasMargin ||= hasMargin;
    }
  }

  const received = new Totals();
  const refunded = new Totals();
  const net = new Totals();
  const byMethod = new Map<string, Totals>();
  for (const p of payments) {
    const amount = num(p._sum.amount);
    if (p.direction === "REFUND") { refunded.add(p.currency, amount); net.add(p.currency, -amount); continue; }
    received.add(p.currency, amount);
    net.add(p.currency, amount);
    byMethod.set(p.method, (byMethod.get(p.method) ?? new Totals()).add(p.currency, amount));
  }

  const outstanding = new Totals();
  const owing = new Map<string, { lead: (typeof dues)[number]["lead"]; balance: Totals }>();
  for (const d of dues) {
    const paid = d.payments.reduce((s, p) => s + (p.direction === "RECEIVED" ? num(p.amount) : -num(p.amount)), 0);
    const left = num(d.amount) - paid;
    if (left < 0.005) continue;
    outstanding.add(d.currency, left);
    const row = owing.get(d.lead.id) ?? { lead: d.lead, balance: new Totals() };
    row.balance.add(d.currency, left);
    owing.set(d.lead.id, row);
  }
  const today = zonedToUtc(zonedParts(now, tz).dateKey, 0, tz);
  const upcoming = [...owing.values()]
    .filter(({ lead }) => lead.arrival && !["CANCELLED", "DEPARTED"].includes(lead.arrival.status) && lead.arrival.expectedArrivalDate >= today)
    .sort((a, b) => a.lead.arrival!.expectedArrivalDate.getTime() - b.lead.arrival!.expectedArrivalDate.getTime());

  const names = new Map((await prisma.user.findMany({ where: { id: { in: [...byOwner.keys()].filter(Boolean) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const repeat = perPatient.filter((p) => p._count._all > 1).length;
  const margin = (t: Tally) => (t.hasMargin ? money("INR", t.commission) : "–");
  const date = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "numeric", month: "short", year: "numeric" }).format(d);
  const other = otherMargin.toString();

  return {
    month,
    // Starts with "LWE CRM report" so the inbox reader recognises it as our own mail and never imports it.
    title: `LWE CRM report – ${month.label}`,
    kpis: [
      { label: "Enquiries", value: count(all.enquiries) },
      { label: "Booked enquiries", value: count(all.booked), note: `${percent(all.booked, all.enquiries)} conversion` },
      { label: "Quotes sent", value: count(all.quotes), note: "Treatment plans shared" },
      { label: "Bookings created", value: count(all.bookings), note: "Hospital visits planned" },
      { label: "Travellers", value: count(all.travellers), note: "Patients and attendants" },
      { label: "Booked value", value: money("INR", all.value), note: "Estimated treatment cost" },
      { label: "Gross margin", value: all.hasMargin ? money("INR", all.commission) : "Not recorded", note: `${all.hasMargin && all.value ? `${percent(all.commission, all.value)} of booked value. ` : ""}Hospital commission less vendor costs${other === money("INR", 0) ? "" : `; also ${other}`}` },
      { label: "Collections", value: received.toString() },
      { label: "Refunds processed", value: refunded.toString() },
      { label: "Net collections", value: net.toString() },
      { label: "Outstanding now", value: outstanding.toString(), note: `${count(owing.size)} ${owing.size === 1 ? "patient" : "patients"}, as of ${date(now)}` },
      { label: "First response on time", value: percent(all.slaMet, all.slaTotal), note: `Within ${target} office hours. Average ${minutes(average(all.waits))}` },
    ],
    tables: [
      {
        title: "Staff performance", empty: "No staff activity.",
        columns: ["Name", "Enquiries", "Quotes", "Booked", "Conversion", "Bookings", "Booked value", "Margin", "Avg response", "On time"],
        rows: [...byOwner].filter(([id, t]) => id || t.enquiries || t.quotes || t.bookings)
          .sort(([, a], [, b]) => b.value - a.value || b.enquiries - a.enquiries)
          .map(([id, t]) => [id ? names.get(id) ?? "Former staff" : "Not assigned", count(t.enquiries), count(t.quotes), count(t.booked), percent(t.booked, t.enquiries), count(t.bookings), money("INR", t.value), margin(t), minutes(average(t.waits)), percent(t.slaMet, t.slaTotal)]),
      },
      { title: "Leads by source", empty: "No enquiries.", columns: ["Source", "Leads", "Share"], rows: shares(tally(leads, (l) => l.source?.name ?? CHANNEL_LABEL[l.channel] ?? l.channel)) },
      { title: "Leads by status", note: "Where the month's enquiries stand now.", empty: "No enquiries.", columns: ["Status", "Leads", "Share"], rows: shares(tally(leads, (l) => STATUS_LABEL[l.status])) },
      {
        title: "Collections by payment mode", empty: "No payments or refunds.", columns: ["Mode", "Amount"],
        rows: payments.length ? [...[...byMethod].map(([m, t]) => [METHOD[m] ?? m, t.toString()]), ["Refunds", refunded.toString()], ["Net", net.toString()]] : [],
      },
      {
        title: `Top ${TOP} treatments`, empty: "No enquiries.", columns: ["Treatment", "Enquiries", "Bookings", "Travellers", "Booked value", "Margin"],
        rows: [...byTreatment].sort(([, a], [, b]) => b.enquiries - a.enquiries || b.bookings - a.bookings).slice(0, TOP).map(([name, t]) => [name, count(t.enquiries), count(t.bookings), count(t.travellers), money("INR", t.value), margin(t)]),
      },
      { title: `Top ${TOP} patient countries`, empty: "No enquiries.", columns: ["Country", "Leads", "Share"], rows: shares(tally(leads, (l) => l.patient.country ?? "Not known")).slice(0, TOP) },
      { title: "Lost reasons", empty: "No leads were lost.", columns: ["Reason", "Leads", "Share"], rows: shares(tally(lost, (l) => l.lostReason?.trim() || (l.status === "INVALID" ? "Invalid enquiry" : "Not recorded"))) },
      {
        title: "Upcoming visits with a balance", note: upcoming.length > TOP ? `The next ${TOP} of ${upcoming.length}.` : undefined, empty: "No upcoming visit has a balance.", columns: ["Patient", "Visit", "Balance", "Assigned to"],
        rows: upcoming.slice(0, TOP).map(({ lead, balance }) => [`${lead.patient.fullName} (${lead.code})`, date(lead.arrival!.expectedArrivalDate), balance.toString(), lead.owner?.name ?? "Not assigned"]),
      },
      { title: "Repeat patients", note: "All time: patients with more than one visit.", empty: "No visits yet.", columns: ["Repeat patients", "Patients with a visit", "Repeat rate"], rows: perPatient.length ? [[count(repeat), count(perPatient.length), percent(repeat, perPatient.length)]] : [] },
    ],
  };
}

// ───────────────────────── Sending ─────────────────────────

/** The addresses in this report's settings; when there are none, those that already get the owner's other reports. */
export const monthlyReportRecipients = (cfg: AutomationConfig) =>
  [...new Set(cfg.monthlyReport.emails.length ? cfg.monthlyReport.emails : [...cfg.leadAlert.emails, ...cfg.digest.extraEmails])].slice(0, 10);

async function renderReport(month: MonthWindow) {
  const report = await buildMonthlyReport(month);
  const logo = emailLogo("full");
  const mailbox = (await isConnected("GMAIL")) ? (await getCredentials("GMAIL")).creds.address : undefined;
  return {
    subject: report.title, text: monthlyReportText(report, publicAppUrl()), inlineImages: logo.inlineImages,
    html: monthlyReportHtml(report, { brand: emailBrand(await getAutomationSettings(), mailbox), logoCid: logo.cid, appUrl: publicAppUrl() }),
  };
}

const deliver = (to: string, mail: Awaited<ReturnType<typeof renderReport>>) =>
  sendStaffEmail(to, mail.subject, mail.text, mail.html, { inlineImages: mail.inlineImages, autoSubmitted: true });

/** Did the mail server certainly not take the message? Only then may it be sent again. */
function certainlyNotSent(e: unknown) {
  if (e instanceof IntegrationError) return e.status !== undefined && e.status < 500;
  const { code, responseCode, command } = e as { code?: string; responseCode?: number; command?: string };
  return !!responseCode || ["EAUTH", "EDNS", "ENOTFOUND", "ECONNREFUSED", "EENVELOPE"].includes(code ?? "") || command === "CONN";
}

type ReportJob = { month: string; to: string; until: string };

export async function sendScheduledReport(p: ReportJob, job: { id: string; idempotencyKey: string }) {
  const cfg = await getAutomationSettings();
  const base = { key: job.idempotencyKey, jobId: job.id, trigger: "SCHEDULED_DAILY", entityType: "System", entityId: "monthly_report" };
  if (!cfg.monthlyReport.enabled || !monthlyReportRecipients(cfg).includes(p.to)) {
    return recordRun({ ...base, status: "SKIPPED", reason: "SETTING_OFF", summary: `Monthly report for ${p.month}: switched off, or the address was removed` });
  }
  const fail = async (e: Error) => {
    await recordRun({ ...base, status: "FAILED", reason: "PROVIDER_REJECTED", summary: `Monthly report for ${p.month} was not sent`, error: e.message, details: { to: p.to } });
    throw e;
  };
  if (!(await isConnected("GMAIL"))) {
    if (Date.now() < new Date(p.until).getTime()) throw new DeferJobError(new Date(Date.now() + RETRY_MS), "Gmail is not connected");
    return fail(new PermanentJobError("Gmail is not connected. Connect it in Settings › Channels, then use Send now."));
  }
  const mail = await renderReport(resolveMonthWindow(new Date(), cfg.officeHours.timezone, p.month));
  try {
    await deliver(p.to, mail);
  } catch (e) {
    const err = e as Error;
    // Another attempt is only safe when the server refused it: the report must never arrive twice.
    return fail(e instanceof PermanentJobError || certainlyNotSent(e) ? err : new UncertainOutcomeError(`Delivery uncertain: ${err.message}`));
  }
  return recordRun({ ...base, status: "SUCCESS", summary: `Monthly report for ${p.month} emailed`, details: { to: p.to } });
}

/** On the 1st, from the set time until 12 hours later: one job per address, whose key makes a second one impossible. */
export async function scanMonthlyReport(now = new Date()) {
  return withAdvisoryLock("monthly_report", async () => {
    const cfg = await getAutomationSettings();
    const tz = cfg.officeHours.timezone;
    const p = zonedParts(now, tz);
    const at = Number(cfg.monthlyReport.time.slice(0, 2)) * 60 + Number(cfg.monthlyReport.time.slice(3));
    if (!cfg.monthlyReport.enabled || p.day !== 1 || p.minutes < at || p.minutes > at + GRACE_MINUTES) return { queued: 0 };
    const key = `daily:owner_monthly_report:${p.dateKey}`;
    const recipients = monthlyReportRecipients(cfg);
    if (!recipients.length) {
      await recordRun({ key, trigger: "SCHEDULED_DAILY", entityType: "System", entityId: "monthly_report", status: "SKIPPED", reason: "NO_RECIPIENT", summary: "Monthly report not sent – add an email address in Automations › Settings" });
      return { queued: 0 };
    }
    const until = zonedToUtc(p.dateKey, at + GRACE_MINUTES, tz).toISOString();
    let queued = 0;
    for (const to of recipients) {
      const r = await scheduleAutomation("monthly_report", { month: resolveMonthWindow(now, tz).key, to, until }, { key: `${key}:${to}`, entityType: "System", entityId: "monthly_report", maxAttempts: 5 });
      if (r.created) queued++;
    }
    return { queued };
  });
}

/** Preview or send now, for last month or any complete earlier month. */
export async function monthlyReportNow(opts: { preview?: boolean; month?: string }) {
  const cfg = await getAutomationSettings();
  const month = resolveMonthWindow(new Date(), cfg.officeHours.timezone, opts.month);
  if (month.to.getTime() > Date.now()) throw ApiError.badRequest("Choose a month that is already over");
  const recipients = monthlyReportRecipients(cfg);
  if (!opts.preview && !recipients.length) throw ApiError.badRequest("Add an email address to the monthly report and save first");
  if (!opts.preview && !(await isConnected("GMAIL"))) throw new ApiError(409, "Gmail is not connected. Connect it in Settings › Channels first.", "CHANNEL_NOT_CONNECTED");
  const mail = await renderReport(month);
  const about = { month: month.key, label: month.label, subject: mail.subject, recipients };
  if (opts.preview) return { ...about, preview: true as const, text: mail.text };
  const results: { to: string; ok: boolean; error?: string }[] = [];
  for (const to of recipients) {
    try { await deliver(to, mail); results.push({ to, ok: true }); } catch (e) { results.push({ to, ok: false, error: (e as Error).message.slice(0, 300) }); }
  }
  const failed = results.filter((r) => !r.ok);
  await recordRun({
    trigger: "MANUAL", entityType: "System", entityId: "monthly_report", status: failed.length === results.length ? "FAILED" : "SUCCESS",
    summary: `Monthly report for ${month.label}: ${results.length - failed.length} of ${results.length} emails sent`, error: failed[0]?.error, details: { results },
  });
  return { ...about, preview: false as const, results };
}

export function registerMonthlyReportWorkflow() {
  // Not crash-safe: a send interrupted half-way goes to review instead of being sent again.
  defineAutomationJob<ReportJob>("monthly_report", false, (p, job) => sendScheduledReport(p, job));
}
