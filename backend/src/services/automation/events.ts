import type { AutomationTrigger } from "@prisma/client";
import { logger } from "../../config/logger.js";
import { prisma } from "../../config/prisma.js";
import { getAutomationSettings } from "./settings.js";
import { isOfficeOpen } from "./conditions.js";
import { recordRun } from "./run-log.js";
import { runCustomRules } from "./rules.js";

/**
 * Domain events. Emitting never blocks or fails the caller: handlers run after the current request's work
 * (setImmediate), errors are logged to the automation run log, and the caller's transaction is never touched.
 * Handlers normally only enqueue jobs, so the real work is idempotent and retried by the job worker.
 */

export type AutomationEvent = {
  leadId?: string | null;
  patientId?: string | null;
  entityType: string;
  entityId: string;
  /** Stable id of this occurrence (message id, "status:<to>:<timestamp>"…): makes rule jobs idempotent. */
  eventId: string;
  data?: Record<string, unknown>;
};

type Handler = (e: AutomationEvent) => Promise<unknown>;
const handlers = new Map<AutomationTrigger, { name: string; fn: Handler }[]>();
const pending = new Set<Promise<unknown>>();

export function onAutomationEvent(trigger: AutomationTrigger, name: string, fn: Handler) {
  const list = handlers.get(trigger) ?? [];
  if (!list.some((h) => h.name === name)) list.push({ name, fn });
  handlers.set(trigger, list);
}

async function dispatch(trigger: AutomationTrigger, e: AutomationEvent) {
  for (const h of handlers.get(trigger) ?? []) {
    try {
      await h.fn(e);
    } catch (err) {
      logger.error({ error: (err as Error).message, trigger, handler: h.name }, "Automation handler failed");
      await recordRun({ trigger, status: "FAILED", summary: `${h.name} failed`, reason: "HANDLER_ERROR", entityType: e.entityType, entityId: e.entityId, leadId: e.leadId, error: (err as Error).message });
    }
  }
  try {
    if (e.leadId) await runCustomRules(trigger, { leadId: e.leadId, patientId: e.patientId, eventKey: `${trigger}:${e.eventId}`, facts: await leadFacts(e.leadId, e.data) });
  } catch (err) {
    logger.error({ error: (err as Error).message, trigger }, "Custom automation rules failed");
  }
}

/** Fire-and-forget. Safe to call anywhere, including right after a transaction commits. */
export function emitAutomationEvent(trigger: AutomationTrigger, e: AutomationEvent) {
  const p = new Promise<void>((resolve) => setImmediate(() => dispatch(trigger, e).catch(() => undefined).finally(resolve)));
  pending.add(p);
  void p.finally(() => pending.delete(p));
}

/** Waits for every emitted event to finish (tests, graceful shutdown). */
export async function flushAutomationEvents() {
  while (pending.size) await Promise.allSettled([...pending]);
}

/** Facts rule conditions can test, for one lead. */
export async function leadFacts(leadId: string, extra: Record<string, unknown> = {}) {
  const lead = await prisma.lead.findUnique({
    where: { id: leadId },
    select: {
      channel: true, status: true, sourceId: true, treatmentId: true, hospitalId: true, estimatedValueInr: true, priority: true, createdById: true, leadTier: true,
      treatment: { select: { category: true } }, patient: { select: { country: true, messagingConsent: true, phone: true, whatsappNumber: true, email: true } },
      arrival: { select: { status: true } },
    },
  }).catch(() => null);
  if (!lead) return extra;
  const cfg = await getAutomationSettings();
  return {
    channel: lead.channel, status: lead.status, sourceId: lead.sourceId, treatmentId: lead.treatmentId, hospitalId: lead.hospitalId,
    treatmentCategory: lead.treatment?.category ?? null, patientCountry: lead.patient.country, consent: lead.patient.messagingConsent,
    estimatedValueInr: lead.estimatedValueInr ? Number(lead.estimatedValueInr) : null, priority: lead.priority, leadTier: lead.leadTier,
    hasPhone: !!(lead.patient.phone || lead.patient.whatsappNumber), hasEmail: !!lead.patient.email,
    insideOfficeHours: isOfficeOpen(new Date(), cfg.officeHours), arrivalStatus: lead.arrival?.status ?? null, createdByStaff: !!lead.createdById,
    ...extra,
  };
}
