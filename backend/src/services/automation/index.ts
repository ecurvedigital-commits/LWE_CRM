import { logger } from "../../config/logger.js";
import { registerContactNameJob, scanNamelessContacts } from "../contact-name.service.js";
import { registerWhatsAppMediaJob, scanWhatsAppMedia } from "../whatsapp-media.service.js";
import { registerCoreJobs } from "./jobs.js";
import { registerAccountsWorkflows, scanPartnerAlerts, scanPaymentReminders } from "./workflows/accounts.js";
import { registerAiWorkflows } from "./workflows/ai.js";
import { registerCareWorkflows, scanPreVisit } from "./workflows/care.js";
import { registerDocumentWorkflows } from "./workflows/documents.js";
import { registerLeadAlertWorkflow } from "./workflows/lead-alert.js";
import { registerMonthlyReportWorkflow, scanMonthlyReport } from "./workflows/monthly-report.js";
import { registerRetentionWorkflows, scanDigest, scanFeedback, scanWishes } from "./workflows/retention.js";
import { registerSalesWorkflows, scanPlanExpiry, scanUntouchedLeads } from "./workflows/sales.js";

/**
 * Built-in automation system. registerAutomations() wires event handlers, job types and approval kinds
 * (idempotent: it is called by createApp so tests get the same wiring as the server). startAutomationScanners()
 * runs the periodic scans that plan time-based jobs; every scan is idempotent and holds an advisory lock.
 */

let registered = false;
const scanners: { name: string; everyMs: number; run: () => Promise<unknown> }[] = [];
export const scannerLastRun: Record<string, string> = {};

export function registerScanner(name: string, everyMs: number, run: () => Promise<unknown>) {
  if (!scanners.some((s) => s.name === name)) scanners.push({ name, everyMs, run });
}

export function registerAutomations() {
  if (registered) return;
  registered = true;
  registerCoreJobs();
  registerLeadAlertWorkflow();
  registerSalesWorkflows();
  registerAiWorkflows();
  registerCareWorkflows();
  registerAccountsWorkflows();
  registerRetentionWorkflows();
  registerMonthlyReportWorkflow();
  registerDocumentWorkflows();
  registerWhatsAppMediaJob();
  registerContactNameJob();
  registerScanner("whatsapp_media", 5 * 60_000, () => scanWhatsAppMedia());
  registerScanner("contact_names", 60 * 60_000, () => scanNamelessContacts());
  registerScanner("plan_expiry", 15 * 60_000, scanPlanExpiry);
  registerScanner("untouched", 15 * 60_000, () => scanUntouchedLeads());
  registerScanner("pre_visit", 15 * 60_000, () => scanPreVisit());
  registerScanner("payment_reminders", 30 * 60_000, () => scanPaymentReminders());
  registerScanner("partner_alerts", 60 * 60_000, () => scanPartnerAlerts());
  registerScanner("feedback", 60 * 60_000, () => scanFeedback());
  registerScanner("wishes", 60 * 60_000, () => scanWishes());
  registerScanner("digest", 10 * 60_000, () => scanDigest());
  registerScanner("monthly_report", 10 * 60_000, () => scanMonthlyReport());
}

/** One timer ticks every minute and runs each scanner when it is due (first run 30 s after boot). */
export function startAutomationScanners(tickMs = 60_000) {
  registerAutomations();
  const nextAt = new Map(scanners.map((s) => [s.name, Date.now() + 30_000]));
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const s of scanners) {
        if ((nextAt.get(s.name) ?? 0) > Date.now()) continue;
        nextAt.set(s.name, Date.now() + s.everyMs);
        try {
          await s.run();
          scannerLastRun[s.name] = new Date().toISOString();
        } catch (err) {
          logger.error({ error: (err as Error).message, scanner: s.name }, "Automation scanner failed");
        }
      }
    } finally {
      busy = false;
    }
  };
  return setInterval(tick, tickMs);
}

export { emitAutomationEvent, flushAutomationEvents } from "./events.js";
