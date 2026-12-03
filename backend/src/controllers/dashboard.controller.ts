import type { Request, Response } from "express";
import { z } from "zod";
import * as analytics from "../services/analytics.service.js";
import { monthRange, parseMonth, parseRange } from "../utils/dates.js";
import { ok } from "../utils/response.js";

export const monthQuery = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  months: z.coerce.number().int().min(1).max(36).default(6),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
});

export async function overview(req: Request, res: Response) {
  const { year, month } = parseMonth(res.locals.query.month);
  ok(res, await analytics.dashboardOverview(req.user!, year, month));
}

/** ?month=YYYY-MM&months=6 → months ending at `month`; ?year=2026 → Jan–Dec of that year. */
export async function monthlyLeads(req: Request, res: Response) {
  const q = res.locals.query;
  if (q.year) return ok(res, await analytics.monthlySeries(req.user!, q.year, 12, 12));
  const { year, month } = parseMonth(q.month);
  ok(res, await analytics.monthlySeries(req.user!, year, month, q.months));
}

export async function channelAttribution(req: Request, res: Response) {
  const q = res.locals.query;
  const range = q.from || q.to ? parseRange(q.from, q.to) : (() => { const m = parseMonth(q.month); return monthRange(m.year, m.month); })();
  ok(res, { ...(await analytics.channelAttribution(req.user!, range.start, range.end)), from: range.start, to: range.end });
}

export async function pipelineRevenue(req: Request, res: Response) {
  const q = res.locals.query;
  const range = q.month ? (() => { const m = parseMonth(q.month); return monthRange(m.year, m.month); })() : q.from || q.to ? parseRange(q.from, q.to) : undefined;
  ok(res, await analytics.pipelineRevenue(req.user!, range?.start, range?.end));
}
