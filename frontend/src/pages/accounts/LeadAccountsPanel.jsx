import { useState } from "react";
import { Download, FileText, Plus, ReceiptText, RotateCcw, Wallet } from "lucide-react";
import { Badge, Button, CardHeader, EmptyState, ErrorState, Field, Input, Modal, Select, Skeleton, Textarea } from "../../components/ui";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { fmtDate, isoDate } from "../../utils/format";
import { daysFromNow, DUE_STATUS_TONE, money, PAYMENT_METHODS } from "./labels";

function DueModal({ lead, due, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ label: due?.label ?? "", payee: due?.payee ?? "COMPANY", currency: due?.currency ?? "INR", amount: due ? Number(due.amount) : "", dueDate: due ? isoDate(due.dueDate) : daysFromNow(7) });
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const save = async () => {
    setSaving(true);
    try {
      if (due) await api.patch(`/payment-dues/${due.id}`, { label: f.label, amount: Number(f.amount), dueDate: f.dueDate });
      else await api.post(`/leads/${lead.id}/payment-dues`, { ...f, amount: Number(f.amount) });
      toast.success(due ? "Due updated." : "Due added. The patient is reminded before the due date.");
      onSaved();
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };
  return (
    <Modal open onClose={onClose} title={due ? "Edit payment due" : "Add payment due"} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Save</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="What for" required className="sm:col-span-2"><Input value={f.label} onChange={set("label")} placeholder="Advance for surgery package" /></Field>
        {!due && <Field label="Paid to"><Select value={f.payee} onChange={set("payee")}><option value="COMPANY">LWE (invoiced by us)</option><option value="HOSPITAL">Hospital directly</option></Select></Field>}
        {!due && <Field label="Currency"><Input value={f.currency} maxLength={3} onChange={(e) => setF((s) => ({ ...s, currency: e.target.value.toUpperCase() }))} /></Field>}
        <Field label="Amount" required><Input type="number" min="0" step="0.01" value={f.amount} onChange={set("amount")} /></Field>
        <Field label="Due date" required><Input type="date" value={f.dueDate} onChange={set("dueDate")} /></Field>
      </div>
    </Modal>
  );
}

function PaymentModal({ lead, dues, direction, onClose, onSaved }) {
  const toast = useToast();
  const open = dues.filter((d) => ["OPEN", "PARTIALLY_PAID", "PAID"].includes(d.status));
  const [f, setF] = useState({ dueId: open.find((d) => d.balance > 0)?.id ?? "", currency: "INR", amount: "", method: "WIRE", reference: "", receivedAt: isoDate(new Date()), notes: "", status: "PENDING" });
  const [saving, setSaving] = useState(false);
  const due = open.find((d) => d.id === f.dueId);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const save = async () => {
    setSaving(true);
    try {
      await api.post(`/leads/${lead.id}/payments`, {
        direction, dueId: f.dueId || null, currency: due?.currency ?? f.currency, amount: Number(f.amount), method: f.method,
        reference: f.reference || null, receivedAt: f.receivedAt, notes: f.notes || null, ...(direction === "REFUND" ? { status: f.status } : {}),
      });
      toast.success(direction === "REFUND" ? "Refund recorded." : "Payment recorded. A numbered receipt was created.");
      onSaved();
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };
  return (
    <Modal open onClose={onClose} title={direction === "REFUND" ? "Record refund" : "Record payment"} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Save</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Towards" className="sm:col-span-2"><Select value={f.dueId} onChange={set("dueId")}><option value="">Not linked to a due</option>{open.map((d) => <option key={d.id} value={d.id}>{d.label} – balance {money(d.currency, d.balance)}</option>)}</Select></Field>
        {!due && <Field label="Currency"><Input value={f.currency} maxLength={3} onChange={(e) => setF((s) => ({ ...s, currency: e.target.value.toUpperCase() }))} /></Field>}
        <Field label="Amount" required><Input type="number" min="0" step="0.01" value={f.amount} onChange={set("amount")} /></Field>
        <Field label="Method"><Select value={f.method} onChange={set("method")}>{PAYMENT_METHODS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}</Select></Field>
        <Field label="Reference (UTR / SWIFT / transaction id)"><Input value={f.reference} onChange={set("reference")} /></Field>
        <Field label={direction === "REFUND" ? "Date" : "Received on"}><Input type="date" value={f.receivedAt} onChange={set("receivedAt")} /></Field>
        {direction === "REFUND" && <Field label="Status"><Select value={f.status} onChange={set("status")}><option value="PENDING">Pending (not paid out yet)</option><option value="PROCESSED">Processed (paid out)</option></Select></Field>}
        <Field label="Notes" className="sm:col-span-2"><Textarea rows={2} value={f.notes} onChange={set("notes")} /></Field>
      </div>
    </Modal>
  );
}

/** Payments tab on a lead: what the patient owes, what was paid or refunded, receipts and invoices. */
export default function LeadAccountsPanel({ lead, canManage }) {
  const toast = useToast();
  const dues = useApi(`/leads/${lead.id}/payment-dues`);
  const payments = useApi(`/leads/${lead.id}/payments`);
  const invoices = useApi(`/leads/${lead.id}/invoices`);
  const [modal, setModal] = useState(null);
  const reload = () => { dues.reload(); payments.reload(); invoices.reload(); };
  const done = () => { setModal(null); reload(); };
  const patchPayment = async (p, body) => { try { await api.patch(`/payments/${p.id}`, body); toast.success("Updated."); reload(); } catch (e) { toast.error(e); } };
  const issue = async (inv) => { try { await api.post(`/invoices/${inv.id}/issue`); toast.success("Invoice issued."); reload(); } catch (e) { toast.error(e); } };
  const draftInvoice = async () => { try { await api.post(`/leads/${lead.id}/invoices`, {}); toast.success("Invoice drafted."); reload(); } catch (e) { toast.error(e); } };

  if (dues.error) return <ErrorState error={dues.error} onRetry={reload} />;
  if (!dues.data) return <div className="p-5"><Skeleton className="h-40" /></div>;
  const dueList = dues.data.dues;

  return (
    <div className="space-y-6 p-5">
      {dues.data.balances.length > 0 && (
        <div className="flex flex-wrap gap-3">
          {dues.data.balances.map((b) => (
            <div key={b.currency} className="rounded-xl border border-slate-200 px-4 py-2 text-sm">
              <span className="text-slate-500">Total</span> <b>{money(b.currency, b.total)}</b> · <span className="text-slate-500">Paid</span> <b className="text-emerald-700">{money(b.currency, b.paid)}</b> · <span className="text-slate-500">Balance</span> <b className={b.balance > 0 ? "text-amber-700" : "text-slate-700"}>{money(b.currency, b.balance)}</b>
            </div>
          ))}
        </div>
      )}

      <section>
        <CardHeader className="px-0 pt-0" title="Payment dues" actions={canManage && <Button size="sm" icon={Plus} onClick={() => setModal({ type: "due" })}>Add due</Button>} />
        {!dueList.length ? <EmptyState icon={Wallet} title="No payment dues" message="Add what the patient needs to pay and by when; reminders go out before each due date." /> : (
          <div className="overflow-x-auto"><table className="w-full text-left text-sm">
            <thead className="text-xs text-slate-500"><tr>{["What for", "Paid to", "Due", "Amount", "Paid", "Balance", "Status", ""].map((h) => <th key={h} className="py-2 pr-3 font-semibold">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">
              {dueList.map((d) => (
                <tr key={d.id}>
                  <td className="py-2 pr-3 font-medium text-slate-800">{d.label}</td>
                  <td className="py-2 pr-3 text-slate-500">{d.payee === "COMPANY" ? "LWE" : "Hospital"}</td>
                  <td className="whitespace-nowrap py-2 pr-3">{fmtDate(d.dueDate)}</td>
                  <td className="whitespace-nowrap py-2 pr-3">{money(d.currency, Number(d.amount))}</td>
                  <td className="whitespace-nowrap py-2 pr-3 text-emerald-700">{money(d.currency, d.paid)}</td>
                  <td className="whitespace-nowrap py-2 pr-3">{money(d.currency, d.balance)}</td>
                  <td className="py-2 pr-3"><Badge tone={DUE_STATUS_TONE[d.status]}>{d.status.replace("_", " ").toLowerCase()}</Badge></td>
                  <td className="whitespace-nowrap py-2 text-right">{canManage && !["PAID"].includes(d.status) && <>
                    <Button size="sm" variant="ghost" onClick={() => setModal({ type: "due", due: d })}>Edit</Button>
                    {["OPEN", "PARTIALLY_PAID"].includes(d.status) && d.paid === 0 && <Button size="sm" variant="ghost" onClick={() => api.patch(`/payment-dues/${d.id}`, { status: "CANCELLED" }).then(reload, toast.error)}>Cancel</Button>}
                  </>}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </section>

      <section>
        <CardHeader className="px-0 pt-0" title="Payments and refunds" actions={canManage && <div className="flex gap-2">
          <Button size="sm" icon={Plus} onClick={() => setModal({ type: "payment", direction: "RECEIVED" })}>Record payment</Button>
          <Button size="sm" icon={RotateCcw} onClick={() => setModal({ type: "payment", direction: "REFUND" })}>Record refund</Button>
        </div>} />
        {!payments.data?.payments?.length ? <p className="text-sm text-slate-400">No payments yet.</p> : (
          <ul className="divide-y divide-slate-100">
            {payments.data.payments.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
                <Badge tone={p.direction === "REFUND" ? "violet" : "emerald"}>{p.direction === "REFUND" ? "refund" : "received"}</Badge>
                <b className="text-slate-800">{money(p.currency, Number(p.amount))}</b>
                <span className="text-slate-500">{fmtDate(p.receivedAt)} · {PAYMENT_METHODS.find((m) => m.key === p.method)?.label ?? p.method}{p.reference ? ` · ${p.reference}` : ""}{p.due ? ` · ${p.due.label}` : ""}</span>
                {p.status !== "PROCESSED" && <Badge tone={p.status === "FAILED" ? "rose" : "amber"}>{p.status.toLowerCase()}</Badge>}
                <span className="ml-auto flex gap-1">
                  {p.receiptNo && <Button size="sm" variant="ghost" icon={ReceiptText} onClick={() => api.download(`/payments/${p.id}/receipt`, undefined, `Receipt ${p.receiptNo}.pdf`).catch((e) => toast.error(e))}>{p.receiptNo}</Button>}
                  {canManage && p.direction === "REFUND" && p.status === "PENDING" && <Button size="sm" onClick={() => patchPayment(p, { status: "PROCESSED" })}>Mark processed</Button>}
                  {canManage && p.direction === "RECEIVED" && p.status === "PROCESSED" && <Button size="sm" variant="ghost" onClick={() => patchPayment(p, { status: "FAILED" })}>Mark bounced</Button>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <CardHeader className="px-0 pt-0" title="Invoices" subtitle="Issued once the patient's LWE dues are fully paid (Automations › Settings › Accounts)." actions={canManage && <Button size="sm" icon={FileText} onClick={draftInvoice}>Draft invoice</Button>} />
        {!invoices.data?.length ? <p className="text-sm text-slate-400">No invoices yet.</p> : (
          <ul className="divide-y divide-slate-100">
            {invoices.data.map((inv) => (
              <li key={inv.id} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
                <b className="text-slate-800">{inv.status === "ISSUED" ? inv.invoiceNo : "Draft"}</b>
                <span>{money(inv.currency, Number(inv.total))}{Number(inv.taxAmount) > 0 ? ` (incl. ${inv.taxLabel || "tax"} ${money(inv.currency, Number(inv.taxAmount))})` : ""}</span>
                <Badge tone={{ DRAFT: "slate", PENDING_APPROVAL: "amber", ISSUED: "emerald", CANCELLED: "gray" }[inv.status]}>{inv.status.replace("_", " ").toLowerCase()}</Badge>
                {inv.issuedAt && <span className="text-slate-500">{fmtDate(inv.issuedAt)}</span>}
                <span className="ml-auto flex gap-1">
                  {inv.status === "ISSUED" && <Button size="sm" variant="ghost" icon={Download} onClick={() => api.download(`/invoices/${inv.id}/pdf`, undefined, `Invoice ${inv.invoiceNo}.pdf`).catch((e) => toast.error(e))}>PDF</Button>}
                  {canManage && inv.status === "DRAFT" && <Button size="sm" variant="solid" onClick={() => issue(inv)}>Issue</Button>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {modal?.type === "due" && <DueModal lead={lead} due={modal.due} onClose={() => setModal(null)} onSaved={done} />}
      {modal?.type === "payment" && <PaymentModal lead={lead} dues={dueList} direction={modal.direction} onClose={() => setModal(null)} onSaved={done} />}
    </div>
  );
}
