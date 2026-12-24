import { Prisma, type AutomationRunStatus } from "@prisma/client";
import { logger } from "../../config/logger.js";
import { prisma } from "../../config/prisma.js";
import { realtime } from "../../realtime/socket.js";

/**
 * Automation run log. Every action an automation takes, skips or fails is one row, so staff can see exactly
 * what happened and why. Details are redacted before they are stored: no secrets, tokens or full ID numbers.
 */

const SECRET_KEYS = /(token|secret|password|apikey|api_key|authorization|cookie|credential|passport(number)?|nationalid|aadhaar|policy(number)?|cardnumber|iban|swift)/i;

/** Masks e-mail addresses, long digit runs (phones, ID and card numbers) and bearer tokens in free text. */
export function redactText(s: string) {
  return s
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, (m) => `${m[0]}•••@${m.split("@")[1]}`)
    .replace(/\b(bearer|sk-[a-z]*)[\s-]?[A-Za-z0-9._-]{12,}/gi, "[redacted token]")
    .replace(/\+?\d[\d\s-]{6,}\d/g, (m) => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(m)) return m; // ISO dates (2026-12-20) are not phone numbers
      const digits = m.replace(/\D/g, "");
      return digits.length >= 7 ? `•••${digits.slice(-4)}` : m;
    })
    .replace(/\b[A-Z]{1,2}\d{6,9}\b/g, (m) => `••••${m.slice(-4)}`); // passport-like ids
}

/** Masks an identifier for display: keeps the last 4 characters. */
export const mask = (v: string | null | undefined) => (v ? `••••${v.replace(/\s/g, "").slice(-4)}` : null);

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[…]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactText(value).slice(0, 2000);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEYS.test(k) ? (typeof v === "string" ? mask(v) : "[redacted]") : redact(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

export type RunInput = {
  key?: string | null;
  trigger: string;
  status: AutomationRunStatus;
  summary: string;
  reason?: string | null;
  ruleId?: string | null;
  jobId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  leadId?: string | null;
  details?: unknown;
  error?: string | null;
  startedAt?: number;
  dryRun?: boolean;
  costUsd?: number;
};

/** Records a run. With a key, a retry of the same work updates its row instead of adding another. Never throws. */
export async function recordRun(r: RunInput) {
  const data = {
    trigger: r.trigger, status: r.status, summary: r.summary.slice(0, 500), reason: r.reason ?? null, ruleId: r.ruleId ?? null, jobId: r.jobId ?? null,
    entityType: r.entityType ?? null, entityId: r.entityId ?? null, leadId: r.leadId ?? null,
    details: r.details === undefined ? undefined : (redact(r.details) as Prisma.InputJsonValue),
    error: r.error ? redactText(r.error).slice(0, 1000) : null,
    durationMs: r.startedAt ? Date.now() - r.startedAt : null,
    dryRun: r.dryRun ?? false,
    costUsd: new Prisma.Decimal((r.costUsd ?? 0).toFixed(6)),
  };
  try {
    const row = r.key
      ? await prisma.automationRun.upsert({ where: { idempotencyKey: r.key }, update: data, create: { idempotencyKey: r.key, ...data } })
      : await prisma.automationRun.create({ data });
    realtime.automationEvent("automation:run", { id: row.id, status: row.status });
    return row;
  } catch (err) {
    logger.error({ error: (err as Error).message, trigger: r.trigger }, "Could not record automation run");
    return null;
  }
}
