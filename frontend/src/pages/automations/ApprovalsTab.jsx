import { useState } from "react";
import { Link } from "react-router-dom";
import { Check, ShieldCheck, X } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Modal, Pagination, Skeleton, Tabs, Textarea } from "../../components/ui";
import { useRealtimeEvent } from "../../contexts/RealtimeContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { fmtDateTime, timeAgo } from "../../utils/format";
import { humanize } from "./labels";

const KIND_LABELS = {
  RULE_ACTION: "Custom rule action", PATIENT_MERGE: "Merge with existing patient", HOSPITAL_REQUEST: "Request to hospital", INVOICE_ISSUE: "Issue invoice",
  BROADCAST: "Patient advisory", LEAD_FIELDS: "Lead details from AI", PAYMENT_SUGGESTION: "Payment read from a document", PASSPORT_SUGGESTION: "Passport details read from a document",
  ARRIVAL_SUGGESTION: "Travel details read from a document", INSURANCE_SUGGESTION: "Insurance details read from a document", DOCUMENT_TYPE: "Document type",
};
const kindLabel = (k) => KIND_LABELS[k] ?? humanize(k);

/** Readable list of the proposed values (objects shown as key: value, nested values as JSON). */
function Payload({ payload }) {
  if (!payload || typeof payload !== "object") return null;
  const entries = Object.entries(payload).filter(([, v]) => v !== null && v !== undefined && v !== "");
  if (!entries.length) return null;
  return (
    <dl className="grid grid-cols-3 gap-x-3 gap-y-1 rounded-lg bg-slate-50 p-3 text-xs">
      {entries.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-slate-500">{humanize(k.replace(/([A-Z])/g, "_$1").toUpperCase())}</dt>
          <dd className="col-span-2 break-words text-slate-800">{typeof v === "object" ? <pre className="whitespace-pre-wrap">{JSON.stringify(v, null, 2)}</pre> : String(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

function Decide({ item, action, onClose, onDone }) {
  const toast = useToast();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try { await api.post(`/automations/approvals/${item.id}/${action}`, note ? { note } : {}); toast.success(action === "approve" ? "Approved and done." : "Rejected."); onDone(); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={action === "approve" ? "Approve" : "Reject"} subtitle={item.title}
      footer={<><Button onClick={onClose}>Back</Button><Button variant={action === "approve" ? "primary" : "danger"} loading={busy} onClick={go}>{action === "approve" ? "Approve" : "Reject"}</Button></>}>
      <Payload payload={item.payload} />
      <Field className="mt-3" label="Note (optional)"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </Modal>
  );
}

export default function ApprovalsTab() {
  const [status, setStatus] = useState("PENDING");
  const [page, setPage] = useState(1);
  const [deciding, setDeciding] = useState(null);
  const { data, meta, loading, error, reload } = useApi("/automations/approvals", { status, page, pageSize: 20 });
  useRealtimeEvent(["automation:approval"], reload, { debounce: 1000 });

  return (
    <div className="space-y-3">
      <Tabs value={status} onChange={(s) => { setStatus(s); setPage(1); }} tabs={[{ key: "PENDING", label: "Waiting" }, { key: "APPROVED", label: "Approved" }, { key: "REJECTED", label: "Rejected" }, { key: "EXPIRED", label: "Expired" }]} />
      {loading && !data && <Skeleton className="h-64" />}
      {error && <Card><ErrorState error={error} onRetry={reload} /></Card>}
      {data && !data.length && <Card><EmptyState icon={ShieldCheck} title={status === "PENDING" ? "Nothing waiting for approval" : "Nothing here"} message={status === "PENDING" ? "Merges, AI-read documents, hospital requests, invoices and large broadcasts wait here for a person to check them." : undefined} /></Card>}
      {data?.map((a) => (
        <Card key={a.id} className="p-4">
          <div className="flex flex-wrap items-start gap-3">
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-800"><Badge tone="violet">{kindLabel(a.kind)}</Badge>{a.title}</p>
              <p className="mt-0.5 text-xs text-slate-500">
                {a.lead && <><Link className="text-indigo-600" to={`/leads/${a.lead.id}`}>{a.lead.patient.fullName} · {a.lead.code}</Link> · </>}
                requested {timeAgo(a.createdAt)}{a.expiresAt && status === "PENDING" ? ` · expires ${fmtDateTime(a.expiresAt)}` : ""}
                {a.reviewedAt && ` · decided ${fmtDateTime(a.reviewedAt)}`}
              </p>
              {a.note && <p className="mt-1 text-xs text-slate-600">Note: {a.note}</p>}
            </div>
            {status === "PENDING" && (
              <div className="flex gap-1">
                <Button size="sm" variant="primary" icon={Check} onClick={() => setDeciding({ item: a, action: "approve" })}>Review &amp; approve</Button>
                <Button size="sm" variant="ghost" icon={X} onClick={() => setDeciding({ item: a, action: "reject" })}>Reject</Button>
              </div>
            )}
          </div>
          <div className="mt-3"><Payload payload={a.payload} /></div>
        </Card>
      ))}
      <Pagination meta={meta} onPage={setPage} label="approvals" />
      {deciding && <Decide {...deciding} onClose={() => setDeciding(null)} onDone={() => { setDeciding(null); reload(); }} />}
    </div>
  );
}
