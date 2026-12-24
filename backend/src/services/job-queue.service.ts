import os from "node:os";
import { Prisma, type Job } from "@prisma/client";
import { logger } from "../config/logger.js";
import { prisma } from "../config/prisma.js";

/**
 * Durable background jobs in PostgreSQL (no Redis needed; works through the Supabase pooler).
 *
 * Duplicate protection:
 *  - Every job has a unique idempotency key: enqueueing the same work again returns the existing job.
 *  - Jobs are claimed with FOR UPDATE SKIP LOCKED, so two workers never run the same job.
 *  - A handler that talks to the outside world (sending a message) is registered with crashSafe: false.
 *    If the server stops while it runs, the job becomes NEEDS_REVIEW instead of running again, because
 *    the message may already have been sent. A handler signals the same uncertainty with UncertainOutcomeError.
 */

export const WORKER_ID = `${os.hostname()}:${process.pid}`;

/** The outcome is unknown (e.g. the provider timed out after the request was sent): never retry automatically. */
export class UncertainOutcomeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UncertainOutcomeError";
  }
}

/** Retrying cannot help (bad input, opted-out patient…): fail now. */
export class PermanentJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentJobError";
  }
}

/** Not now (paused, outside the send window): run again at `until` without using up an attempt. */
export class DeferJobError extends Error {
  constructor(public until: Date, message: string) {
    super(message);
    this.name = "DeferJobError";
  }
}

export type JobHandler = {
  run: (payload: Prisma.JsonValue, job: Job) => Promise<unknown>;
  /** May the job run again after the server stopped mid-run? false for anything that sends a message. */
  crashSafe: boolean;
};

const handlers = new Map<string, JobHandler>();

export function registerJobHandler(type: string, handler: JobHandler) {
  handlers.set(type, handler);
}

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * Adds a job unless one with the same idempotency key exists (in any status). Safe inside a transaction:
 * it uses ON CONFLICT DO NOTHING rather than catching a unique-constraint error.
 */
export async function enqueueJob(
  type: string,
  payload: Prisma.InputJsonValue,
  opts: { idempotencyKey: string; runAt?: Date; maxAttempts?: number; entityType?: string; entityId?: string; ruleId?: string | null },
  db: Db = prisma,
): Promise<{ job: Job; created: boolean }> {
  const { count } = await db.job.createMany({
    data: [{
      type, payload, idempotencyKey: opts.idempotencyKey, runAt: opts.runAt ?? new Date(), maxAttempts: opts.maxAttempts ?? 5,
      entityType: opts.entityType ?? null, entityId: opts.entityId ?? null, ruleId: opts.ruleId ?? null,
    }],
    skipDuplicates: true,
  });
  const job = await db.job.findUniqueOrThrow({ where: { idempotencyKey: opts.idempotencyKey } });
  return { job, created: count === 1 };
}

/** Atomically marks up to `limit` due jobs as RUNNING for this worker and returns them. */
export async function claimJobs(limit = 10, now = new Date()): Promise<Job[]> {
  return prisma.$queryRaw<Job[]>`
    UPDATE "Job"
       SET "status" = 'RUNNING'::"JobStatus", "lockedAt" = ${now}, "lockedBy" = ${WORKER_ID},
           "attempts" = "attempts" + 1, "updatedAt" = ${now}
     WHERE "id" IN (
       SELECT "id" FROM "Job"
        WHERE "status" = 'QUEUED'::"JobStatus" AND "runAt" <= ${now}
        ORDER BY "runAt"
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
     )
     RETURNING *`;
}

/** 30 s, 1 min, 2 min … capped at 30 min. */
export const retryDelayMs = (attempt: number) => Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 30 * 60_000);

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 1000);

async function finish(job: Job, data: Prisma.JobUpdateManyMutationInput) {
  // Only the worker that holds the lock may finish the job.
  await prisma.job.updateMany({ where: { id: job.id, status: "RUNNING", lockedBy: job.lockedBy }, data: { lockedAt: null, ...data } });
}

export async function runJob(job: Job) {
  const handler = handlers.get(job.type);
  if (!handler) {
    await finish(job, { status: "FAILED", lastError: `No handler registered for job type "${job.type}"`, completedAt: new Date() });
    return;
  }
  try {
    const result = await handler.run(job.payload, job);
    await finish(job, { status: "SUCCEEDED", result: (result ?? undefined) as Prisma.InputJsonValue | undefined, lastError: null, completedAt: new Date() });
  } catch (e) {
    const lastError = errorText(e);
    if (e instanceof DeferJobError) {
      await finish(job, { status: "QUEUED", lastError, lockedBy: null, runAt: e.until, attempts: { decrement: 1 } });
    } else if (e instanceof UncertainOutcomeError) {
      await finish(job, { status: "NEEDS_REVIEW", lastError });
      logger.warn({ jobId: job.id, type: job.type }, "Job outcome uncertain; needs review");
    } else if (e instanceof PermanentJobError || job.attempts >= job.maxAttempts) {
      await finish(job, { status: "FAILED", lastError, completedAt: new Date() });
      logger.error({ jobId: job.id, type: job.type, error: lastError }, "Job failed");
    } else {
      await finish(job, { status: "QUEUED", lastError, lockedBy: null, runAt: new Date(Date.now() + retryDelayMs(job.attempts)) });
    }
  }
}

export async function processDueJobs(limit = 10) {
  const jobs = await claimJobs(limit);
  for (const job of jobs) await runJob(job);
  return jobs.length;
}

/**
 * Jobs left RUNNING by a stopped server. Crash-safe handlers go back to the queue (if attempts remain);
 * anything that may have sent a message goes to NEEDS_REVIEW and is never resent automatically.
 */
export async function recoverStaleJobs(staleMs = 10 * 60_000) {
  const stale = await prisma.job.findMany({ where: { status: "RUNNING", lockedAt: { lt: new Date(Date.now() - staleMs) } }, take: 200 });
  for (const job of stale) {
    const retry = handlers.get(job.type)?.crashSafe && job.attempts < job.maxAttempts;
    await prisma.job.updateMany({
      where: { id: job.id, status: "RUNNING", lockedAt: job.lockedAt },
      data: retry
        ? { status: "QUEUED", lockedAt: null, lockedBy: null, runAt: new Date(), lastError: "Interrupted (server stopped); retried" }
        : { status: "NEEDS_REVIEW", lockedAt: null, lastError: "Interrupted while running (server stopped). It may already have taken effect, so it was not retried automatically." },
    });
  }
  return stale.length;
}

/** Cancels queued jobs for a patient (e.g. after STOP, or a reply that ends a follow-up sequence). Running jobs re-check before sending. */
export async function cancelQueuedJobsForPatient(patientId: string, reason: string, db: Db = prisma, types?: string[]) {
  const { count } = await db.job.updateMany({
    where: { status: "QUEUED", payload: { path: ["patientId"], equals: patientId }, ...(types ? { type: { in: types } } : {}) },
    data: { status: "CANCELLED", lastError: reason, cancelReason: reason, completedAt: new Date() },
  });
  return count;
}

/** Cancels queued jobs about one record (a lead, plan, visit…), optionally only some types. Running jobs re-check before acting. */
export async function cancelQueuedJobsForEntity(entityType: string, entityId: string, reason: string, db: Db = prisma, types?: string[]) {
  const { count } = await db.job.updateMany({
    where: { status: "QUEUED", entityType, entityId, ...(types ? { type: { in: types } } : {}) },
    data: { status: "CANCELLED", lastError: reason, cancelReason: reason, completedAt: new Date() },
  });
  return count;
}

/** Puts a NEEDS_REVIEW or FAILED job back in the queue (admin decision) or cancels it. */
export async function resolveJob(id: string, action: "retry" | "cancel") {
  const job = await prisma.job.findUnique({ where: { id } });
  if (!job) return null;
  if (!["NEEDS_REVIEW", "FAILED"].includes(job.status)) return { job, changed: false };
  const updated = await prisma.job.update({
    where: { id },
    data: action === "retry"
      ? { status: "QUEUED", runAt: new Date(), lockedAt: null, lockedBy: null, completedAt: null, maxAttempts: Math.max(job.maxAttempts, job.attempts + 1) }
      : { status: "CANCELLED", completedAt: new Date() },
  });
  return { job: updated, changed: true };
}

/** Polls for due jobs. One process (Hostinger runs a single instance); overlapping ticks are skipped. */
export function startJobWorker(intervalMs = 5_000) {
  let busy = false;
  let ticks = 0;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      if (ticks++ % 60 === 0) await recoverStaleJobs();
      while ((await processDueJobs(10)) === 10) { /* drain the backlog */ }
    } catch (err) {
      logger.error({ error: errorText(err) }, "Job worker tick failed");
    } finally {
      busy = false;
    }
  };
  void tick();
  return setInterval(tick, intervalMs);
}
