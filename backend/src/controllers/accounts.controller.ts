import fs from "node:fs";
import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { audit } from "../services/audit.service.js";
import { getLeadForUser, leadScope } from "../services/lead.service.js";
import { documentPath } from "../services/pdf.service.js";
import {
  createDue, createInvoiceDraft, ensureReceipt, invoicePdf, issueInvoice, leadBalances, listDues, listPartnerEntries, listPayments, netPaid, recordPayment, updateDue, updatePayment,
} from "../services/automation/workflows/accounts.js";
import { ApiError } from "../utils/errors.js";
import { created, ok } from "../utils/response.js";
import { nullableString, optionalString } from "../validators/common.js";

const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code, e.g. INR, USD").default("INR");
const amount = z.coerce.number().positive("Amount must be more than 0").max(1e11);
const method = z.enum(["WIRE", "CARD", "UPI", "CASH", "MONEY_TRANSFER", "OTHER"]);

export const dueSchema = z.object({
  label: z.string().trim().min(2).max(120), payee: z.enum(["COMPANY", "HOSPITAL"]).default("COMPANY"), currency, amount, dueDate: z.coerce.date(),
});
export const duePatchSchema = z.object({
  label: z.string().trim().min(2).max(120).optional(), amount: amount.optional(), dueDate: z.coerce.date().optional(), status: z.enum(["OPEN", "CANCELLED", "WAIVED"]).optional(),
});
export const paymentSchema = z.object({
  dueId: nullableString, direction: z.enum(["RECEIVED", "REFUND"]).default("RECEIVED"), currency, amount, method,
  reference: nullableString, receivedAt: z.coerce.date().optional(), notes: nullableString, status: z.enum(["PENDING", "PROCESSED"]).optional(),
});
export const paymentPatchSchema = z.object({ status: z.enum(["PENDING", "PROCESSED", "FAILED"]).optional(), reference: nullableString, method: method.optional(), notes: nullableString });
export const invoiceSchema = z.object({ dueIds: z.array(z.string().min(1)).max(50).optional() });
export const partnerSchema = z.object({
  kind: z.enum(["HOSPITAL_COMMISSION_RECEIVABLE", "VENDOR_PAYABLE"]), leadId: nullableString, hospitalId: nullableString, vendorName: nullableString,
  description: z.string().trim().min(2).max(300), currency, amount, dueDate: z.coerce.date(), reference: nullableString,
}).refine((v) => v.kind !== "VENDOR_PAYABLE" || !!v.vendorName || !!v.hospitalId, { message: "Name the vendor", path: ["vendorName"] })
  .refine((v) => v.kind !== "HOSPITAL_COMMISSION_RECEIVABLE" || !!v.hospitalId, { message: "Choose the hospital", path: ["hospitalId"] });
export const partnerPatchSchema = z.object({
  description: z.string().trim().min(2).max(300).optional(), amount: amount.optional(), dueDate: z.coerce.date().optional(), reference: nullableString,
  status: z.enum(["OPEN", "SETTLED", "WRITTEN_OFF"]).optional(),
});
export const partnerListSchema = z.object({ status: optionalString, kind: optionalString, hospitalId: optionalString });

const leadOf = (req: Request) => getLeadForUser(req.user!, req.params.id as string);

// ───── Dues ─────

export async function getDues(req: Request, res: Response) {
  const lead = await leadOf(req);
  ok(res, await listDues(lead.id));
}

export async function postDue(req: Request, res: Response) {
  const lead = await leadOf(req);
  const due = await createDue(req.user!, lead.id, res.locals.body);
  await audit(req, "payment_due.create", "PaymentDue", due.id, res.locals.body);
  created(res, due);
}

export async function patchDue(req: Request, res: Response) {
  const due = await prisma.paymentDue.findUnique({ where: { id: req.params.id as string } });
  if (!due) throw ApiError.notFound("Payment due");
  await getLeadForUser(req.user!, due.leadId);
  const out = await updateDue(req.user!, due, res.locals.body);
  await audit(req, "payment_due.update", "PaymentDue", due.id, res.locals.body);
  ok(res, out);
}

// ───── Payments ─────

export async function getPayments(req: Request, res: Response) {
  const lead = await leadOf(req);
  ok(res, { payments: await listPayments(lead.id), balances: await leadBalances(lead.id) });
}

export async function postPayment(req: Request, res: Response) {
  const lead = await leadOf(req);
  const p = await recordPayment(req.user!, lead.id, res.locals.body);
  await audit(req, p.direction === "REFUND" ? "refund.create" : "payment.create", "Payment", p.id, { amount: Number(p.amount), currency: p.currency, method: p.method });
  created(res, p);
}

async function paymentFor(req: Request) {
  const p = await prisma.payment.findUnique({ where: { id: req.params.id as string } });
  if (!p) throw ApiError.notFound("Payment");
  await getLeadForUser(req.user!, p.leadId);
  return p;
}

export async function patchPayment(req: Request, res: Response) {
  const p = await paymentFor(req);
  const out = await updatePayment(req.user!, p, res.locals.body);
  await audit(req, "payment.update", "Payment", p.id, res.locals.body);
  ok(res, out);
}

function sendPdf(res: Response, filePath: string, fileName: string) {
  if (!fs.existsSync(filePath)) throw ApiError.notFound("File");
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(fileName)}"`);
  fs.createReadStream(filePath).pipe(res);
}

export async function receipt(req: Request, res: Response) {
  const p = await paymentFor(req);
  const doc = await ensureReceipt(p.id, req.user!.id);
  await audit(req, "payment.receipt_download", "Payment", p.id);
  sendPdf(res, documentPath(doc.storageKey), doc.fileName);
}

// ───── Invoices ─────

export async function getInvoices(req: Request, res: Response) {
  const lead = await leadOf(req);
  ok(res, await prisma.invoice.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: "desc" } }));
}

export async function postInvoice(req: Request, res: Response) {
  const lead = await leadOf(req);
  const inv = await createInvoiceDraft(lead.id, req.user!.id, { dueIds: res.locals.body.dueIds });
  await audit(req, "invoice.create", "Invoice", inv.id);
  created(res, inv);
}

async function invoiceFor(req: Request) {
  const inv = await prisma.invoice.findUnique({ where: { id: req.params.id as string } });
  if (!inv) throw ApiError.notFound("Invoice");
  await getLeadForUser(req.user!, inv.leadId);
  return inv;
}

export async function issue(req: Request, res: Response) {
  const inv = await invoiceFor(req);
  if (inv.status === "PENDING_APPROVAL") throw ApiError.conflict("This invoice is waiting for approval in Automations › Approvals");
  const done = await issueInvoice(inv.id, req.user!.id);
  await audit(req, "invoice.issue", "Invoice", inv.id, { invoiceNo: done.invoiceNo });
  ok(res, done);
}

export async function invoiceFile(req: Request, res: Response) {
  const inv = await invoiceFor(req);
  const doc = await invoicePdf(inv.id);
  await audit(req, "invoice.download", "Invoice", inv.id);
  sendPdf(res, documentPath(doc.storageKey), doc.fileName);
}

// ───── Partner ledger ─────

export async function getPartnerLedger(_req: Request, res: Response) {
  ok(res, await listPartnerEntries(res.locals.query));
}

export async function postPartnerEntry(req: Request, res: Response) {
  const b = res.locals.body;
  if (b.leadId) await getLeadForUser(req.user!, b.leadId);
  const row = await prisma.partnerLedgerEntry.create({ data: b });
  await audit(req, "partner_ledger.create", "PartnerLedgerEntry", row.id, b);
  created(res, row);
}

export async function patchPartnerEntry(req: Request, res: Response) {
  const row = await prisma.partnerLedgerEntry.findUnique({ where: { id: req.params.id as string } });
  if (!row) throw ApiError.notFound("Ledger entry");
  const b = res.locals.body;
  const out = await prisma.partnerLedgerEntry.update({
    where: { id: row.id },
    data: { ...b, ...(b.status === "SETTLED" && row.status !== "SETTLED" ? { settledAt: new Date() } : {}), ...(b.status === "OPEN" ? { settledAt: null } : {}) },
  });
  await audit(req, "partner_ledger.update", "PartnerLedgerEntry", row.id, b);
  ok(res, out);
}

/** Accounts page: open dues across the leads the user can see, recent payments and refunds waiting to be processed. */
export async function overview(req: Request, res: Response) {
  const scope = { lead: { ...leadScope(req.user!), deletedAt: null } };
  const select = { lead: { select: { id: true, code: true, patient: { select: { fullName: true } } } } };
  const [dues, payments, pendingRefunds, invoicesPending] = await Promise.all([
    prisma.paymentDue.findMany({ where: { ...scope, status: { in: ["OPEN", "PARTIALLY_PAID"] } }, orderBy: { dueDate: "asc" }, take: 200, include: { ...select, payments: { select: { direction: true, status: true, amount: true } } } }),
    prisma.payment.findMany({ where: scope, orderBy: { receivedAt: "desc" }, take: 50, include: select }),
    prisma.payment.count({ where: { ...scope, direction: "REFUND", status: "PENDING" } }),
    prisma.invoice.count({ where: { ...scope, status: "PENDING_APPROVAL" } }),
  ]);
  ok(res, {
    dues: dues.map(({ payments: ps, ...d }) => { const paid = netPaid(ps); return { ...d, paid, balance: Math.max(0, Number(d.amount) - paid) }; }),
    payments, pendingRefunds, invoicesPending,
  });
}
