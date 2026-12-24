import fs from "node:fs";
import { Prisma, type Payment, type PaymentDue } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import type { AuthUser } from "../../../models/types.js";
import { ApiError } from "../../../utils/errors.js";
import { nextCode } from "../../../utils/sequence.js";
import { logActivity } from "../../lead.service.js";
import { notifyPermissionHolders } from "../../notification.service.js";
import { documentPath, formatMoney, renderInvoicePdf, renderReceiptPdf, storeGeneratedPdf, type Party } from "../../pdf.service.js";
import { createApproval, registerApprovalKind } from "../approvals.js";
import { daysUntilDate } from "../conditions.js";
import { emitAutomationEvent, onAutomationEvent } from "../events.js";
import { defineAutomationJob } from "../jobs.js";
import { scheduleAutomation, withAdvisoryLock } from "../queue.js";
import { ruleAllows } from "../rules.js";
import { recordRun } from "../run-log.js";
import { sendAutomated } from "../send.js";
import { getAutomationSettings, type AutomationConfig } from "../settings.js";

/**
 * Accounts: what a patient owes (PaymentDue), what was received or refunded (Payment), invoices, and the partner
 * ledger (hospital commissions receivable, vendor payables). Automations on top:
 *  - reminders N days before a due date, with total / paid / balance;
 *  - a numbered PDF receipt for every received payment, sent to the patient;
 *  - an invoice once the patient's company dues are fully paid (off / approval / automatic);
 *  - a notice when a refund is processed;
 *  - alerts to accounts before vendor payables are due and when hospital commissions are overdue.
 * Amounts are tax-inclusive: an invoice shows the tax contained in what the patient paid. Tax values come only from
 * Automations › Settings › Accounts, never from code.
 */

const ACTIVE_DUE: PaymentDue["status"][] = ["OPEN", "PARTIALLY_PAID", "PAID"];
const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (d: Prisma.Decimal | number | null | undefined) => (d === null || d === undefined ? 0 : Number(d));
const fmtDate = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "long", year: "numeric" }).format(d);
const company = (cfg: AutomationConfig): Party => ({ legalName: cfg.accounts.companyLegalName, address: cfg.accounts.companyAddress, taxRegistrationNo: cfg.accounts.taxRegistrationNo });

type Db = Prisma.TransactionClient | typeof prisma;

/** Net amount paid towards a due: processed receipts minus processed refunds. */
export function netPaid(payments: Pick<Payment, "direction" | "status" | "amount">[]) {
  return round2(payments.reduce((s, p) => (p.status !== "PROCESSED" ? s : p.direction === "RECEIVED" ? s + num(p.amount) : s - num(p.amount)), 0));
}

/** Status a due should have for what was paid. Cancelled and waived dues keep their status. */
export function dueStatusFor(due: Pick<PaymentDue, "status" | "amount">, paid: number): PaymentDue["status"] {
  if (due.status === "CANCELLED" || due.status === "WAIVED") return due.status;
  if (paid >= num(due.amount) - 0.005) return "PAID";
  return paid > 0 ? "PARTIALLY_PAID" : "OPEN";
}

async function recomputeDue(dueId: string, db: Db = prisma) {
  const due = await db.paymentDue.findUnique({ where: { id: dueId }, include: { payments: { select: { direction: true, status: true, amount: true } } } });
  if (!due) return null;
  const paid = netPaid(due.payments);
  const status = dueStatusFor(due, paid);
  if (status !== due.status) await db.paymentDue.update({ where: { id: due.id }, data: { status } });
  return { ...due, status, paid, balance: round2(Math.max(0, num(due.amount) - paid)) };
}

/** Totals per currency for a lead's active dues. */
export async function leadBalances(leadId: string) {
  const dues = await prisma.paymentDue.findMany({ where: { leadId, status: { in: ACTIVE_DUE } }, include: { payments: { select: { direction: true, status: true, amount: true } } } });
  const by = new Map<string, { currency: string; total: number; paid: number; balance: number }>();
  for (const d of dues) {
    const t = by.get(d.currency) ?? { currency: d.currency, total: 0, paid: 0, balance: 0 };
    const paid = netPaid(d.payments);
    t.total = round2(t.total + num(d.amount));
    t.paid = round2(t.paid + paid);
    t.balance = round2(t.balance + Math.max(0, num(d.amount) - paid));
    by.set(d.currency, t);
  }
  return [...by.values()];
}

// ───────────────────────── Dues ─────────────────────────

export async function listDues(leadId: string) {
  const dues = await prisma.paymentDue.findMany({ where: { leadId }, orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }], include: { payments: { select: { direction: true, status: true, amount: true } } } });
  return {
    dues: dues.map(({ payments, ...d }) => { const paid = netPaid(payments); return { ...d, paid, balance: round2(Math.max(0, num(d.amount) - paid)) }; }),
    balances: await leadBalances(leadId),
  };
}

export async function createDue(user: AuthUser, leadId: string, input: { label: string; payee: "COMPANY" | "HOSPITAL"; currency: string; amount: number; dueDate: Date }) {
  const due = await prisma.paymentDue.create({ data: { ...input, leadId, createdById: user.id } });
  await logActivity(prisma, leadId, user.id, "NOTE", `Payment due added: ${input.label} – ${formatMoney(input.currency, input.amount)} by ${fmtDate(input.dueDate)}`);
  return due;
}

export async function updateDue(user: AuthUser, due: PaymentDue, patch: { label?: string; amount?: number; dueDate?: Date; status?: "OPEN" | "CANCELLED" | "WAIVED" }) {
  // Reopening a cancelled/waived due: its status is worked out again from the payments.
  const data: Prisma.PaymentDueUpdateInput = { ...patch, ...(patch.status === "OPEN" ? { status: "OPEN" } : {}) };
  await prisma.paymentDue.update({ where: { id: due.id }, data });
  const fresh = await recomputeDue(due.id);
  await logActivity(prisma, due.leadId, user.id, "NOTE", `Payment due updated: ${fresh?.label}${patch.status ? ` (${patch.status.toLowerCase()})` : ""}`);
  return fresh;
}

// ───────────────────────── Payments ─────────────────────────

export type PaymentInput = {
  dueId?: string | null; direction: "RECEIVED" | "REFUND"; currency: string; amount: number;
  method: Payment["method"]; reference?: string | null; receivedAt?: Date; notes?: string | null; status?: "PENDING" | "PROCESSED";
};

export async function listPayments(leadId: string) {
  return prisma.payment.findMany({ where: { leadId }, orderBy: { receivedAt: "desc" }, include: { due: { select: { id: true, label: true } } } });
}

export async function recordPayment(user: AuthUser, leadId: string, input: PaymentInput) {
  if (input.dueId) {
    const due = await prisma.paymentDue.findFirst({ where: { id: input.dueId, leadId } });
    if (!due) throw ApiError.badRequest("That payment due does not belong to this lead");
    if (due.currency !== input.currency) throw ApiError.badRequest(`This due is in ${due.currency}; record the payment in the same currency`);
  }
  // Received money is processed when recorded; a refund starts pending unless staff say it was already paid out.
  const status = input.direction === "RECEIVED" ? "PROCESSED" : input.status ?? "PENDING";
  const payment = await prisma.$transaction(async (tx) => {
    const p = await tx.payment.create({
      data: {
        leadId, dueId: input.dueId ?? null, direction: input.direction, status, currency: input.currency, amount: input.amount, method: input.method,
        reference: input.reference ?? null, receivedAt: input.receivedAt ?? new Date(), notes: input.notes ?? null, recordedById: user.id,
        receiptNo: input.direction === "RECEIVED" ? await nextCode(tx, "receipt") : null,
      },
    });
    if (p.dueId) await recomputeDue(p.dueId, tx);
    await logActivity(tx, leadId, user.id, "NOTE", `${input.direction === "RECEIVED" ? "Payment received" : "Refund recorded"}: ${formatMoney(input.currency, input.amount)} by ${input.method.replace(/_/g, " ").toLowerCase()}${p.receiptNo ? ` (receipt ${p.receiptNo})` : ""}`);
    return p;
  });
  if (payment.direction === "RECEIVED") {
    await ensureReceipt(payment.id, user.id).catch(() => undefined); // the receipt can always be generated again on download
    emitAutomationEvent("PAYMENT_RECEIVED", { leadId, entityType: "Payment", entityId: payment.id, eventId: `payment:${payment.id}` });
  } else if (payment.status === "PROCESSED") {
    emitAutomationEvent("REFUND_PROCESSED", { leadId, entityType: "Payment", entityId: payment.id, eventId: `refund:${payment.id}` });
  }
  return prisma.payment.findUniqueOrThrow({ where: { id: payment.id }, include: { due: { select: { id: true, label: true } } } });
}

export async function updatePayment(user: AuthUser, payment: Payment, patch: { status?: "PENDING" | "PROCESSED" | "FAILED"; reference?: string | null; method?: Payment["method"]; notes?: string | null }) {
  if (patch.status && payment.direction === "RECEIVED" && patch.status === "PENDING") throw ApiError.badRequest("A received payment is either processed or failed (bounced)");
  if (payment.status === "PROCESSED" && payment.direction === "REFUND" && patch.status && patch.status !== "PROCESSED") throw ApiError.conflict("This refund was already processed");
  const updated = await prisma.payment.update({ where: { id: payment.id }, data: patch });
  if (payment.dueId) await recomputeDue(payment.dueId);
  if (patch.status && patch.status !== payment.status) {
    await logActivity(prisma, payment.leadId, user.id, "NOTE", `${payment.direction === "REFUND" ? "Refund" : "Payment"} ${formatMoney(payment.currency, num(payment.amount))} marked ${patch.status.toLowerCase()}`);
    if (payment.direction === "REFUND" && patch.status === "PROCESSED") {
      emitAutomationEvent("REFUND_PROCESSED", { leadId: payment.leadId, entityType: "Payment", entityId: payment.id, eventId: `refund:${payment.id}` });
    }
  }
  return updated;
}

/** The payment's receipt PDF, generated (and filed in the patient's documents) the first time. */
export async function ensureReceipt(paymentId: string, userId: string | null) {
  const p = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId }, include: { due: true, lead: { select: { id: true, code: true, patientId: true, patient: { select: { fullName: true, code: true } } } } } });
  if (p.direction !== "RECEIVED" || !p.receiptNo) throw ApiError.badRequest("Receipts are only issued for received payments");
  if (p.receiptDocumentId) {
    const doc = await prisma.patientDocument.findUnique({ where: { id: p.receiptDocumentId } });
    if (doc && fs.existsSync(documentPath(doc.storageKey))) return doc;
  }
  const cfg = await getAutomationSettings();
  const totals = p.due ? await recomputeDue(p.due.id) : null;
  const buf = await renderReceiptPdf({
    receiptNo: p.receiptNo, date: p.receivedAt, company: company(cfg), patient: { name: p.lead.patient.fullName, code: p.lead.patient.code }, leadCode: p.lead.code,
    currency: p.currency, amount: num(p.amount), method: p.method, reference: p.reference, dueLabel: p.due?.label ?? null,
    totalDue: totals ? num(totals.amount) : null, paidToDate: totals?.paid ?? null, balance: totals?.balance ?? null,
  });
  const doc = await storeGeneratedPdf(buf, { patientId: p.lead.patientId, leadId: p.lead.id, type: "RECEIPT", fileName: `Receipt ${p.receiptNo}.pdf`, userId });
  await prisma.payment.update({ where: { id: p.id }, data: { receiptDocumentId: doc.id } });
  return doc;
}

// ───────────────────────── Invoices ─────────────────────────

type InvoiceLine = { dueId: string; label: string; amount: number };

/** Company dues of the lead that are fully paid and not on an invoice yet, by currency. */
async function uninvoicedPaidDues(leadId: string) {
  const [dues, invoices] = await Promise.all([
    prisma.paymentDue.findMany({ where: { leadId, payee: "COMPANY", status: { in: ACTIVE_DUE } }, orderBy: { dueDate: "asc" } }),
    prisma.invoice.findMany({ where: { leadId, status: { not: "CANCELLED" } }, select: { lines: true } }),
  ]);
  const invoiced = new Set(invoices.flatMap((i) => (i.lines as InvoiceLine[]).map((l) => l.dueId)));
  return { all: dues, ready: dues.filter((d) => d.status === "PAID" && !invoiced.has(d.id)) };
}

export function invoiceAmounts(total: number, taxRatePercent: number) {
  const subtotal = round2(total / (1 + taxRatePercent / 100));
  return { subtotal, taxAmount: round2(total - subtotal), total: round2(total) };
}

export async function createInvoiceDraft(leadId: string, userId: string | null, opts: { dueIds?: string[]; status?: "DRAFT" | "PENDING_APPROVAL" } = {}) {
  const cfg = await getAutomationSettings();
  const { ready } = await uninvoicedPaidDues(leadId);
  const picked = opts.dueIds ? ready.filter((d) => opts.dueIds!.includes(d.id)) : ready;
  if (!picked.length) throw ApiError.badRequest("There are no fully paid company dues to invoice");
  const currencies = [...new Set(picked.map((d) => d.currency))];
  if (currencies.length > 1) throw ApiError.badRequest("Dues in different currencies need separate invoices: choose dues in one currency");
  const lines: InvoiceLine[] = picked.map((d) => ({ dueId: d.id, label: d.label, amount: num(d.amount) }));
  const amounts = invoiceAmounts(lines.reduce((s, l) => s + l.amount, 0), cfg.accounts.taxRatePercent);
  // The real number is given on issue, so drafts and rejected invoices never leave gaps in the sequence.
  return prisma.invoice.create({
    data: {
      leadId, invoiceNo: `DRAFT-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, currency: currencies[0], lines: lines as unknown as Prisma.InputJsonValue,
      ...amounts, taxLabel: cfg.accounts.taxLabel || null, taxRatePercent: cfg.accounts.taxRatePercent, status: opts.status ?? "DRAFT", createdById: userId,
    },
  });
}

export async function issueInvoice(invoiceId: string, userId: string | null) {
  const cfg = await getAutomationSettings();
  const claimed = await prisma.$transaction(async (tx) => {
    const inv = await tx.invoice.findUnique({ where: { id: invoiceId } });
    if (!inv) throw ApiError.notFound("Invoice");
    if (inv.status === "ISSUED") throw ApiError.conflict("This invoice is already issued");
    if (inv.status === "CANCELLED") throw ApiError.conflict("This invoice is cancelled");
    const invoiceNo = await nextCode(tx, "invoice");
    const { count } = await tx.invoice.updateMany({ where: { id: inv.id, status: inv.status }, data: { status: "ISSUED", invoiceNo, issuedAt: new Date() } });
    if (!count) throw ApiError.conflict("Someone else already changed this invoice");
    return tx.invoice.findUniqueOrThrow({ where: { id: inv.id }, include: { lead: { select: { id: true, code: true, patientId: true, patient: { select: { fullName: true, code: true, city: true, country: true } } } } } });
  });
  const buf = await renderInvoicePdf({
    invoiceNo: claimed.invoiceNo, date: claimed.issuedAt!, company: company(cfg),
    patient: { name: claimed.lead.patient.fullName, code: claimed.lead.patient.code, address: [claimed.lead.patient.city, claimed.lead.patient.country].filter(Boolean).join(", ") || null },
    leadCode: claimed.lead.code, currency: claimed.currency, lines: (claimed.lines as InvoiceLine[]).map((l) => ({ label: l.label, amount: l.amount })),
    subtotal: num(claimed.subtotal), taxLabel: claimed.taxLabel, taxRatePercent: num(claimed.taxRatePercent), taxAmount: num(claimed.taxAmount), total: num(claimed.total),
  });
  const doc = await storeGeneratedPdf(buf, { patientId: claimed.lead.patientId, leadId: claimed.lead.id, type: "INVOICE", fileName: `Invoice ${claimed.invoiceNo}.pdf`, userId });
  const done = await prisma.invoice.update({ where: { id: claimed.id }, data: { documentId: doc.id } });
  await logActivity(prisma, claimed.lead.id, userId, "NOTE", `Invoice ${claimed.invoiceNo} issued – ${formatMoney(claimed.currency, num(claimed.total))}`);
  await scheduleAutomation("invoice_send", { leadId: claimed.lead.id, patientId: claimed.lead.patientId, invoiceId: claimed.id }, { key: `auto:invoice:sent:${claimed.id}`, entityType: "Invoice", entityId: claimed.id });
  return done;
}

export async function invoicePdf(invoiceId: string) {
  const inv = await prisma.invoice.findUnique({ where: { id: invoiceId } });
  if (!inv) throw ApiError.notFound("Invoice");
  if (inv.status !== "ISSUED" || !inv.documentId) throw ApiError.badRequest("Only issued invoices have a PDF");
  const doc = await prisma.patientDocument.findUnique({ where: { id: inv.documentId } });
  if (!doc || !fs.existsSync(documentPath(doc.storageKey))) throw ApiError.notFound("Invoice file");
  return doc;
}

/** After a payment: when every company due is settled, invoice the paid ones (per Settings › Accounts › invoice mode). */
export async function maybeInvoice(leadId: string, runKey: string, jobId?: string) {
  const cfg = await getAutomationSettings();
  const base = { key: runKey, trigger: "PAYMENT_RECEIVED", jobId, entityType: "Lead", entityId: leadId, leadId };
  if (cfg.accounts.invoiceMode === "OFF") return recordRun({ ...base, status: "SKIPPED", reason: "INVOICE_OFF", summary: "Invoice: invoicing is off in settings" });
  if (!(await ruleAllows("invoice")).allowed) return recordRun({ ...base, status: "SKIPPED", reason: "RULE_OFF", summary: "Invoice: rule is off" });
  const { all, ready } = await uninvoicedPaidDues(leadId);
  if (!all.length || all.some((d) => d.status !== "PAID")) return recordRun({ ...base, status: "SKIPPED", reason: "NOT_FULLY_PAID", summary: "Invoice: company dues are not fully paid yet" });
  if (!ready.length) return recordRun({ ...base, status: "SKIPPED", reason: "ALREADY_DONE", summary: "Invoice: already invoiced" });
  const currency = ready[0].currency;
  const dueIds = ready.filter((d) => d.currency === currency).map((d) => d.id);
  if (cfg.accounts.invoiceMode === "AUTO") {
    const draft = await createInvoiceDraft(leadId, null, { dueIds });
    const inv = await issueInvoice(draft.id, null);
    return recordRun({ ...base, status: "SUCCESS", summary: `Invoice ${inv.invoiceNo} issued automatically`, details: { invoiceId: inv.id } });
  }
  const draft = await createInvoiceDraft(leadId, null, { dueIds, status: "PENDING_APPROVAL" });
  const lead = await prisma.lead.findUniqueOrThrow({ where: { id: leadId }, select: { code: true, patient: { select: { fullName: true } } } });
  const approval = await createApproval({
    kind: "INVOICE_ISSUE", entityType: "Invoice", entityId: draft.id, leadId,
    title: `Issue invoice for ${lead.patient.fullName} (${lead.code}) – ${formatMoney(draft.currency, num(draft.total))}`,
    payload: { invoiceId: draft.id, currency: draft.currency, total: num(draft.total), taxLabel: draft.taxLabel, taxRatePercent: num(draft.taxRatePercent), lines: draft.lines },
  });
  return recordRun({ ...base, status: "PENDING_APPROVAL", summary: "Invoice waiting for approval", details: { invoiceId: draft.id, approvalId: approval.id } });
}

// ───────────────────────── Partner ledger ─────────────────────────

export async function listPartnerEntries(q: { status?: string; kind?: string; hospitalId?: string }) {
  return prisma.partnerLedgerEntry.findMany({
    where: { ...(q.status ? { status: q.status as never } : {}), ...(q.kind ? { kind: q.kind as never } : {}), ...(q.hospitalId ? { hospitalId: q.hospitalId } : {}) },
    orderBy: [{ status: "asc" }, { dueDate: "asc" }], take: 500,
    include: { hospital: { select: { id: true, name: true } }, lead: { select: { id: true, code: true, patient: { select: { fullName: true } } } } },
  });
}

// ───────────────────────── Jobs & scanners ─────────────────────────

type PayJob = { leadId: string; patientId: string; paymentId: string };

async function receiptAttachment(paymentId: string) {
  const doc = await ensureReceipt(paymentId, null);
  return [{ path: documentPath(doc.storageKey), name: doc.fileName, mimeType: "application/pdf", size: doc.sizeBytes }];
}

export async function scanPaymentReminders(now = new Date()) {
  return withAdvisoryLock("payment_reminders", async () => {
    const cfg = await getAutomationSettings();
    const days = cfg.accounts.reminderDaysBefore;
    if (!days.length) return { queued: 0 };
    const horizon = new Date(now.getTime() + (Math.max(...days) + 1) * 86_400_000);
    const dues = await prisma.paymentDue.findMany({
      where: { status: { in: ["OPEN", "PARTIALLY_PAID"] }, dueDate: { gte: new Date(now.getTime() - 86_400_000), lte: horizon }, lead: { deletedAt: null } },
      select: { id: true, leadId: true, dueDate: true, lead: { select: { patientId: true } } },
    });
    let queued = 0;
    const tz = cfg.officeHours.timezone;
    for (const d of dues) {
      const left = daysUntilDate(d.dueDate, now, tz);
      if (!days.includes(left)) continue;
      const r = await scheduleAutomation("payment_reminder", { leadId: d.leadId, patientId: d.lead.patientId, dueId: d.id, daysBefore: left, dueDate: d.dueDate.toISOString() }, {
        key: `auto:pay:remind:${d.id}:${d.dueDate.toISOString().slice(0, 10)}:d${left}`, entityType: "PaymentDue", entityId: d.id,
      });
      if (r.created) queued++;
    }
    return { queued };
  });
}

export async function scanPartnerAlerts(now = new Date()) {
  return withAdvisoryLock("partner_alerts", async () => {
    const cfg = await getAutomationSettings();
    const tz = cfg.officeHours.timezone;
    const entries = await prisma.partnerLedgerEntry.findMany({ where: { status: "OPEN", dueDate: { lte: new Date(now.getTime() + (cfg.accounts.partnerAlertDaysBefore + 1) * 86_400_000) } } });
    let queued = 0;
    for (const e of entries) {
      const left = daysUntilDate(e.dueDate, now, tz);
      const kind = e.kind === "VENDOR_PAYABLE" && left >= 0 && left <= cfg.accounts.partnerAlertDaysBefore ? "due" : e.kind === "HOSPITAL_COMMISSION_RECEIVABLE" && left < 0 ? "overdue" : null;
      if (!kind) continue;
      const r = await scheduleAutomation("partner_alert", { entryId: e.id, kind }, { key: `auto:partner:${kind}:${e.id}:${e.dueDate.toISOString().slice(0, 10)}`, entityType: "PartnerLedgerEntry", entityId: e.id });
      if (r.created) queued++;
    }
    return { queued };
  });
}

export function registerAccountsWorkflows() {
  onAutomationEvent("PAYMENT_RECEIVED", "payment_receipt", async (e) => {
    const cfg = await getAutomationSettings();
    const p = await prisma.payment.findUnique({ where: { id: e.entityId }, select: { id: true, leadId: true, lead: { select: { patientId: true } } } });
    if (!p) return;
    const payload = { leadId: p.leadId, patientId: p.lead.patientId, paymentId: p.id };
    if (cfg.accounts.autoReceipt) await scheduleAutomation("payment_receipt", payload, { key: `auto:pay:receipt:${p.id}`, entityType: "Payment", entityId: p.id });
    await scheduleAutomation("invoice_check", payload, { key: `auto:invoice:check:${p.id}`, entityType: "Payment", entityId: p.id });
  });

  onAutomationEvent("REFUND_PROCESSED", "refund_notice", async (e) => {
    const cfg = await getAutomationSettings();
    if (!cfg.accounts.autoRefundNotification) return;
    const p = await prisma.payment.findUnique({ where: { id: e.entityId }, select: { id: true, leadId: true, lead: { select: { patientId: true } } } });
    if (p) await scheduleAutomation("refund_notice", { leadId: p.leadId, patientId: p.lead.patientId, paymentId: p.id }, { key: `auto:refund:${p.id}`, entityType: "Payment", entityId: p.id });
  });

  defineAutomationJob<PayJob>("payment_receipt", false, async (p, job) => {
    const pay = await prisma.payment.findUnique({ where: { id: p.paymentId } });
    const base = { key: job.idempotencyKey, trigger: "PAYMENT_RECEIVED", jobId: job.id, entityType: "Payment", entityId: p.paymentId, leadId: p.leadId };
    if (!pay || pay.status !== "PROCESSED") return recordRun({ ...base, status: "SKIPPED", reason: "PAYMENT_NOT_PROCESSED", summary: "Payment receipt: payment is no longer processed" });
    const balance = pay.dueId ? (await recomputeDue(pay.dueId))?.balance ?? 0 : (await leadBalances(p.leadId)).find((b) => b.currency === pay.currency)?.balance ?? 0;
    return sendAutomated({
      leadId: p.leadId, key: "payment_receipt", ruleKey: "payment_receipt", runKey: job.idempotencyKey, jobId: job.id, trigger: "PAYMENT_RECEIVED", entityType: "Payment", entityId: pay.id,
      vars: { currency: pay.currency, amount: num(pay.amount).toLocaleString("en-IN"), receiptNo: pay.receiptNo, balance: balance.toLocaleString("en-IN") },
      attachments: await receiptAttachment(pay.id),
    });
  });

  defineAutomationJob<PayJob>("invoice_check", true, (p, job) => maybeInvoice(p.leadId, job.idempotencyKey, job.id));

  defineAutomationJob<{ leadId: string; invoiceId: string }>("invoice_send", false, async (p, job) => {
    const inv = await prisma.invoice.findUnique({ where: { id: p.invoiceId } });
    if (!inv || inv.status !== "ISSUED" || !inv.documentId) {
      return recordRun({ key: job.idempotencyKey, trigger: "PAYMENT_RECEIVED", jobId: job.id, entityType: "Invoice", entityId: p.invoiceId, leadId: p.leadId, status: "SKIPPED", reason: "INVOICE_NOT_ISSUED", summary: "Invoice: not issued" });
    }
    const doc = await prisma.patientDocument.findUniqueOrThrow({ where: { id: inv.documentId } });
    return sendAutomated({
      leadId: p.leadId, key: "invoice_issued", ruleKey: "invoice", runKey: job.idempotencyKey, jobId: job.id, trigger: "PAYMENT_RECEIVED", entityType: "Invoice", entityId: inv.id,
      vars: { invoiceNo: inv.invoiceNo, currency: inv.currency, amount: num(inv.total).toLocaleString("en-IN") },
      attachments: [{ path: documentPath(doc.storageKey), name: doc.fileName, mimeType: "application/pdf", size: doc.sizeBytes }],
    });
  });

  defineAutomationJob<PayJob>("refund_notice", false, async (p, job) => {
    const pay = await prisma.payment.findUnique({ where: { id: p.paymentId } });
    if (!pay || pay.direction !== "REFUND" || pay.status !== "PROCESSED") {
      return recordRun({ key: job.idempotencyKey, trigger: "REFUND_PROCESSED", jobId: job.id, entityType: "Payment", entityId: p.paymentId, leadId: p.leadId, status: "SKIPPED", reason: "PAYMENT_NOT_PROCESSED", summary: "Refund notice: refund is not processed" });
    }
    return sendAutomated({
      leadId: p.leadId, key: "refund_processed", ruleKey: "refund_notice", runKey: job.idempotencyKey, jobId: job.id, trigger: "REFUND_PROCESSED", entityType: "Payment", entityId: pay.id,
      vars: { currency: pay.currency, amount: num(pay.amount).toLocaleString("en-IN"), refundMode: pay.method.replace(/_/g, " ").toLowerCase(), refundReference: pay.reference || "shared by our accounts team" },
    });
  });

  defineAutomationJob<{ leadId: string; dueId: string; daysBefore: number; dueDate: string }>("payment_reminder", false, async (p, job) => {
    const due = await recomputeDue(p.dueId);
    const base = { key: job.idempotencyKey, trigger: "PAYMENT_DUE", jobId: job.id, entityType: "PaymentDue", entityId: p.dueId, leadId: p.leadId };
    if (!due || !["OPEN", "PARTIALLY_PAID"].includes(due.status) || due.balance <= 0) return recordRun({ ...base, status: "SKIPPED", reason: "ALREADY_PAID", summary: "Payment reminder: nothing left to pay" });
    if (due.dueDate.toISOString() !== p.dueDate) return recordRun({ ...base, status: "SKIPPED", reason: "RESCHEDULED", summary: "Payment reminder: the due date changed" });
    return sendAutomated({
      leadId: p.leadId, key: "payment_reminder", ruleKey: "payment_reminder", runKey: job.idempotencyKey, jobId: job.id, trigger: "PAYMENT_DUE", entityType: "PaymentDue", entityId: due.id,
      vars: { currency: due.currency, amount: num(due.amount).toLocaleString("en-IN"), dueDate: fmtDate(due.dueDate), paid: due.paid.toLocaleString("en-IN"), balance: due.balance.toLocaleString("en-IN") },
    });
  });

  defineAutomationJob<{ entryId: string; kind: "due" | "overdue" }>("partner_alert", true, async (p, job) => {
    const e = await prisma.partnerLedgerEntry.findUnique({ where: { id: p.entryId }, include: { hospital: { select: { name: true } } } });
    const base = { key: job.idempotencyKey, trigger: "PARTNER_ENTRY_DUE", jobId: job.id, entityType: "PartnerLedgerEntry", entityId: p.entryId, leadId: e?.leadId ?? null };
    if (!e || e.status !== "OPEN") return recordRun({ ...base, status: "SKIPPED", reason: "ALREADY_DONE", summary: "Partner alert: entry is settled" });
    if (!(await ruleAllows("partner_alerts")).allowed) return recordRun({ ...base, status: "SKIPPED", reason: "RULE_OFF", summary: "Partner alert: rule is off" });
    const who = e.hospital?.name ?? e.vendorName ?? "partner";
    const title = p.kind === "due" ? `Vendor payment due ${fmtDate(e.dueDate)}` : "Hospital commission overdue";
    await notifyPermissionHolders("accounts.manage", { type: "accounts.partner", title, body: `${who}: ${e.description} – ${formatMoney(e.currency, num(e.amount))}`, link: "/accounts" });
    return recordRun({ ...base, status: "SUCCESS", summary: `${title}: ${who}` });
  });

  registerApprovalKind("INVOICE_ISSUE", {
    title: "Issue invoice",
    permissions: ["accounts.manage"],
    apply: async (a, _secret, reviewer) => {
      const inv = await issueInvoice(a.entityId, reviewer.id);
      return { invoiceId: inv.id, invoiceNo: inv.invoiceNo };
    },
    onReject: async (a) => {
      await prisma.invoice.updateMany({ where: { id: a.entityId, status: "PENDING_APPROVAL" }, data: { status: "CANCELLED" } });
    },
  });
}

