import type { Lead, Patient } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { getAdapter } from "../../../integrations/registry.js";
import { sendWhatsAppTemplate } from "../../../integrations/whatsapp.js";
import { isRealName } from "../../../utils/phone.js";
import { automationState } from "../../ai-settings.service.js";
import { getCredentials, isConnected } from "../../integration.service.js";
import { DeferJobError, PermanentJobError } from "../../job-queue.service.js";
import { onAutomationEvent } from "../events.js";
import { defineAutomationJob } from "../jobs.js";
import { scheduleAutomation } from "../queue.js";
import { ruleAllows } from "../rules.js";
import { recordRun } from "../run-log.js";
import { getAutomationSettings, type AutomationConfig } from "../settings.js";
import { CHANNEL_LABEL, publicAppUrl, sendStaffEmail } from "./retention.js";

/**
 * New-lead alert: every new lead is sent to the owner by email and WhatsApp as soon as it arrives. One job per
 * recipient, so a failed address is retried without sending the others twice. Alerts go to the business, not to
 * patients, so the patient send window, consent and dry run do not apply.
 */

type AlertLead = Lead & { patient: Patient; source: { name: string } | null; treatment: { name: string } | null };
type Via = "EMAIL" | "WHATSAPP";
type AlertPayload = { alertLeadId: string; via: Via; to: string };

const WINDOW_MS = 24 * 3_600_000;
const digits = (v?: string | null) => (v ?? "").replace(/\D/g, "");
/** One line without the characters Meta refuses in template values (line breaks, tabs, long runs of spaces). */
const oneLine = (v: string, max: number) => {
  const s = v.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

export function alertRecipients(cfg: AutomationConfig) {
  // Without addresses of their own, alerts go where the daily report already goes.
  const emails = cfg.leadAlert.emails.length ? cfg.leadAlert.emails : cfg.digest.extraEmails;
  return [
    ...[...new Set(emails)].map((to) => ({ via: "EMAIL" as const, to })),
    ...[...new Set(cfg.leadAlert.whatsappNumbers)].map((to) => ({ via: "WHATSAPP" as const, to })),
  ];
}

export function leadAlertText(lead: AlertLead, tz: string) {
  const p = lead.patient;
  const phone = p.phone ?? p.whatsappNumber;
  const name = isRealName(p.fullName) ? oneLine(p.fullName.replace(/[[\]]/g, ""), 80) : phone ?? "Name not given";
  const source = lead.source?.name || CHANNEL_LABEL[lead.channel] || lead.channel;
  const enquiry = lead.enquiry?.trim() || "No message";
  const url = publicAppUrl();
  const rows: [string, string | null | undefined][] = [
    ["Name", name], ["Phone", phone], ["Email", p.email], ["Country", p.country], ["Source", source], ["Treatment", lead.treatment?.name],
    ["Received", lead.createdAt.toLocaleString("en-IN", { timeZone: tz, dateStyle: "medium", timeStyle: "short" })], ["Lead no.", lead.code],
  ];
  const text = [
    "*New lead received*", "",
    ...rows.filter(([, v]) => v).map(([k, v]) => `*${k}:* ${v}`),
    "", "*Message:*", enquiry.slice(0, 1500),
    ...(phone && digits(phone) ? ["", `Chat on WhatsApp: https://wa.me/${digits(phone)}`] : []),
    ...(url ? [`Open in the CRM: ${url}/leads/${lead.id}`] : []),
  ].join("\n");
  return {
    // Must not start with "New lead": that subject is how website-form emails are recognised, and this alert
    // can land in the same inbox the CRM reads (see form-lead-email.ts).
    subject: `LWE CRM alert – ${name} (${source}) ${lead.code}`,
    text,
    params: [name, phone ?? "Not given", source, oneLine(enquiry, 300), lead.code],
  };
}

/** WhatsApp accepts free text only within 24 hours of the recipient's last message to the business number. */
async function windowOpen(to: string) {
  const last = await prisma.message.findFirst({
    where: { direction: "INBOUND", createdAt: { gt: new Date(Date.now() - WINDOW_MS) }, conversation: { channel: "WHATSAPP", externalThreadId: { in: [digits(to), `+${digits(to)}`] } } },
    select: { id: true },
  });
  return !!last;
}

async function deliver(via: Via, to: string, alert: ReturnType<typeof leadAlertText>, cfg: AutomationConfig) {
  if (via === "EMAIL") {
    if (!(await isConnected("GMAIL"))) throw new PermanentJobError("Gmail is not connected in Settings › Channels");
    return sendStaffEmail(to, alert.subject, alert.text);
  }
  if (!(await isConnected("WHATSAPP"))) throw new PermanentJobError("WhatsApp is not connected in Settings › Channels");
  const { creds } = await getCredentials("WHATSAPP");
  const { whatsappTemplate: name, whatsappTemplateLanguage: language } = cfg.leadAlert;
  if (name) return void (await sendWhatsAppTemplate(creds, to, { name, language, params: alert.params }));
  if (!(await windowOpen(to))) {
    throw new PermanentJobError("WhatsApp needs an approved template: this number has not messaged the business number in the last 24 hours");
  }
  await getAdapter("WHATSAPP")!.send!(creds, { threadId: digits(to), contactHandle: to }, alert.text);
}

/** Sends a sample alert to every recipient now and reports each result ("Send test" in Automations › Settings). */
export async function sendTestLeadAlert() {
  const cfg = await getAutomationSettings();
  const alert = {
    subject: "LWE CRM alert – test",
    text: "*Test alert*\n\nNew lead alerts from the CRM will arrive here.",
    params: ["Test patient", "Not given", "Test", "This is a test alert from the CRM", "TEST"],
  };
  const results: { via: Via; to: string; ok: boolean; error?: string }[] = [];
  for (const r of alertRecipients(cfg)) {
    try {
      await deliver(r.via, r.to, alert, cfg);
      results.push({ ...r, ok: true });
    } catch (e) {
      results.push({ ...r, ok: false, error: (e as Error).message.slice(0, 300) });
    }
  }
  return results;
}

export function registerLeadAlertWorkflow() {
  onAutomationEvent("LEAD_CREATED", "lead_alert", async (e) => {
    if (!e.leadId) return;
    const cfg = await getAutomationSettings();
    if (!cfg.enabled || !cfg.leadAlert.enabled || !(await ruleAllows("lead_alert")).allowed) return;
    const lead = await prisma.lead.findUnique({ where: { id: e.leadId }, select: { isDemo: true, patient: { select: { phone: true, whatsappNumber: true, email: true } } } });
    if (!lead || lead.isDemo) return;
    const recipients = alertRecipients(cfg);
    // The owner writing to the business themselves is not a lead worth alerting them about.
    const own = [digits(lead.patient.phone), digits(lead.patient.whatsappNumber), lead.patient.email?.toLowerCase()].filter(Boolean);
    if (recipients.some((r) => own.includes(r.via === "EMAIL" ? r.to : digits(r.to)))) return;
    for (const r of recipients) {
      // Filed under System with its own payload key, so closing or answering the lead does not cancel the alert.
      await scheduleAutomation("lead_alert", { alertLeadId: e.leadId, ...r }, { key: `auto:lead_alert:${e.leadId}:${r.via}:${r.to}`, entityType: "System", entityId: `lead_alert:${e.leadId}`, maxAttempts: 5 });
    }
  });

  defineAutomationJob<AlertPayload>("lead_alert", false, async (p, job) => {
    if ((await automationState()).paused) throw new DeferJobError(new Date(Date.now() + 10 * 60_000), "Automations are paused");
    const cfg = await getAutomationSettings();
    const lead = await prisma.lead.findUnique({ where: { id: p.alertLeadId }, include: { patient: true, source: { select: { name: true } }, treatment: { select: { name: true } } } });
    if (!lead || lead.deletedAt) return { skipped: "lead deleted" };
    const base = { key: job.idempotencyKey, trigger: "LEAD_CREATED", jobId: job.id, entityType: "Lead", entityId: lead.id, leadId: lead.id };
    const label = `New-lead alert by ${p.via === "EMAIL" ? "email" : "WhatsApp"}`;
    try {
      await deliver(p.via, p.to, leadAlertText(lead, cfg.officeHours.timezone), cfg);
    } catch (e) {
      await recordRun({ ...base, status: "FAILED", reason: "SEND_FAILED", summary: `${label} not sent: ${(e as Error).message}`, error: (e as Error).message });
      throw e;
    }
    await recordRun({ ...base, status: "SUCCESS", summary: `${label} sent` });
    return { sent: true };
  });
}
