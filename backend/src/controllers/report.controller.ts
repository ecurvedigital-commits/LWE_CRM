import type { Request, Response } from "express";
import { z } from "zod";
import * as a from "../services/analytics.service.js";
import { parseMonth, parseRange } from "../utils/dates.js";
import { sendTable, type Column } from "../utils/csv.js";
import { ok } from "../utils/response.js";
import { audit } from "../services/audit.service.js";

export const rangeQuery = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  year: z.coerce.number().int().optional(),
  format: z.enum(["csv", "xlsx"]).optional(),
});

const range = (res: Response) => parseRange(res.locals.query.from, res.locals.query.to);

async function respond(req: Request, res: Response, name: string, rows: Record<string, unknown>[], columns: Column[]) {
  const format = res.locals.query.format;
  if (format) {
    await audit(req, "report.export", "Report", name, { format });
    return sendTable(res, format, `lwe-report-${name}-${new Date().toISOString().slice(0, 10)}`, columns, rows);
  }
  ok(res, rows);
}

export async function overview(req: Request, res: Response) {
  const { start, end } = range(res);
  const [summary, followUps, dropReasons, campaigns] = await Promise.all([
    a.reportOverview(req.user!, start, end),
    a.reportFollowUps(req.user!, start, end),
    a.reportDropReasons(req.user!, start, end),
    a.reportCampaigns(req.user!, start, end),
  ]);
  ok(res, { from: start, to: end, ...summary, followUps, dropReasons, campaigns });
}

export async function channels(req: Request, res: Response) {
  const { start, end } = range(res);
  const r = await a.channelAttribution(req.user!, start, end);
  return respond(req, res, "channels", r.channels, [
    { header: "Channel", key: "channel" }, { header: "Leads", key: "leads" }, { header: "Share %", key: "sharePct" },
    { header: "Converted", key: "converted" }, { header: "Conversion %", key: "conversionPct" }, { header: "Pipeline (INR)", key: "revenueInr" },
  ]);
}

export async function countries(req: Request, res: Response) {
  const { start, end } = range(res);
  return respond(req, res, "countries", await a.reportCountries(req.user!, start, end), [
    { header: "Country", key: "country" }, { header: "Leads", key: "leads" }, { header: "Converted", key: "converted" },
    { header: "Conversion %", key: "conversionPct" }, { header: "Pipeline (INR)", key: "revenueInr" },
  ]);
}

export async function treatments(req: Request, res: Response) {
  const { start, end } = range(res);
  return respond(req, res, "treatments", await a.reportTreatments(req.user!, start, end), [
    { header: "Treatment", key: "treatment", width: 26 }, { header: "Category", key: "category" }, { header: "Leads", key: "leads" },
    { header: "Converted", key: "converted" }, { header: "Treatment Done", key: "treatmentDone" }, { header: "Conversion %", key: "conversionPct" }, { header: "Pipeline (INR)", key: "revenueInr" },
  ]);
}

export async function employees(req: Request, res: Response) {
  const { start, end } = range(res);
  return respond(req, res, "employees", await a.reportEmployees(req.user!, start, end), [
    { header: "Employee", key: "name" }, { header: "Role", key: "role" }, { header: "Leads", key: "leads" }, { header: "Contacted", key: "contacted" },
    { header: "Converted", key: "converted" }, { header: "Conversion %", key: "conversionPct" }, { header: "Treatment Done", key: "treatmentDone" },
    { header: "Dropped", key: "dropped" }, { header: "Avg response (s)", key: "avgResponseSeconds" }, { header: "Follow-ups done", key: "followUpsCompleted" },
    { header: "Follow-ups overdue", key: "followUpsOverdue" }, { header: "Messages sent", key: "messagesSent" }, { header: "Pipeline (INR)", key: "revenueInr" },
  ]);
}

export async function campaigns(req: Request, res: Response) {
  const { start, end } = range(res);
  return respond(req, res, "campaigns", await a.reportCampaigns(req.user!, start, end), [
    { header: "Campaign", key: "name", width: 28 }, { header: "Channel", key: "channel" }, { header: "Budget (INR)", key: "budgetInr" },
    { header: "Leads", key: "leads" }, { header: "Converted", key: "converted" }, { header: "Conversion %", key: "conversionPct" },
    { header: "Cost / lead (INR)", key: "costPerLeadInr" }, { header: "Pipeline (INR)", key: "revenueInr" },
  ]);
}

export async function monthly(req: Request, res: Response) {
  const year = res.locals.query.year ?? parseMonth().year;
  const series = await a.monthlySeries(req.user!, year, 12, 12);
  const rows = series.map((s, i) => ({
    month: `${s.label} ${s.year}`, total: s.total, ...s.channels, converted: s.converted, revenueInr: s.revenueInr,
    growthPct: i > 0 && series[i - 1].total ? Math.round(((s.total - series[i - 1].total) / series[i - 1].total) * 1000) / 10 : null,
  }));
  return respond(req, res, `monthly-${year}`, rows, [
    { header: "Month", key: "month" }, { header: "Total", key: "total" }, { header: "WhatsApp", key: "WHATSAPP" }, { header: "Instagram", key: "INSTAGRAM" },
    { header: "Meta Ads", key: "FACEBOOK" }, { header: "Gmail", key: "GMAIL" }, { header: "Phone", key: "PHONE" }, { header: "Other", key: "OTHER" },
    { header: "Converted", key: "converted" }, { header: "Growth %", key: "growthPct" }, { header: "Pipeline (INR)", key: "revenueInr" },
  ]);
}
