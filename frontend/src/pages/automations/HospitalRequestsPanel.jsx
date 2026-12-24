import { useState } from "react";
import { Link } from "react-router-dom";
import { Building2, Edit3, Plus, Send, X } from "lucide-react";
import { Badge, Button, Checkbox, EmptyState, ErrorState, Field, Input, Modal, Select, Skeleton, Textarea } from "../../components/ui";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";
import { fmtDateTime } from "../../utils/format";

const REQUEST_KINDS = [
  { key: "OPINION_ESTIMATE", label: "Opinion and estimate" },
  { key: "VISA_INVITATION", label: "Visa invitation letter" },
  { key: "ADMISSION", label: "Admission slot" },
];
const KIND_LABEL = Object.fromEntries(REQUEST_KINDS.map((k) => [k.key, k.label]));
const STATUS_TONE = { DRAFT: "slate", PENDING_APPROVAL: "amber", SENT: "blue", RESPONDED: "emerald", CANCELLED: "gray", FAILED: "rose" };
const STATUS_LABEL = { DRAFT: "draft", PENDING_APPROVAL: "waiting for approval", SENT: "sent", RESPONDED: "replied", CANCELLED: "cancelled", FAILED: "failed" };

function NewRequestModal({ open, onClose, lead, onSaved }) {
  const toast = useToast();
  const { hospitals = [] } = useLookups("hospitals");
  const [f, setF] = useState({ kind: "OPINION_ESTIMATE", hospitalId: lead.hospitalId ?? "", toEmail: "", note: "", documentIds: [] });
  const [saving, setSaving] = useState(false);
  const hospital = hospitals.find((h) => h.id === f.hospitalId);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const toggleDoc = (id) => setF((s) => ({ ...s, documentIds: s.documentIds.includes(id) ? s.documentIds.filter((x) => x !== id) : [...s.documentIds, id] }));
  const save = async () => {
    if (!f.hospitalId) return toast.error("Choose the hospital");
    setSaving(true);
    try {
      await api.post(`/leads/${lead.id}/hospital-requests`, { ...f, toEmail: f.toEmail || null, note: f.note || null });
      toast.success("Request drafted. Check the email, then send it.");
      onSaved();
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };
  return (
    <Modal open={open} onClose={onClose} size="lg" title="Request from hospital" subtitle="Drafts an email to the hospital. Nothing is sent until you press Send."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Create draft</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Request"><Select value={f.kind} onChange={set("kind")}>{REQUEST_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</Select></Field>
        <Field label="Hospital" required><Select value={f.hospitalId} onChange={set("hospitalId")}><option value="">Select</option>{hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</Select></Field>
        <Field label="Send to" className="sm:col-span-2" hint={hospital?.email ? `Leave empty to use ${hospital.email}` : "This hospital has no email saved: type one."}>
          <Input type="email" value={f.toEmail} onChange={set("toEmail")} placeholder={hospital?.email ?? "international@hospital.com"} />
        </Field>
        <Field label="Note for the hospital (optional)" className="sm:col-span-2"><Textarea rows={2} value={f.note} onChange={set("note")} /></Field>
        <Field label="Attach documents" className="sm:col-span-2" hint="Medical reports are checked by a second person before they are sent (Automations › Settings).">
          {!lead.documents.length ? <p className="text-sm text-slate-400">No documents on this lead.</p> : (
            <div className="max-h-40 space-y-1.5 overflow-y-auto pt-1">
              {lead.documents.map((d) => <Checkbox key={d.id} label={`${d.fileName} (${d.type.replace(/_/g, " ").toLowerCase()})`} checked={f.documentIds.includes(d.id)} onChange={() => toggleDoc(d.id)} />)}
            </div>
          )}
        </Field>
      </div>
    </Modal>
  );
}

function EditRequestModal({ request, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ subject: request.subject, body: request.body, toEmail: request.toEmail });
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const save = async () => {
    setSaving(true);
    try { await api.patch(`/hospital-requests/${request.id}`, f); toast.success("Saved."); onSaved(); } catch (e) { toast.error(e); } finally { setSaving(false); }
  };
  return (
    <Modal open onClose={onClose} size="lg" title="Edit email" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Save</Button></>}>
      <div className="space-y-3">
        <Field label="To"><Input type="email" value={f.toEmail} onChange={set("toEmail")} /></Field>
        <Field label="Subject"><Input value={f.subject} onChange={set("subject")} /></Field>
        <Field label="Message"><Textarea rows={12} value={f.body} onChange={set("body")} /></Field>
      </div>
    </Modal>
  );
}

/** Hospital requests on a lead: draft → (approval when reports are attached) → sent → replied. */
export default function HospitalRequestsPanel({ lead, canEdit }) {
  const toast = useToast();
  const { data, loading, error, reload } = useApi(`/leads/${lead.id}/hospital-requests`);
  const [modal, setModal] = useState(null);
  const [busy, setBusy] = useState(null);
  const act = async (r, action) => {
    setBusy(r.id);
    try {
      const out = await api.post(`/hospital-requests/${r.id}/${action}`);
      if (action === "send") toast.success(out.status === "PENDING_APPROVAL" ? "Medical reports are attached: sent for approval." : "Email sent to the hospital.");
      reload();
    } catch (e) { toast.error(e); reload(); } finally { setBusy(null); }
  };
  if (error) return <ErrorState error={error} onRetry={reload} />;
  return (
    <div className="space-y-3 p-5">
      {canEdit && <Button size="sm" icon={Plus} onClick={() => setModal({ type: "new" })}>Request from hospital</Button>}
      {loading && !data ? <Skeleton className="h-24" /> : !data?.length ? (
        <EmptyState icon={Building2} title="No hospital requests" message="Ask a hospital for an opinion and estimate, an invitation letter or an admission slot by email. Replies appear in the Inbox and here." />
      ) : data.map((r) => (
        <div key={r.id} className="rounded-xl border border-slate-200 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold text-slate-800">{KIND_LABEL[r.kind]} · <span className="font-normal text-slate-600">{r.hospital?.name}</span></p>
            <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>
          </div>
          <p className="mt-1 text-sm text-slate-500">To {r.toEmail}{r.documentIds.length ? ` · ${r.documentIds.length} attachment(s)` : ""}{r.requestedAt ? ` · sent ${fmtDateTime(r.requestedAt)}` : ""}{r.respondedAt ? ` · replied ${fmtDateTime(r.respondedAt)}` : ""}</p>
          {r.error && <p className="mt-1 text-sm text-rose-600">{r.error}</p>}
          <details className="mt-2 text-sm"><summary className="cursor-pointer text-slate-500">{r.subject}</summary><p className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-slate-700">{r.body}</p></details>
          <div className="mt-3 flex flex-wrap gap-2">
            {canEdit && ["DRAFT", "FAILED"].includes(r.status) && <>
              <Button size="sm" variant="solid" icon={Send} loading={busy === r.id} onClick={() => act(r, "send")}>Send</Button>
              <Button size="sm" icon={Edit3} onClick={() => setModal({ type: "edit", request: r })}>Edit</Button>
            </>}
            {canEdit && ["DRAFT", "FAILED", "PENDING_APPROVAL"].includes(r.status) && <Button size="sm" variant="ghost" icon={X} onClick={() => act(r, "cancel")}>Cancel</Button>}
            {r.conversationId && ["SENT", "RESPONDED"].includes(r.status) && <Link to={`/inbox?c=${r.conversationId}`} className="self-center text-sm font-semibold text-indigo-600">Open email thread →</Link>}
          </div>
        </div>
      ))}
      {modal?.type === "new" && <NewRequestModal open lead={lead} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal?.type === "edit" && <EditRequestModal request={modal.request} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
    </div>
  );
}
