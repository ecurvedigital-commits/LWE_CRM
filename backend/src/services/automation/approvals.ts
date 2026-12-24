import type { AutomationApproval, Prisma } from "@prisma/client";
import type { PermissionKey } from "../../config/permissions.js";
import { prisma } from "../../config/prisma.js";
import type { AuthUser } from "../../models/types.js";
import { realtime } from "../../realtime/socket.js";
import { decryptJson, encryptJson } from "../../utils/crypto.js";
import { ApiError } from "../../utils/errors.js";
import { logActivity } from "../lead.service.js";
import { notifyPermissionHolders } from "../notification.service.js";
import { redact } from "./run-log.js";

/**
 * Human-in-the-loop queue for automation actions that are not patient replies (those stay in AiDraft):
 * AI-read documents, patient merges, hospital requests with medical reports, invoices and large broadcasts.
 * Nothing in the CRM changes until a person approves. The full values needed to apply a suggestion are kept
 * encrypted in secretPayload and are never returned by the API.
 */

export type ApprovalKind =
  | "PAYMENT_SUGGESTION" | "PASSPORT_SUGGESTION" | "ARRIVAL_SUGGESTION" | "INSURANCE_SUGGESTION" | "DOCUMENT_TYPE"
  | "PATIENT_MERGE" | "HOSPITAL_REQUEST" | "INVOICE_ISSUE" | "BROADCAST" | "RULE_ACTION" | "LEAD_FIELDS";

type ApplyFn = (a: AutomationApproval, secret: Record<string, unknown> | null, reviewer: AuthUser, edits: Record<string, unknown>) => Promise<unknown>;
type Kind = { title: string; permissions: PermissionKey[]; apply: ApplyFn; onReject?: (a: AutomationApproval) => Promise<void>; requireDifferentReviewer?: boolean };
const kinds = new Map<string, Kind>();

export function registerApprovalKind(kind: ApprovalKind, def: Kind) {
  kinds.set(kind, def);
}

export const approvalKindInfo = (kind: string) => kinds.get(kind);

export async function createApproval(input: {
  kind: ApprovalKind; entityType: string; entityId: string; leadId?: string | null; title: string;
  payload: Record<string, unknown>; secret?: Record<string, unknown> | null; requestedById?: string | null; runId?: string | null; expiresAt?: Date | null;
}) {
  // One pending approval per kind and record: a repeated suggestion refreshes it instead of piling up.
  const existing = await prisma.automationApproval.findFirst({ where: { kind: input.kind, entityId: input.entityId, status: "PENDING" } });
  const data = {
    title: input.title.slice(0, 200), payload: redact(input.payload) as Prisma.InputJsonValue,
    secretPayload: input.secret ? encryptJson(input.secret) : null, leadId: input.leadId ?? null,
    requestedById: input.requestedById ?? null, requestedByRunId: input.runId ?? null, expiresAt: input.expiresAt ?? null,
  };
  const row = existing
    ? await prisma.automationApproval.update({ where: { id: existing.id }, data })
    : await prisma.automationApproval.create({ data: { kind: input.kind, entityType: input.entityType, entityId: input.entityId, ...data } });
  if (!existing) {
    const perms = kinds.get(input.kind)?.permissions ?? ["automation.approve"];
    await notifyPermissionHolders(perms[0], { type: "automation.approval", title: "Approval needed", body: row.title, link: "/automations?tab=approvals" }, input.requestedById ?? undefined);
  }
  realtime.automationEvent("automation:approval", { id: row.id, status: row.status });
  return row;
}

/** What the API returns: never the encrypted payload. */
export const presentApproval = ({ secretPayload: _secret, ...a }: AutomationApproval) => ({ ...a, hasSecret: !!_secret });

function assertCan(user: AuthUser, kind: Kind | undefined) {
  if (!user.permissions.has("automation.approve")) throw ApiError.forbidden();
  if (kind && !kind.permissions.every((p) => user.permissions.has(p))) throw ApiError.forbidden(`This approval also needs: ${kind.permissions.join(", ")}`);
}

export async function approve(id: string, user: AuthUser, edits: Record<string, unknown> = {}, note?: string) {
  const a = await prisma.automationApproval.findUnique({ where: { id } });
  if (!a) throw ApiError.notFound("Approval");
  if (a.status !== "PENDING") throw ApiError.conflict(`This approval is already ${a.status.toLowerCase()}`);
  if (a.expiresAt && a.expiresAt < new Date()) {
    await prisma.automationApproval.update({ where: { id }, data: { status: "EXPIRED" } });
    throw ApiError.conflict("This approval has expired");
  }
  const kind = kinds.get(a.kind);
  assertCan(user, kind);
  if (!kind) throw ApiError.badRequest(`Unknown approval kind ${a.kind}`);
  if (kind.requireDifferentReviewer && a.requestedById === user.id) throw ApiError.forbidden("A different person must approve this");
  // Claim it first, so two reviewers clicking at once cannot both apply it.
  const claimed = await prisma.automationApproval.updateMany({ where: { id, status: "PENDING" }, data: { status: "APPROVED", reviewedById: user.id, reviewedAt: new Date(), note: note ?? null } });
  if (!claimed.count) throw ApiError.conflict("Someone else already handled this approval");
  try {
    const result = await kind.apply(a, decryptJson<Record<string, unknown>>(a.secretPayload), user, edits);
    const done = await prisma.automationApproval.update({ where: { id }, data: { result: (redact(result ?? {}) as Prisma.InputJsonValue), secretPayload: null } });
    if (a.leadId) await logActivity(prisma, a.leadId, user.id, "NOTE", `Approved: ${a.title}`, { metadata: { approvalId: id, kind: a.kind } }).catch(() => undefined);
    realtime.automationEvent("automation:approval", { id, status: "APPROVED" });
    return presentApproval(done);
  } catch (e) {
    // Applying failed: put it back so it can be fixed and approved again.
    await prisma.automationApproval.update({ where: { id }, data: { status: "PENDING", reviewedById: null, reviewedAt: null } });
    throw e;
  }
}

export async function reject(id: string, user: AuthUser, note?: string) {
  const a = await prisma.automationApproval.findUnique({ where: { id } });
  if (!a) throw ApiError.notFound("Approval");
  if (a.status !== "PENDING") throw ApiError.conflict(`This approval is already ${a.status.toLowerCase()}`);
  const kind = kinds.get(a.kind);
  assertCan(user, kind);
  const done = await prisma.automationApproval.update({ where: { id }, data: { status: "REJECTED", reviewedById: user.id, reviewedAt: new Date(), note: note ?? null, secretPayload: null } });
  await kind?.onReject?.(a);
  if (a.leadId) await logActivity(prisma, a.leadId, user.id, "NOTE", `Rejected: ${a.title}${note ? ` – ${note}` : ""}`, { metadata: { approvalId: id, kind: a.kind } }).catch(() => undefined);
  realtime.automationEvent("automation:approval", { id, status: "REJECTED" });
  return presentApproval(done);
}
