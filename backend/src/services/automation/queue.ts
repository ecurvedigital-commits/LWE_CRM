import type { Prisma } from "@prisma/client";
import { logger } from "../../config/logger.js";
import { prisma } from "../../config/prisma.js";
import { realtime } from "../../realtime/socket.js";
import { cancelQueuedJobsForEntity, enqueueJob } from "../job-queue.service.js";

/**
 * Automation jobs live in the existing Job table (type "auto.*"). The idempotency key is unique, so planning the same
 * work twice (overlapping scans, restarts, two servers, double clicks) creates one job and sends one message.
 */

export const AUTO_PREFIX = "auto.";
export type EntityType = "Lead" | "Patient" | "TreatmentPlan" | "PatientArrival" | "PaymentDue" | "Payment" | "Invoice" | "PartnerLedgerEntry" | "Feedback" | "HospitalRequest" | "Broadcast" | "System";

type Db = Prisma.TransactionClient | typeof prisma;

export async function scheduleAutomation(
  type: string,
  payload: Record<string, unknown> & { patientId?: string | null; leadId?: string | null },
  opts: { key: string; runAt?: Date; entityType: EntityType; entityId: string; ruleId?: string | null; maxAttempts?: number },
  db: Db = prisma,
) {
  const r = await enqueueJob(`${AUTO_PREFIX}${type}`, payload as Prisma.InputJsonValue, {
    idempotencyKey: opts.key, runAt: opts.runAt, maxAttempts: opts.maxAttempts ?? 3, entityType: opts.entityType, entityId: opts.entityId, ruleId: opts.ruleId,
  }, db);
  if (r.created) realtime.automationEvent("automation:queue", { type, entityType: opts.entityType });
  return r;
}

/** Cancels pending automation jobs for a record. `types` are short names ("tp_followup"), without the "auto." prefix. */
export async function cancelAutomations(entityType: EntityType, entityId: string, reason: string, types?: string[], db: Db = prisma) {
  const n = await cancelQueuedJobsForEntity(entityType, entityId, reason, db, types?.map((t) => `${AUTO_PREFIX}${t}`));
  if (n) realtime.automationEvent("automation:queue", { cancelled: n, entityType });
  return n;
}

/** Cancels queued automation jobs whose payload names this lead (any entity type). */
export async function cancelAutomationsForLead(leadId: string, reason: string, types?: string[], db: Db = prisma) {
  const { count } = await db.job.updateMany({
    where: { status: "QUEUED", type: types ? { in: types.map((t) => `${AUTO_PREFIX}${t}`) } : { startsWith: AUTO_PREFIX }, payload: { path: ["leadId"], equals: leadId } },
    data: { status: "CANCELLED", lastError: reason, cancelReason: reason, completedAt: new Date() },
  });
  if (count) realtime.automationEvent("automation:queue", { cancelled: count });
  return count;
}

/** Stable 32-bit hash for pg advisory locks. */
function lockId(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (Math.imul(31, h) + name.charCodeAt(i)) | 0;
  return h;
}

/**
 * Runs `fn` only if no other server holds the lock (session-level advisory lock on a dedicated connection inside a
 * transaction, so pooled connections never keep a stale lock). Returns undefined when the lock is taken.
 */
export async function withAdvisoryLock<T>(name: string, fn: () => Promise<T>, timeoutMs = 10 * 60_000): Promise<T | undefined> {
  const id = lockId(`auto:${name}`);
  try {
    return await prisma.$transaction(async (tx) => {
      const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${id}) AS locked`;
      if (!locked) return undefined;
      return fn();
    }, { timeout: timeoutMs, maxWait: 5_000 });
  } catch (err) {
    logger.error({ error: (err as Error).message, scanner: name }, "Automation scan failed");
    return undefined;
  }
}
