import { useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Handshake, Plus, ReceiptText, RotateCcw, Wallet } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Skeleton, StatCard, Tabs } from "../../components/ui";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";
import { fmtDate } from "../../utils/format";
import { daysFromNow, DUE_STATUS_TONE, money, PARTNER_KINDS, PAYMENT_METHODS } from "./labels";

const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };

function PartnerModal({ onClose, onSaved }) {
  const toast = useToast();
  const { hospitals = [] } = useLookups("hospitals");
  const [f, setF] = useState({ kind: "VENDOR_PAYABLE", hospitalId: "", vendorName: "", description: "", currency: "INR", amount: "", dueDate: daysFromNow(7), reference: "" });
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const save = async () => {
    setSaving(true);
    try {
      await api.post("/partner-ledger", { ...f, amount: Number(f.amount), hospitalId: f.hospitalId || null, vendorName: f.vendorName || null, reference: f.reference || null });
      toast.success("Ledger entry added.");
      onSaved();
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };
  return (
    <Modal open onClose={onClose} title="Add partner ledger entry" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Save</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Type" className="sm:col-span-2"><Select value={f.kind} onChange={set("kind")}>{PARTNER_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</Select></Field>
        <Field label="Hospital" required={f.kind === "HOSPITAL_COMMISSION_RECEIVABLE"}><Select value={f.hospitalId} onChange={set("hospitalId")}><option value="">None</option>{hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</Select></Field>
        {f.kind === "VENDOR_PAYABLE" && <Field label="Vendor"><Input value={f.vendorName} onChange={set("vendorName")} placeholder="Cab service, hotel, interpreter…" /></Field>}
        <Field label="Description" required className="sm:col-span-2"><Input value={f.description} onChange={set("description")} /></Field>
        <Field label="Currency"><Input value={f.currency} maxLength={3} onChange={(e) => setF((s) => ({ ...s, currency: e.target.value.toUpperCase() }))} /></Field>
        <Field label="Amount" required><Input type="number" min="0" step="0.01" value={f.amount} onChange={set("amount")} /></Field>
        <Field label="Due date" required><Input type="date" value={f.dueDate} onChange={set("dueDate")} /></Field>
        <Field label="Reference"><Input value={f.reference} onChange={set("reference")} /></Field>
      </div>
    </Modal>
  );
}

function PartnerLedger({ canManage }) {
  const toast = useToast();
  const [status, setStatus] = useState("OPEN");
  const [modal, setModal] = useState(false);
  const { data, loading, error, reload } = useApi("/partner-ledger", { status });
  const settle = async (e, s) => { try { await api.patch(`/partner-ledger/${e.id}`, { status: s }); toast.success("Updated."); reload(); } catch (err) { toast.error(err); } };
  const today = startOfToday();
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-100 p-4">
        <Field label="Show"><Select value={status} onChange={(e) => setStatus(e.target.value)}><option value="OPEN">Open</option><option value="SETTLED">Settled</option><option value="WRITTEN_OFF">Written off</option><option value="">All</option></Select></Field>
        {canManage && <Button icon={Plus} onClick={() => setModal(true)}>Add entry</Button>}
      </div>
      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <div className="p-4"><Skeleton className="h-32" /></div> : !data?.length ? (
        <EmptyState icon={Handshake} title="No ledger entries" message="Track hospital commissions you are owed and payments due to vendors. Accounts is alerted before payables are due and when commissions are overdue." />
      ) : (
        <div className="overflow-x-auto"><table className="w-full min-w-[800px] text-left text-sm">
          <thead className="bg-slate-50/80 text-xs text-slate-600"><tr>{["Type", "Partner", "Description", "Patient", "Due", "Amount", "Status", ""].map((h) => <th key={h} className="px-4 py-2.5 font-semibold">{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">
            {data.map((e) => {
              const overdue = e.status === "OPEN" && new Date(e.dueDate).getTime() < today;
              return (
                <tr key={e.id}>
                  <td className="px-4 py-2.5"><Badge tone={e.kind === "VENDOR_PAYABLE" ? "violet" : "blue"}>{e.kind === "VENDOR_PAYABLE" ? "to pay" : "to receive"}</Badge></td>
                  <td className="px-4 py-2.5 font-medium text-slate-800">{e.hospital?.name ?? e.vendorName ?? "—"}</td>
                  <td className="px-4 py-2.5 text-slate-600">{e.description}{e.reference ? <span className="text-slate-400"> · {e.reference}</span> : null}</td>
                  <td className="px-4 py-2.5">{e.lead ? <Link className="text-indigo-700 hover:underline" to={`/leads/${e.lead.id}`}>{e.lead.patient.fullName}</Link> : "—"}</td>
                  <td className={`whitespace-nowrap px-4 py-2.5 ${overdue ? "font-semibold text-rose-600" : ""}`}>{fmtDate(e.dueDate)}{overdue ? " (overdue)" : ""}</td>
                  <td className="whitespace-nowrap px-4 py-2.5">{money(e.currency, Number(e.amount))}</td>
                  <td className="px-4 py-2.5"><Badge tone={{ OPEN: "amber", SETTLED: "emerald", WRITTEN_OFF: "gray" }[e.status]}>{e.status.replace("_", " ").toLowerCase()}</Badge></td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right">{canManage && e.status === "OPEN" && <>
                    <Button size="sm" onClick={() => settle(e, "SETTLED")}>Settled</Button>
                    <Button size="sm" variant="ghost" onClick={() => settle(e, "WRITTEN_OFF")}>Write off</Button>
                  </>}</td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      )}
      {modal && <PartnerModal onClose={() => setModal(false)} onSaved={() => { setModal(false); reload(); }} />}
    </div>
  );
}

export default function AccountsPage() {
  const { can } = useAuth();
  const [tab, setTab] = useState("dues");
  const { data, loading, error, reload } = useApi("/accounts/overview");
  const today = startOfToday();
  const overdue = data?.dues.filter((d) => new Date(d.dueDate).getTime() < today) ?? [];

  return (
    <div>
      <PageHeader title="Accounts" subtitle="Patient dues, payments, refunds, invoices and the partner ledger. Record payments on each lead's Payments tab." />
      {error ? <Card><ErrorState error={error} onRetry={reload} /></Card> : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard icon={Wallet} tone="amber" label="Open dues" value={data?.dues.length ?? "…"} />
            <StatCard icon={AlertTriangle} tone="rose" label="Overdue" value={data ? overdue.length : "…"} />
            <StatCard icon={RotateCcw} tone="violet" label="Refunds to process" value={data?.pendingRefunds ?? "…"} />
            <StatCard icon={ReceiptText} tone="blue" label="Invoices awaiting approval" value={data?.invoicesPending ?? "…"} />
          </div>
          <Card className="mt-4">
            <div className="border-b border-slate-100 px-5 py-3">
              <Tabs value={tab} onChange={setTab} tabs={[{ key: "dues", label: "Open dues" }, { key: "payments", label: "Recent payments" }, { key: "ledger", label: "Partner ledger" }]} />
            </div>
            {tab === "ledger" ? <PartnerLedger canManage={can("accounts.manage")} /> : loading && !data ? <div className="p-4"><Skeleton className="h-40" /></div> : tab === "dues" ? (
              !data.dues.length ? <EmptyState icon={Wallet} title="Nothing outstanding" /> : (
                <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-sm">
                  <thead className="bg-slate-50/80 text-xs text-slate-600"><tr>{["Patient", "What for", "Due", "Amount", "Balance", "Status"].map((h) => <th key={h} className="px-4 py-2.5 font-semibold">{h}</th>)}</tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.dues.map((d) => (
                      <tr key={d.id}>
                        <td className="px-4 py-2.5"><Link className="font-semibold text-indigo-700 hover:underline" to={`/leads/${d.lead.id}?tab=payments`}>{d.lead.patient.fullName}</Link><div className="text-xs text-slate-400">{d.lead.code}</div></td>
                        <td className="px-4 py-2.5 text-slate-700">{d.label}</td>
                        <td className={`whitespace-nowrap px-4 py-2.5 ${new Date(d.dueDate).getTime() < today ? "font-semibold text-rose-600" : ""}`}>{fmtDate(d.dueDate)}</td>
                        <td className="whitespace-nowrap px-4 py-2.5">{money(d.currency, Number(d.amount))}</td>
                        <td className="whitespace-nowrap px-4 py-2.5 font-semibold">{money(d.currency, d.balance)}</td>
                        <td className="px-4 py-2.5"><Badge tone={DUE_STATUS_TONE[d.status]}>{d.status.replace("_", " ").toLowerCase()}</Badge></td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
              )
            ) : (
              !data.payments.length ? <EmptyState icon={ReceiptText} title="No payments yet" /> : (
                <ul className="divide-y divide-slate-100">
                  {data.payments.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center gap-3 px-5 py-2.5 text-sm">
                      <Badge tone={p.direction === "REFUND" ? "violet" : "emerald"}>{p.direction === "REFUND" ? "refund" : "received"}</Badge>
                      <b>{money(p.currency, Number(p.amount))}</b>
                      <Link className="text-indigo-700 hover:underline" to={`/leads/${p.lead.id}?tab=payments`}>{p.lead.patient.fullName}</Link>
                      <span className="text-slate-500">{fmtDate(p.receivedAt)} · {PAYMENT_METHODS.find((m) => m.key === p.method)?.label ?? p.method}{p.receiptNo ? ` · ${p.receiptNo}` : ""}</span>
                      {p.status !== "PROCESSED" && <Badge tone={p.status === "FAILED" ? "rose" : "amber"}>{p.status.toLowerCase()}</Badge>}
                    </li>
                  ))}
                </ul>
              )
            )}
          </Card>
        </>
      )}
    </div>
  );
}
