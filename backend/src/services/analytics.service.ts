import { Prisma, type Channel } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { can } from "../middleware/auth.js";
import type { AuthUser } from "../models/types.js";
import { MONTH_SHORT, monthKey, monthRange, shiftMonth } from "../utils/dates.js";
import { CLOSED_LOST, CONVERTED, INACTIVE, STATUS_LABEL } from "./lead.service.js";

export const DASHBOARD_CHANNELS: Channel[] = ["WHATSAPP", "INSTAGRAM", "FACEBOOK", "GMAIL", "PHONE"];
const CONVERTED_SQL = Prisma.join(CONVERTED.map((s) => Prisma.sql`${s}::"LeadStatus"`));
const LOST_SQL = Prisma.join(CLOSED_LOST.map((s) => Prisma.sql`${s}::"LeadStatus"`));

/** SQL fragment restricting leads to what the user may see (alias l). */
function scopeSql(user: AuthUser) {
  return can(user, "leads.read.all") ? Prisma.sql`l."deletedAt" IS NULL` : Prisma.sql`l."deletedAt" IS NULL AND l."ownerId" = ${user.id}`;
}
function scopeWhere(user: AuthUser): Prisma.LeadWhereInput {
  return can(user, "leads.read.all") ? { deletedAt: null } : { deletedAt: null, ownerId: user.id };
}

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);
const growthPct = (cur: number, prev: number) => (prev ? Math.round(((cur - prev) / prev) * 1000) / 10 : null);

type MonthRow = { month: Date; channel: Channel; leads: bigint; revenue: Prisma.Decimal | null; converted: bigint };

/** Per-month, per-channel lead counts for [start, end). */
async function monthlyRows(user: AuthUser, start: Date, end: Date) {
  return prisma.$queryRaw<MonthRow[]>`
    SELECT date_trunc('month', l."createdAt") AS month, l."channel" AS channel, COUNT(*)::bigint AS leads,
           SUM(CASE WHEN l."status" NOT IN (${LOST_SQL}) THEN l."estimatedValueInr" ELSE 0 END) AS revenue,
           COUNT(*) FILTER (WHERE l."status" IN (${CONVERTED_SQL}))::bigint AS converted
    FROM "Lead" l
    WHERE ${scopeSql(user)} AND l."createdAt" >= ${start} AND l."createdAt" < ${end}
    GROUP BY 1, 2`;
}

export interface MonthBucket {
  key: string; label: string; year: number; month: number; total: number; revenueInr: number; converted: number;
  channels: Record<string, number>;
}

/** Builds `count` consecutive month buckets ending at (year, month). */
export async function monthlySeries(user: AuthUser, year: number, month: number, count: number): Promise<MonthBucket[]> {
  const first = shiftMonth(year, month, -(count - 1));
  const start = monthRange(first.year, first.month).start;
  const end = monthRange(year, month).end;
  const rows = await monthlyRows(user, start, end);
  const buckets: MonthBucket[] = [];
  for (let i = 0; i < count; i++) {
    const m = shiftMonth(first.year, first.month, i);
    buckets.push({
      key: monthKey(m.year, m.month), label: MONTH_SHORT[m.month - 1], year: m.year, month: m.month, total: 0, revenueInr: 0, converted: 0,
      channels: Object.fromEntries([...DASHBOARD_CHANNELS, "OTHER"].map((c) => [c, 0])),
    });
  }
  for (const r of rows) {
    const d = new Date(r.month);
    const b = buckets.find((x) => x.year === d.getUTCFullYear() && x.month === d.getUTCMonth() + 1);
    if (!b) continue;
    const ch = DASHBOARD_CHANNELS.includes(r.channel) ? r.channel : "OTHER";
    b.channels[ch] += num(r.leads);
    b.total += num(r.leads);
    b.revenueInr += num(r.revenue);
    b.converted += num(r.converted);
  }
  return buckets;
}

async function responseStats(user: AuthUser, start: Date, end: Date) {
  const r = await prisma.$queryRaw<{ avg: number | null; responded: bigint }[]>`
    SELECT AVG(EXTRACT(EPOCH FROM (l."firstResponseAt" - l."createdAt")))::float AS avg, COUNT(l."firstResponseAt")::bigint AS responded
    FROM "Lead" l
    WHERE ${scopeSql(user)} AND l."createdAt" >= ${start} AND l."createdAt" < ${end} AND l."firstResponseAt" IS NOT NULL`;
  return { avgResponseSeconds: r[0]?.avg != null ? Math.round(r[0].avg) : null, responded: num(r[0]?.responded) };
}

export async function dashboardOverview(user: AuthUser, year: number, month: number) {
  const series = await monthlySeries(user, year, month, 8);
  const cur = series[series.length - 1];
  const prev = series[series.length - 2];
  const { start, end } = monthRange(year, month);
  const resp = await responseStats(user, start, end);
  const c = cur.channels;
  const now = new Date();
  const startToday = new Date(now); startToday.setHours(0, 0, 0, 0);
  const endToday = new Date(startToday.getTime() + 86400000);
  const fuScope: Prisma.FollowUpWhereInput = can(user, "leads.read.all") ? { status: "PENDING", lead: { deletedAt: null } } : { status: "PENDING", assignedToId: user.id, lead: { deletedAt: null } };
  const [unreadConversations, followUpsToday, followUpsOverdue, demoLeads, openPipeline] = await Promise.all([
    prisma.conversation.count({ where: { unreadCount: { gt: 0 }, ...(can(user, "leads.read.all") ? {} : { OR: [{ assignedToId: user.id }, { assignedToId: null }] }) } }),
    prisma.followUp.count({ where: { ...fuScope, dueAt: { gte: startToday, lt: endToday } } }),
    prisma.followUp.count({ where: { ...fuScope, dueAt: { lt: now } } }),
    prisma.lead.count({ where: { ...scopeWhere(user), isDemo: true } }),
    prisma.lead.aggregate({ where: { ...scopeWhere(user), status: { notIn: [...CLOSED_LOST, ...INACTIVE, "TREATMENT_DONE"] } }, _sum: { estimatedValueInr: true }, _count: { _all: true } }),
  ]);
  return {
    month: cur.key,
    totalLeads: { value: cur.total, previous: prev.total, growthPct: growthPct(cur.total, prev.total), trend: series.map((s) => s.total) },
    metaInstagram: { value: c.FACEBOOK + c.INSTAGRAM, meta: c.FACEBOOK, instagram: c.INSTAGRAM, trend: series.map((s) => s.channels.FACEBOOK + s.channels.INSTAGRAM) },
    whatsappGmailPhone: { value: c.WHATSAPP + c.GMAIL + c.PHONE, whatsapp: c.WHATSAPP, gmail: c.GMAIL, phone: c.PHONE, trend: series.map((s) => s.channels.WHATSAPP + s.channels.GMAIL + s.channels.PHONE) },
    pipelineRevenue: {
      valueInr: cur.revenueInr, previousInr: prev.revenueInr, growthPct: growthPct(cur.revenueInr, prev.revenueInr),
      avgResponseSeconds: resp.avgResponseSeconds, conversionPct: pct(cur.converted, cur.total), trend: series.map((s) => s.revenueInr),
    },
    otherChannels: c.OTHER,
    live: { unreadConversations, followUpsToday, followUpsOverdue, openLeads: openPipeline._count._all, openPipelineInr: num(openPipeline._sum.estimatedValueInr) },
    demoLeads,
    trendLabels: series.map((s) => s.label),
  };
}

export async function channelAttribution(user: AuthUser, start: Date, end: Date) {
  const rows = await prisma.lead.groupBy({ by: ["channel"], where: { ...scopeWhere(user), createdAt: { gte: start, lt: end } }, _count: { _all: true }, _sum: { estimatedValueInr: true } });
  const converted = await prisma.lead.groupBy({ by: ["channel"], where: { ...scopeWhere(user), createdAt: { gte: start, lt: end }, status: { in: CONVERTED } }, _count: { _all: true } });
  const total = rows.reduce((s, r) => s + r._count._all, 0);
  const channels = [...DASHBOARD_CHANNELS, ...rows.map((r) => r.channel).filter((c) => !DASHBOARD_CHANNELS.includes(c))].map((channel) => {
    const r = rows.find((x) => x.channel === channel);
    const leads = r?._count._all ?? 0;
    const conv = converted.find((x) => x.channel === channel)?._count._all ?? 0;
    return { channel, leads, sharePct: pct(leads, total), converted: conv, conversionPct: pct(conv, leads), revenueInr: num(r?._sum.estimatedValueInr) };
  });
  const top = channels.reduce<(typeof channels)[number] | null>((best, c) => (c.leads > (best?.leads ?? 0) ? c : best), null);
  return { total, channels, topChannel: top };
}

export async function pipelineRevenue(user: AuthUser, start?: Date, end?: Date) {
  const where: Prisma.LeadWhereInput = { ...scopeWhere(user), ...(start && end ? { createdAt: { gte: start, lt: end } } : {}) };
  const rows = await prisma.lead.groupBy({ by: ["status"], where, _count: { _all: true }, _sum: { estimatedValueInr: true } });
  const stages = rows.map((r) => ({ status: r.status, label: STATUS_LABEL[r.status], leads: r._count._all, valueInr: num(r._sum.estimatedValueInr) }));
  const sum = (pred: (s: string) => boolean) => stages.filter((s) => pred(s.status)).reduce((a, s) => a + s.valueInr, 0);
  return {
    stages,
    openPipelineInr: sum((s) => !CLOSED_LOST.includes(s as never) && !INACTIVE.includes(s as never) && s !== "TREATMENT_DONE"),
    wonInr: sum((s) => s === "TREATMENT_DONE"),
    lostInr: sum((s) => CLOSED_LOST.includes(s as never)),
  };
}

// ───────────────────────────── Reports ─────────────────────────────

export async function reportOverview(user: AuthUser, start: Date, end: Date) {
  const where: Prisma.LeadWhereInput = { ...scopeWhere(user), createdAt: { gte: start, lt: end } };
  const [byStatus, value, resp] = await Promise.all([
    prisma.lead.groupBy({ by: ["status"], where, _count: { _all: true } }),
    prisma.lead.aggregate({ where: { ...where, status: { notIn: CLOSED_LOST } }, _sum: { estimatedValueInr: true } }),
    responseStats(user, start, end),
  ]);
  const count = (s: string[]) => byStatus.filter((r) => s.includes(r.status)).reduce((a, r) => a + r._count._all, 0);
  const total = byStatus.reduce((a, r) => a + r._count._all, 0);
  const span = end.getTime() - start.getTime();
  const prevTotal = await prisma.lead.count({ where: { ...scopeWhere(user), createdAt: { gte: new Date(start.getTime() - span), lt: start } } });
  return {
    totalLeads: total,
    previousPeriodLeads: prevTotal,
    growthPct: growthPct(total, prevTotal),
    converted: count(CONVERTED),
    conversionPct: pct(count(CONVERTED), total),
    treatmentDone: count(["TREATMENT_DONE"]),
    treatmentCompletionPct: pct(count(["TREATMENT_DONE"]), count(CONVERTED)),
    dropped: count(["DROPPED"]),
    invalid: count(["INVALID"]),
    dropRatePct: pct(count(["DROPPED"]), total),
    pipelineRevenueInr: num(value._sum.estimatedValueInr),
    avgResponseSeconds: resp.avgResponseSeconds,
    respondedLeads: resp.responded,
    byStatus: byStatus.map((r) => ({ status: r.status, label: STATUS_LABEL[r.status], leads: r._count._all })),
  };
}

export async function reportCountries(user: AuthUser, start: Date, end: Date) {
  const rows = await prisma.$queryRaw<{ country: string | null; leads: bigint; converted: bigint; revenue: Prisma.Decimal | null }[]>`
    SELECT p."country" AS country, COUNT(*)::bigint AS leads,
           COUNT(*) FILTER (WHERE l."status" IN (${CONVERTED_SQL}))::bigint AS converted,
           SUM(CASE WHEN l."status" NOT IN (${LOST_SQL}) THEN l."estimatedValueInr" ELSE 0 END) AS revenue
    FROM "Lead" l JOIN "Patient" p ON p."id" = l."patientId"
    WHERE ${scopeSql(user)} AND l."createdAt" >= ${start} AND l."createdAt" < ${end}
    GROUP BY p."country" ORDER BY leads DESC`;
  return rows.map((r) => ({ country: r.country ?? "Unknown", leads: num(r.leads), converted: num(r.converted), conversionPct: pct(num(r.converted), num(r.leads)), revenueInr: num(r.revenue) }));
}

export async function reportTreatments(user: AuthUser, start: Date, end: Date) {
  const rows = await prisma.$queryRaw<{ treatment: string | null; category: string | null; leads: bigint; converted: bigint; done: bigint; revenue: Prisma.Decimal | null }[]>`
    SELECT t."name" AS treatment, t."category" AS category, COUNT(*)::bigint AS leads,
           COUNT(*) FILTER (WHERE l."status" IN (${CONVERTED_SQL}))::bigint AS converted,
           COUNT(*) FILTER (WHERE l."status" = 'TREATMENT_DONE'::"LeadStatus")::bigint AS done,
           SUM(CASE WHEN l."status" NOT IN (${LOST_SQL}) THEN l."estimatedValueInr" ELSE 0 END) AS revenue
    FROM "Lead" l LEFT JOIN "Treatment" t ON t."id" = l."treatmentId"
    WHERE ${scopeSql(user)} AND l."createdAt" >= ${start} AND l."createdAt" < ${end}
    GROUP BY t."name", t."category" ORDER BY leads DESC`;
  return rows.map((r) => ({ treatment: r.treatment ?? "Not specified", category: r.category ?? "—", leads: num(r.leads), converted: num(r.converted), treatmentDone: num(r.done), conversionPct: pct(num(r.converted), num(r.leads)), revenueInr: num(r.revenue) }));
}

export async function reportEmployees(user: AuthUser, start: Date, end: Date) {
  const userFilter = can(user, "leads.read.all") ? Prisma.sql`TRUE` : Prisma.sql`u."id" = ${user.id}`;
  const rows = await prisma.$queryRaw<{ id: string; name: string; role: string; leads: bigint; contacted: bigint; converted: bigint; done: bigint; dropped: bigint; revenue: Prisma.Decimal | null; avg_response: number | null }[]>`
    SELECT u."id", u."name", r."name" AS role,
           COUNT(l."id")::bigint AS leads,
           COUNT(l."id") FILTER (WHERE l."status" <> 'NEW_LEAD'::"LeadStatus")::bigint AS contacted,
           COUNT(l."id") FILTER (WHERE l."status" IN (${CONVERTED_SQL}))::bigint AS converted,
           COUNT(l."id") FILTER (WHERE l."status" = 'TREATMENT_DONE'::"LeadStatus")::bigint AS done,
           COUNT(l."id") FILTER (WHERE l."status" = 'DROPPED'::"LeadStatus")::bigint AS dropped,
           SUM(CASE WHEN l."status" NOT IN (${LOST_SQL}) THEN l."estimatedValueInr" ELSE 0 END) AS revenue,
           AVG(EXTRACT(EPOCH FROM (l."firstResponseAt" - l."createdAt")))::float AS avg_response
    FROM "User" u JOIN "Role" r ON r."id" = u."roleId"
    LEFT JOIN "Lead" l ON l."ownerId" = u."id" AND l."deletedAt" IS NULL AND l."createdAt" >= ${start} AND l."createdAt" < ${end}
    WHERE u."isActive" = TRUE AND ${userFilter}
    GROUP BY u."id", u."name", r."name" ORDER BY leads DESC, u."name"`;
  const fu = await prisma.followUp.groupBy({ by: ["assignedToId", "status"], where: { dueAt: { gte: start, lt: end } }, _count: { _all: true } });
  const overdue = await prisma.followUp.groupBy({ by: ["assignedToId"], where: { status: "PENDING", dueAt: { lt: new Date() } }, _count: { _all: true } });
  const msgs = await prisma.message.groupBy({ by: ["senderUserId"], where: { direction: "OUTBOUND", createdAt: { gte: start, lt: end } }, _count: { _all: true } });
  return rows.map((r) => {
    const f = (s: string) => fu.find((x) => x.assignedToId === r.id && x.status === s)?._count._all ?? 0;
    return {
      userId: r.id, name: r.name, role: r.role, leads: num(r.leads), contacted: num(r.contacted), converted: num(r.converted), treatmentDone: num(r.done),
      dropped: num(r.dropped), conversionPct: pct(num(r.converted), num(r.leads)), revenueInr: num(r.revenue),
      avgResponseSeconds: r.avg_response != null ? Math.round(r.avg_response) : null,
      followUpsCompleted: f("COMPLETED"), followUpsPending: f("PENDING"), followUpsOverdue: overdue.find((x) => x.assignedToId === r.id)?._count._all ?? 0,
      messagesSent: msgs.find((m) => m.senderUserId === r.id)?._count._all ?? 0,
    };
  });
}

export async function reportCampaigns(user: AuthUser, start: Date, end: Date) {
  const rows = await prisma.$queryRaw<{ id: string | null; name: string | null; channel: string | null; budget: Prisma.Decimal | null; leads: bigint; converted: bigint; revenue: Prisma.Decimal | null }[]>`
    SELECT c."id", c."name", c."channel"::text AS channel, c."budgetInr" AS budget, COUNT(l."id")::bigint AS leads,
           COUNT(l."id") FILTER (WHERE l."status" IN (${CONVERTED_SQL}))::bigint AS converted,
           SUM(CASE WHEN l."status" NOT IN (${LOST_SQL}) THEN l."estimatedValueInr" ELSE 0 END) AS revenue
    FROM "Lead" l JOIN "Campaign" c ON c."id" = l."campaignId"
    WHERE ${scopeSql(user)} AND l."createdAt" >= ${start} AND l."createdAt" < ${end}
    GROUP BY c."id", c."name", c."channel", c."budgetInr" ORDER BY leads DESC`;
  return rows.map((r) => {
    const leads = num(r.leads);
    const budget = num(r.budget);
    return { campaignId: r.id, name: r.name, channel: r.channel, budgetInr: budget, leads, converted: num(r.converted), conversionPct: pct(num(r.converted), leads), revenueInr: num(r.revenue), costPerLeadInr: leads && budget ? Math.round(budget / leads) : null };
  });
}

export async function reportFollowUps(user: AuthUser, start: Date, end: Date) {
  const base: Prisma.FollowUpWhereInput = { dueAt: { gte: start, lt: end }, lead: { deletedAt: null }, ...(can(user, "leads.read.all") ? {} : { assignedToId: user.id }) };
  const [byStatus, byType, onTime] = await Promise.all([
    prisma.followUp.groupBy({ by: ["status"], where: base, _count: { _all: true } }),
    prisma.followUp.groupBy({ by: ["type"], where: base, _count: { _all: true } }),
    prisma.$queryRaw<{ on_time: bigint; late: bigint }[]>`
      SELECT COUNT(*) FILTER (WHERE f."completedAt" <= f."dueAt" + interval '1 hour')::bigint AS on_time,
             COUNT(*) FILTER (WHERE f."completedAt" > f."dueAt" + interval '1 hour')::bigint AS late
      FROM "FollowUp" f WHERE f."status" = 'COMPLETED' AND f."dueAt" >= ${start} AND f."dueAt" < ${end}
      ${can(user, "leads.read.all") ? Prisma.empty : Prisma.sql`AND f."assignedToId" = ${user.id}`}`,
  ]);
  const get = (s: string) => byStatus.find((r) => r.status === s)?._count._all ?? 0;
  const overdue = await prisma.followUp.count({ where: { ...base, status: "PENDING", dueAt: { gte: start, lt: new Date(Math.min(end.getTime(), Date.now())) } } });
  const total = byStatus.reduce((a, r) => a + r._count._all, 0);
  return {
    total, completed: get("COMPLETED"), pending: get("PENDING"), cancelled: get("CANCELLED"), overdue,
    completionPct: pct(get("COMPLETED"), total - get("CANCELLED")),
    onTime: num(onTime[0]?.on_time), late: num(onTime[0]?.late),
    byType: byType.map((r) => ({ type: r.type, count: r._count._all })),
  };
}

export async function reportDropReasons(user: AuthUser, start: Date, end: Date) {
  const rows = await prisma.lead.groupBy({ by: ["lostReason"], where: { ...scopeWhere(user), status: "DROPPED", createdAt: { gte: start, lt: end } }, _count: { _all: true }, orderBy: { _count: { lostReason: "desc" } } });
  return rows.map((r) => ({ reason: r.lostReason ?? "Not specified", count: r._count._all }));
}
