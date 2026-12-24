import type { Request, Response } from "express";
import type { LeadStatus, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import * as leads from "../services/lead.service.js";
import { audit } from "../services/audit.service.js";
import { sendTable } from "../utils/csv.js";
import { created, ok, paginationMeta } from "../utils/response.js";
import { skipTake } from "../utils/pagination.js";
import { ApiError } from "../utils/errors.js";
import { can } from "../middleware/auth.js";
import { createHash } from "node:crypto";
import { processInboundLead } from "../services/integration.service.js";
import type { ListLeadsQuery } from "../validators/lead.validators.js";
import { presentPlan } from "../services/automation/workflows/sales.js";

const listInclude = {
  ...leads.leadInclude,
  activities: { take: 1, orderBy: { createdAt: "desc" as const }, select: { description: true, createdAt: true, type: true } },
};

export async function list(req: Request, res: Response) {
  const q = res.locals.query as ListLeadsQuery;
  const where = leads.buildLeadWhere(req.user!, q);
  const orderBy = leads.leadOrderBy(q);

  if (q.format) {
    if (!can(req.user, "leads.export")) throw ApiError.forbidden("You do not have permission to export leads");
    const rows = await prisma.lead.findMany({ where, orderBy, include: leads.leadInclude, take: 50000 });
    await audit(req, "lead.export", "Lead", null, { count: rows.length, format: q.format });
    return sendTable(res, q.format, `lwe-leads-${new Date().toISOString().slice(0, 10)}`, [
      { header: "Lead ID", key: "code" }, { header: "Patient", key: "patient", width: 26 }, { header: "Phone", key: "phone" },
      { header: "Email", key: "email", width: 26 }, { header: "Country", key: "country" }, { header: "Source", key: "source" },
      { header: "Status", key: "status" }, { header: "Treatment", key: "treatment", width: 22 }, { header: "Hospital", key: "hospital", width: 24 }, { header: "Owner", key: "owner" },
      { header: "Campaign", key: "campaign" }, { header: "Est. Value (INR)", key: "value" }, { header: "Created", key: "createdAt", width: 22 },
      { header: "Next Follow-up", key: "nextFollowUpAt", width: 22 },
    ], rows.map((l) => ({
      code: l.code, patient: l.patient.fullName, phone: l.patient.phone, email: l.patient.email, country: l.patient.country,
      source: l.source?.name ?? l.channel, status: leads.STATUS_LABEL[l.status], treatment: l.treatment?.name, owner: l.owner?.name,
      hospital: l.hospital?.name, campaign: l.campaign?.name, value: l.estimatedValueInr?.toString(), createdAt: l.createdAt, nextFollowUpAt: l.nextFollowUpAt,
    })));
  }

  const [total, rows] = await Promise.all([
    prisma.lead.count({ where }),
    prisma.lead.findMany({ where, orderBy, include: listInclude, ...skipTake(q.page, q.pageSize) }),
  ]);
  ok(res, rows, paginationMeta(q.page, q.pageSize, total));
}

/** Status chip counts + KPI cards for the Manage Leads page (respects every filter except status). */
export async function summary(req: Request, res: Response) {
  const q = res.locals.query as ListLeadsQuery;
  const where = leads.buildLeadWhere(req.user!, q, { ignoreStatus: true });
  const grouped = await prisma.lead.groupBy({ by: ["status"], where, _count: { _all: true } });
  const counts = Object.fromEntries(grouped.map((g) => [g.status, g._count._all])) as Record<LeadStatus, number>;
  const total = grouped.reduce((s, g) => s + g._count._all, 0);

  // Growth vs. the previous period of equal length (only meaningful when a date range is set).
  let growth: number | null = null;
  if (q.from && q.to) {
    const from = new Date(q.from);
    const to = new Date(q.to);
    // Whole calendar months compare with the previous calendar month(s); other ranges with the preceding equal-length window.
    const isWholeMonths = from.getUTCDate() === 1 && new Date(to.getTime() + 86400000).getUTCDate() === 1;
    let prevFrom: Date, prevTo: Date;
    if (isWholeMonths) {
      const months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth() + 1;
      prevFrom = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - months, 1));
      prevTo = new Date(from.getTime() - 86400000);
    } else {
      const span = to.getTime() - from.getTime() + 86400000;
      prevFrom = new Date(from.getTime() - span);
      prevTo = new Date(from.getTime() - 86400000);
    }
    const prevWhere = leads.buildLeadWhere(req.user!, { ...q, from: prevFrom.toISOString().slice(0, 10), to: prevTo.toISOString().slice(0, 10) }, { ignoreStatus: true });
    const prev = await prisma.lead.count({ where: prevWhere });
    growth = prev ? Math.round(((total - prev) / prev) * 1000) / 10 : null;
  }
  ok(res, { total, growth, counts });
}

export async function getOne(req: Request, res: Response) {
  const lead = await leads.getLeadForUser(req.user!, req.params.id as string);
  const [followUps, documents, treatmentPlans, visaLetters, arrival, conversations] = await Promise.all([
    prisma.followUp.findMany({ where: { leadId: lead.id }, orderBy: { dueAt: "desc" }, include: { assignedTo: { select: { id: true, name: true } } } }),
    can(req.user, "documents.read")
      ? prisma.patientDocument.findMany({ where: { patientId: lead.patientId }, orderBy: { createdAt: "desc" }, include: { uploadedBy: { select: { name: true } } } })
      : Promise.resolve([]),
    prisma.treatmentPlan.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: "desc" }, include: { hospital: { select: { id: true, name: true } }, doctor: { select: { id: true, name: true } } } }),
    prisma.visaInvitationLetter.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: "desc" }, include: { hospital: { select: { id: true, name: true } } } }),
    prisma.patientArrival.findUnique({ where: { leadId: lead.id }, include: { hospital: { select: { id: true, name: true } }, coordinator: { select: { id: true, name: true } } } }),
    prisma.conversation.findMany({ where: { leadId: lead.id }, select: { id: true, channel: true, lastMessageAt: true, lastMessagePreview: true, unreadCount: true } }),
  ]);
  const otherLeads = await prisma.lead.findMany({ where: { patientId: lead.patientId, id: { not: lead.id }, ...leads.leadScope(req.user!) }, select: { id: true, code: true, status: true, createdAt: true } });
  ok(res, { ...lead, followUps, documents, treatmentPlans: treatmentPlans.map(presentPlan), visaLetters, arrival, conversations, otherLeads });
}

export async function create(req: Request, res: Response) {
  const lead = await leads.createLead(req.user!, res.locals.body);
  await audit(req, "lead.create", "Lead", lead.id, { code: lead.code });
  created(res, lead);
}

export async function update(req: Request, res: Response) {
  const lead = await leads.updateLead(req.user!, req.params.id as string, res.locals.body);
  await audit(req, "lead.update", "Lead", lead.id, res.locals.body);
  ok(res, lead);
}

export async function changeStatus(req: Request, res: Response) {
  const { status, note, lostReason } = res.locals.body;
  const lead = await leads.changeStatus(req.user!, req.params.id as string, status, note, lostReason);
  await audit(req, "lead.status", "Lead", lead.id, { status });
  ok(res, lead);
}

export async function assign(req: Request, res: Response) {
  const lead = await leads.assignLead(req.user!, req.params.id as string, res.locals.body.ownerId);
  await audit(req, "lead.assign", "Lead", lead.id, { ownerId: res.locals.body.ownerId });
  ok(res, lead);
}

export async function remove(req: Request, res: Response) {
  const lead = await leads.softDeleteLead(req.user!, req.params.id as string);
  await audit(req, "lead.delete", "Lead", lead.id, { code: lead.code, patient: lead.patient.fullName });
  ok(res, { deleted: true });
}

export async function activities(req: Request, res: Response) {
  const lead = await leads.getLeadForUser(req.user!, req.params.id as string);
  const rows = await prisma.leadActivity.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: "desc" }, include: { user: { select: { id: true, name: true } } }, take: 200 });
  ok(res, rows);
}

export async function addNote(req: Request, res: Response) {
  const lead = await leads.getLeadForUser(req.user!, req.params.id as string);
  await leads.logActivity(prisma, lead.id, req.user!.id, "NOTE", res.locals.body.note);
  created(res, { added: true });
}

/** Kanban board: leads grouped by status with per-column totals. */
export async function pipeline(req: Request, res: Response) {
  const q = res.locals.query as ListLeadsQuery & { perColumn?: number };
  const where = leads.buildLeadWhere(req.user!, q, { ignoreStatus: true });
  const statuses: LeadStatus[] = [...leads.STATUS_ORDER, "DROPPED", "INVALID", ...leads.INACTIVE];
  const perColumn = Math.min(Number(req.query.perColumn) || 50, 200);
  const columns = await Promise.all(
    statuses.map(async (status) => {
      const w: Prisma.LeadWhereInput = { AND: [where, { status }] };
      const [count, value, items] = await Promise.all([
        prisma.lead.count({ where: w }),
        prisma.lead.aggregate({ where: w, _sum: { estimatedValueInr: true } }),
        prisma.lead.findMany({ where: w, orderBy: { statusChangedAt: "desc" }, take: perColumn, include: leads.leadInclude }),
      ]);
      return { status, label: leads.STATUS_LABEL[status], count, valueInr: Number(value._sum.estimatedValueInr ?? 0), items };
    }),
  );
  ok(res, columns);
}

/** Imports one chunk of CSV rows. Meta lead ids map to the webhook's key, so a lead is never added twice. */
export async function importRows(req: Request, res: Response) {
  const { rows, defaultChannel } = req.body as { rows: Record<string, string | undefined>[]; defaultChannel: LeadChannel };
  let imported = 0;
  let duplicates = 0;
  let skipped = 0;
  const errors: string[] = [];
  for (const [i, r] of rows.entries()) {
    const fullName = r.fullName?.trim();
    if (!fullName && !r.phone && !r.email) { skipped++; continue; }
    const metaId = r.externalId?.replace(/^l:/i, "").trim();
    const date = r.createdAt ? new Date(r.createdAt) : undefined;
    const submittedAt = date && !Number.isNaN(date.getTime()) ? date : undefined;
    const externalRef = metaId && /^\d{6,}$/.test(metaId)
      ? `fb-leadgen:${metaId}`
      : `csv:${createHash("sha256").update([fullName, r.phone, r.email, r.createdAt, metaId].map((v) => (v ?? "").toLowerCase()).join("|")).digest("hex").slice(0, 32)}`;
    try {
      const result = await processInboundLead({
        channel: (r.channel as LeadChannel) ?? defaultChannel,
        externalRef,
        fullName: fullName || r.phone || r.email || "Imported lead",
        email: r.email || undefined,
        phone: r.phone || undefined,
        country: r.country || undefined,
        campaignExternalId: r.campaignId || undefined,
        campaignName: r.campaignName || undefined,
        enquiry: r.enquiry || undefined,
        submittedAt,
      }, { silent: true });
      if (result.duplicate) duplicates++; else imported++;
    } catch (e) {
      skipped++;
      if (errors.length < 5) errors.push(`Row ${i + 1}: ${(e as Error).message}`.slice(0, 200));
    }
  }
  await audit(req, "lead.csv_import", "Lead", undefined, { imported, duplicates, skipped });
  ok(res, { imported, duplicates, skipped, errors });
}
type LeadChannel = import("@prisma/client").Channel;
