import type { Request, Response } from "express";
import type { Channel } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { can } from "../middleware/auth.js";
import { audit } from "../services/audit.service.js";
import { hashPassword } from "../services/auth.service.js";
import * as integrations from "../services/integration.service.js";
import { startLeadImport, startMetaHistoryImport } from "../services/meta-history.service.js";
import { INTEGRATED_CHANNELS } from "../integrations/registry.js";
import { ApiError } from "../utils/errors.js";
import { skipTake } from "../utils/pagination.js";
import { created, ok, paginationMeta } from "../utils/response.js";
import { passwordRule } from "../validators/auth.validators.js";
import { channelEnum, nullableString, optionalString } from "../validators/common.js";
import { leadScope } from "../services/lead.service.js";
import { patientScope } from "./patient.controller.js";
import { conversationScope } from "./conversation.controller.js";

// ───────────────────────────── Users ─────────────────────────────
export const createUserSchema = z.object({
  name: z.string().trim().min(2), email: z.string().trim().toLowerCase().email(), phone: nullableString,
  roleKey: z.string().min(1), password: passwordRule, isActive: z.boolean().default(true),
});
export const updateUserSchema = z.object({
  name: z.string().trim().min(2).optional(), phone: nullableString, roleKey: z.string().optional(),
  isActive: z.boolean().optional(), password: passwordRule.optional(),
});

const userSelect = { id: true, name: true, email: true, phone: true, isActive: true, lastLoginAt: true, createdAt: true, role: { select: { key: true, name: true } } };

export async function listUsers(req: Request, res: Response) {
  const full = can(req.user, "users.manage");
  const users = await prisma.user.findMany({
    where: full && req.query.all === "1" ? {} : { isActive: true },
    orderBy: { name: "asc" },
    select: full ? userSelect : { id: true, name: true, role: { select: { key: true, name: true } } },
  });
  ok(res, users);
}

async function assertRoleAssignable(req: Request, roleKey: string) {
  const role = await prisma.role.findUnique({ where: { key: roleKey } });
  if (!role) throw ApiError.badRequest("Unknown role");
  const mine = await prisma.role.findUniqueOrThrow({ where: { key: req.user!.roleKey } });
  if (role.level > mine.level) throw ApiError.forbidden("You cannot assign a role more senior than your own");
  return role;
}

export async function createUser(req: Request, res: Response) {
  const b = res.locals.body;
  const role = await assertRoleAssignable(req, b.roleKey);
  const user = await prisma.user.create({ data: { name: b.name, email: b.email, phone: b.phone, roleId: role.id, isActive: b.isActive, passwordHash: await hashPassword(b.password) }, select: userSelect });
  await audit(req, "user.create", "User", user.id, { email: b.email, role: b.roleKey });
  created(res, user);
}

export async function updateUser(req: Request, res: Response) {
  const b = res.locals.body;
  const target = await prisma.user.findUnique({ where: { id: req.params.id as string }, include: { role: true } });
  if (!target) throw ApiError.notFound("User");
  const mine = await prisma.role.findUniqueOrThrow({ where: { key: req.user!.roleKey } });
  if (target.role.level > mine.level) throw ApiError.forbidden("You cannot edit a more senior user");
  if (target.id === req.user!.id && b.isActive === false) throw ApiError.badRequest("You cannot deactivate your own account");
  const role = b.roleKey ? await assertRoleAssignable(req, b.roleKey) : null;
  const user = await prisma.user.update({
    where: { id: target.id },
    data: { name: b.name, phone: b.phone, isActive: b.isActive, ...(role ? { roleId: role.id } : {}), ...(b.password ? { passwordHash: await hashPassword(b.password) } : {}) },
    select: userSelect,
  });
  if (b.isActive === false || b.password) await prisma.refreshToken.deleteMany({ where: { userId: target.id } });
  await audit(req, "user.update", "User", user.id, { ...b, password: b.password ? "[changed]" : undefined });
  ok(res, user);
}

export async function listRoles(_req: Request, res: Response) {
  ok(res, await prisma.role.findMany({ orderBy: { level: "desc" }, include: { permissions: { include: { permission: { select: { key: true, description: true } } } }, _count: { select: { users: true } } } }));
}

// ─────────────── Catalogues (sources, treatments, campaigns) ───────────────
export const sourceSchema = z.object({ name: z.string().trim().min(2), channel: channelEnum, isActive: z.boolean().default(true) });
export const treatmentSchema = z.object({
  name: z.string().trim().min(2), category: z.string().trim().min(2), description: nullableString,
  avgCostInr: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().min(0).nullable().optional()), isActive: z.boolean().default(true),
});
export const campaignSchema = z.object({
  name: z.string().trim().min(2), channel: channelEnum, status: z.enum(["DRAFT", "ACTIVE", "PAUSED", "COMPLETED"]).default("ACTIVE"),
  budgetInr: z.preprocess((v) => (v === "" ? null : v), z.coerce.number().min(0).nullable().optional()),
  startDate: z.preprocess((v) => (v === "" ? null : v), z.coerce.date().nullable().optional()),
  endDate: z.preprocess((v) => (v === "" ? null : v), z.coerce.date().nullable().optional()),
  externalId: nullableString,
});

export const catalog = {
  sources: async (_req: Request, res: Response) => ok(res, await prisma.leadSource.findMany({ orderBy: [{ isActive: "desc" }, { name: "asc" }], include: { _count: { select: { leads: true } } } })),
  createSource: async (req: Request, res: Response) => { const r = await prisma.leadSource.create({ data: res.locals.body }); await audit(req, "source.create", "LeadSource", r.id); created(res, r); },
  updateSource: async (req: Request, res: Response) => ok(res, await prisma.leadSource.update({ where: { id: req.params.id as string }, data: res.locals.body })),
  treatments: async (_req: Request, res: Response) => ok(res, await prisma.treatment.findMany({ orderBy: [{ category: "asc" }, { name: "asc" }] })),
  createTreatment: async (req: Request, res: Response) => { const r = await prisma.treatment.create({ data: res.locals.body }); await audit(req, "treatment.create", "Treatment", r.id); created(res, r); },
  updateTreatment: async (req: Request, res: Response) => ok(res, await prisma.treatment.update({ where: { id: req.params.id as string }, data: res.locals.body })),
  campaigns: async (_req: Request, res: Response) => ok(res, await prisma.campaign.findMany({ orderBy: [{ status: "asc" }, { name: "asc" }], include: { _count: { select: { leads: true } } } })),
  createCampaign: async (req: Request, res: Response) => { const r = await prisma.campaign.create({ data: res.locals.body }); await audit(req, "campaign.create", "Campaign", r.id); created(res, r); },
  updateCampaign: async (req: Request, res: Response) => ok(res, await prisma.campaign.update({ where: { id: req.params.id as string }, data: res.locals.body })),
  countries: async (req: Request, res: Response) => {
    const rows = await prisma.patient.findMany({ where: { country: { not: null }, ...patientScope(req.user!) }, distinct: ["country"], select: { country: true }, orderBy: { country: "asc" } });
    ok(res, rows.map((r) => r.country));
  },
};

// ───────────────────────────── Channels ─────────────────────────────
const channelParam = (req: Request) => {
  const c = String(req.params.channel).toUpperCase() as Channel;
  if (!INTEGRATED_CHANNELS.includes(c)) throw ApiError.notFound("Channel");
  return c;
};

/** Connection status is visible to everyone (sidebar indicators); credentials metadata only to channel admins. */
export async function listChannels(req: Request, res: Response) {
  const rows = await integrations.listConnections();
  if (can(req.user, "channels.manage")) return ok(res, rows);
  ok(res, rows.map(({ channel, label, status, displayName, lastSyncAt }) => ({ channel, label, status, displayName, lastSyncAt })));
}
export async function saveChannel(req: Request, res: Response) {
  const channel = channelParam(req);
  const values = z.record(z.string().max(4000).nullable()).parse(req.body?.credentials ?? {});
  const result = await integrations.saveCredentials(channel, values);
  await audit(req, "channel.credentials_update", "ChannelConnection", channel, { fields: Object.keys(values), verified: result.ok });
  ok(res, { result, connection: (await integrations.listConnections()).find((c) => c.channel === channel) });
}
export async function verifyChannel(req: Request, res: Response) {
  const channel = channelParam(req);
  const result = await integrations.verifyConnection(channel);
  await audit(req, "channel.verify", "ChannelConnection", channel, { ok: result.ok });
  ok(res, { result, connection: (await integrations.listConnections()).find((c) => c.channel === channel) });
}
export async function importChannelHistory(req: Request, res: Response) {
  const channel = channelParam(req);
  if (channel !== "FACEBOOK" && channel !== "INSTAGRAM" && channel !== "GMAIL") throw ApiError.badRequest("History import is available for Facebook, Instagram and Gmail");
  const result = await startMetaHistoryImport(channel);
  await audit(req, "channel.history_import", "ChannelConnection", channel);
  ok(res, result, undefined, 202);
}
export async function importFacebookLeads(req: Request, res: Response) {
  const result = await startLeadImport();
  await audit(req, "channel.leads_import", "ChannelConnection", "FACEBOOK");
  ok(res, result, undefined, 202);
}
/** Turns imported e-mail threads into leads (skips automated senders). Runs in the background; poll import-history/:logId. */
export async function createGmailLeads(req: Request, res: Response) {
  const log = await prisma.integrationLog.create({ data: { channel: "GMAIL", direction: "INBOUND", eventType: "history.import", status: "RECEIVED", payload: { kind: "email-leads" } } });
  integrations.createLeadsForImportedChats("GMAIL", { includeEmail: true })
    .then((leadsCreated) => prisma.integrationLog.update({ where: { id: log.id }, data: { status: "PROCESSED", payload: { kind: "email-leads", leadsCreated }, processedAt: new Date() } }))
    .catch((e) => prisma.integrationLog.update({ where: { id: log.id }, data: { status: "FAILED", error: (e as Error).message?.slice(0, 1000), processedAt: new Date() } }).catch(() => undefined));
  await audit(req, "channel.gmail_leads", "ChannelConnection", "GMAIL");
  ok(res, { logId: log.id }, undefined, 202);
}
export async function channelHistoryImportStatus(req: Request, res: Response) {
  const row = await prisma.integrationLog.findFirst({ where: { id: String(req.params.logId), eventType: "history.import" }, select: { status: true, payload: true, error: true } });
  if (!row) throw ApiError.notFound("Import");
  ok(res, row);
}
/** The latest import of each kind for a channel (chats / emails, ad leads), shown in Settings with its warnings. */
export async function latestChannelImports(req: Request, res: Response) {
  const channel = channelParam(req);
  const rows = await prisma.integrationLog.findMany({
    where: { channel, eventType: "history.import" }, orderBy: { createdAt: "desc" }, take: 30,
    select: { id: true, status: true, payload: true, error: true, createdAt: true, processedAt: true },
  });
  const kindOf = (p: unknown) => String((p as { kind?: string } | null)?.kind ?? "chats");
  const latest: Record<string, (typeof rows)[number]> = {};
  for (const r of rows) {
    const k = kindOf(r.payload);
    if (!latest[k]) latest[k] = { ...r, payload: r.payload && typeof r.payload === "object" ? { ...(r.payload as object), raw: undefined } : r.payload };
  }
  ok(res, latest);
}
export async function disconnectChannel(req: Request, res: Response) {
  const channel = channelParam(req);
  const result = await integrations.disconnect(channel);
  await audit(req, "channel.disconnect", "ChannelConnection", channel);
  ok(res, result);
}
export async function integrationLogs(req: Request, res: Response) {
  const q = z.object({ page: z.coerce.number().default(1), pageSize: z.coerce.number().max(100).default(25), channel: channelEnum.optional(), status: optionalString }).parse(req.query);
  const where = { ...(q.channel ? { channel: q.channel } : {}), ...(q.status ? { status: q.status as never } : {}) };
  const [total, rows] = await Promise.all([
    prisma.integrationLog.count({ where }),
    prisma.integrationLog.findMany({ where, orderBy: { createdAt: "desc" }, ...skipTake(q.page, q.pageSize), select: { id: true, channel: true, direction: true, eventType: true, externalEventId: true, status: true, attempts: true, error: true, createdAt: true, processedAt: true } }),
  ]);
  ok(res, rows, paginationMeta(q.page, q.pageSize, total));
}

const LOG_STATUSES = ["RECEIVED", "PROCESSED", "DUPLICATE", "FAILED", "IGNORED"] as const;

export async function deleteIntegrationLog(req: Request, res: Response) {
  const id = String(req.params.id);
  const { count } = await prisma.integrationLog.deleteMany({ where: { id } });
  if (!count) throw ApiError.notFound("Integration event");
  await audit(req, "integration_log.delete", "IntegrationLog", id);
  ok(res, { deleted: count });
}

/** Clears the log: everything, or only one status / channel (e.g. ?status=FAILED). */
export async function clearIntegrationLogs(req: Request, res: Response) {
  const q = z.object({ channel: channelEnum.optional(), status: z.enum(LOG_STATUSES).optional() }).parse(req.query);
  const where = { ...(q.channel ? { channel: q.channel } : {}), ...(q.status ? { status: q.status } : {}) };
  const { count } = await prisma.integrationLog.deleteMany({ where });
  await audit(req, "integration_log.clear", "IntegrationLog", q.status ?? q.channel ?? "all", { ...q, deleted: count });
  ok(res, { deleted: count });
}

// ─────────────────── Notifications, saved filters, audit, search ───────────────────
export async function notifications(req: Request, res: Response) {
  const [rows, unread] = await Promise.all([
    prisma.notification.findMany({ where: { userId: req.user!.id }, orderBy: { createdAt: "desc" }, take: 30 }),
    prisma.notification.count({ where: { userId: req.user!.id, readAt: null } }),
  ]);
  ok(res, rows, { unread });
}
export async function markNotificationsRead(req: Request, res: Response) {
  const ids = z.object({ ids: z.array(z.string()).optional() }).parse(req.body ?? {}).ids;
  await prisma.notification.updateMany({ where: { userId: req.user!.id, readAt: null, ...(ids ? { id: { in: ids } } : {}) }, data: { readAt: new Date() } });
  ok(res, { read: true });
}

export const savedFilterSchema = z.object({ module: z.string().min(1).max(40), name: z.string().trim().min(1).max(60), filters: z.record(z.unknown()) });
export async function listSavedFilters(req: Request, res: Response) {
  ok(res, await prisma.savedFilter.findMany({ where: { userId: req.user!.id, ...(req.query.module ? { module: String(req.query.module) } : {}) }, orderBy: { name: "asc" } }));
}
export async function saveFilter(req: Request, res: Response) {
  const b = res.locals.body;
  const row = await prisma.savedFilter.upsert({ where: { userId_module_name: { userId: req.user!.id, module: b.module, name: b.name } }, update: { filters: b.filters }, create: { ...b, userId: req.user!.id } });
  created(res, row);
}
export async function deleteSavedFilter(req: Request, res: Response) {
  await prisma.savedFilter.deleteMany({ where: { id: req.params.id as string, userId: req.user!.id } });
  ok(res, { deleted: true });
}

export async function auditLogs(req: Request, res: Response) {
  const q = z.object({ page: z.coerce.number().default(1), pageSize: z.coerce.number().max(100).default(50), entity: optionalString, userId: optionalString }).parse(req.query);
  const where = { ...(q.entity ? { entity: q.entity } : {}), ...(q.userId ? { userId: q.userId } : {}) };
  const [total, rows] = await Promise.all([prisma.auditLog.count({ where }), prisma.auditLog.findMany({ where, orderBy: { createdAt: "desc" }, ...skipTake(q.page, q.pageSize), include: { user: { select: { name: true } } } })]);
  ok(res, rows, paginationMeta(q.page, q.pageSize, total));
}

export const auditLogDeleteSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100).refine((ids) => new Set(ids).size === ids.length, "Duplicate audit log IDs are not allowed"),
});

export async function deleteAuditLogs(req: Request, res: Response) {
  const { ids } = res.locals.body as z.infer<typeof auditLogDeleteSchema>;
  const deleted = await prisma.$transaction(async (tx) => {
    const selected = await tx.auditLog.findMany({ where: { id: { in: ids } }, select: { id: true, action: true } });
    if (selected.length !== ids.length) throw ApiError.badRequest("Some selected audit entries are no longer available. Refresh and try again.");
    if (selected.some((entry) => entry.action === "audit_log.delete")) {
      throw ApiError.forbidden("Audit-log deletion records cannot be deleted.");
    }

    const { count } = await tx.auditLog.deleteMany({ where: { id: { in: ids } } });
    await tx.auditLog.create({
      data: {
        userId: req.user!.id,
        action: "audit_log.delete",
        entity: "AuditLog",
        changes: { deletedIds: ids, deletedCount: count },
        ip: req.ip,
        userAgent: req.get("user-agent")?.slice(0, 255),
      },
    });
    return count;
  });
  ok(res, { deleted });
}

/** Header search: leads + conversations the user may see. */
export async function globalSearch(req: Request, res: Response) {
  const s = String(req.query.q ?? "").trim();
  if (s.length < 2) return ok(res, { leads: [], conversations: [] });
  const digits = s.replace(/[^\d]/g, "");
  const [leads, conversations] = await Promise.all([
    can(req.user, "leads.read.all") || can(req.user, "leads.read.own")
      ? prisma.lead.findMany({
          where: { ...leadScope(req.user!), OR: [{ code: { contains: s, mode: "insensitive" } }, { patient: { fullName: { contains: s, mode: "insensitive" } } }, { patient: { email: { contains: s, mode: "insensitive" } } }, ...(digits.length >= 4 ? [{ patient: { phone: { contains: digits } } }] : [])] },
          take: 6, orderBy: { lastActivityAt: "desc" }, select: { id: true, code: true, status: true, channel: true, patient: { select: { fullName: true, country: true } } },
        })
      : [],
    can(req.user, "inbox.read")
      ? prisma.conversation.findMany({
          where: { ...conversationScope(req.user!), OR: [{ contactName: { contains: s, mode: "insensitive" } }, { contactHandle: { contains: s, mode: "insensitive" } }, { lastMessagePreview: { contains: s, mode: "insensitive" } }] },
          take: 6, orderBy: { lastMessageAt: "desc" }, select: { id: true, channel: true, contactName: true, lastMessagePreview: true },
        })
      : [],
  ]);
  ok(res, { leads, conversations });
}
