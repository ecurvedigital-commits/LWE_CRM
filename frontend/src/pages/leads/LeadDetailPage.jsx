import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowDownUp, ArrowLeft, CalendarClock, CheckCircle2, Clock, Download, Edit3, ExternalLink, FileText, Mail, MessageCircle, Phone, Plane,
  Eye, Link2, Plus, ShieldAlert, Sparkles, StickyNote, Trash2, Upload, UserPlus,
} from "lucide-react";
import { Avatar, Badge, Button, Card, CardHeader, ConfirmDialog, cx, EmptyState, ErrorState, Field, Input, Modal, Select, Skeleton, Tabs, Textarea } from "../../components/ui";
import { ChannelIcon } from "../../components/ChannelIcon";
import { ArrivalStatusBadge, LeadStatusBadge, PriorityBadge } from "../../components/StatusBadge";
import { CHANNELS, DOCUMENT_TYPES, FOLLOWUP_TYPES, STATUS_MAP } from "../../constants/crm";
import { useAuth } from "../../contexts/AuthContext";
import { useRealtime, useRealtimeEvent } from "../../contexts/RealtimeContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";
import { fileSize, fmtDate, fmtDateTime, fmtInr, isoDate, timeAgo } from "../../utils/format";
import LeadFormModal from "./LeadFormModal";
import { AssignModal, CompleteFollowUpModal, FollowUpModal, NoteModal, StatusModal, useStartConversation } from "./LeadActions";
import LeadAiPanel from "../ai/LeadAiPanel";
import LeadAutomationsPanel from "../automations/LeadAutomationsPanel";
import LeadInsightCard, { TierBadge } from "../automations/LeadInsightCard";
import { PLAN_TIER_LABELS } from "../automations/labels";
import HospitalRequestsPanel from "../automations/HospitalRequestsPanel";
import LeadAccountsPanel from "../accounts/LeadAccountsPanel";

const JOURNEY = ["NEW_LEAD", "CONTACTED", "REPORTS_PENDING", "REPORTS_RECEIVED", "TP_PENDING", "TP_SHARED", "VIL_PENDING", "VIL_SHARED", "ARRIVAL", "TREATMENT_IN_PROGRESS", "TREATMENT_DONE"];

function Journey({ status }) {
  const idx = JOURNEY.indexOf(status);
  const lost = status === "DROPPED" || status === "INVALID";
  return (
    <div className="overflow-x-auto scroll-thin">
      <ol className="flex min-w-[860px] items-center gap-1 px-5 py-4">
        {JOURNEY.map((s, i) => (
          <li key={s} className="flex flex-1 flex-col items-center gap-1.5 text-center">
            <div className="flex w-full items-center">
              <span className={cx("h-0.5 flex-1", i === 0 ? "bg-transparent" : i <= idx && !lost ? "bg-indigo-500" : "bg-slate-200")} />
              <span className={cx("flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold", i < idx && !lost ? "bg-indigo-500 text-white" : i === idx && !lost ? "bg-indigo-600 text-white ring-4 ring-indigo-100" : "bg-slate-100 text-slate-400")}>{i < idx && !lost ? "✓" : i + 1}</span>
              <span className={cx("h-0.5 flex-1", i === JOURNEY.length - 1 ? "bg-transparent" : i < idx && !lost ? "bg-indigo-500" : "bg-slate-200")} />
            </div>
            <span className={cx("text-[10px] font-semibold leading-tight", i === idx ? "text-indigo-700" : "text-slate-400")}>{STATUS_MAP[s].short}</span>
          </li>
        ))}
      </ol>
      {lost && <p className="px-5 pb-3 text-xs font-semibold text-rose-600">This lead is marked {STATUS_MAP[status].label.toLowerCase()}.</p>}
    </div>
  );
}

const Info = ({ label, children }) => <div><dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</dt><dd className="mt-0.5 text-sm text-slate-800">{children || "—"}</dd></div>;

function Timeline({ leadId, refreshKey }) {
  const { data, loading, error, reload } = useApi(`/leads/${leadId}/activities`, { _r: refreshKey });
  if (loading && !data) return <Skeleton className="m-5 h-40" />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data?.length) return <EmptyState title="No activity yet" />;
  return (
    <ol className="relative space-y-4 px-6 py-5 before:absolute before:bottom-6 before:left-[34px] before:top-6 before:w-px before:bg-slate-200">
      {data.map((a) => (
        <li key={a.id} className="relative flex gap-3">
          <span className={cx("relative z-10 mt-0.5 h-5 w-5 shrink-0 rounded-full border-4 border-white", a.type === "STATUS_CHANGED" ? "bg-indigo-500" : a.type === "NOTE" ? "bg-amber-400" : a.type.startsWith("FOLLOWUP") ? "bg-sky-500" : "bg-slate-300")} />
          <div className="min-w-0 flex-1">
            <p className="text-sm text-slate-800">{a.description}</p>
            {a.toStatus && a.type === "STATUS_CHANGED" && <div className="mt-1 flex items-center gap-1.5">{a.fromStatus && <LeadStatusBadge status={a.fromStatus} />}<span className="text-slate-400">→</span><LeadStatusBadge status={a.toStatus} /></div>}
            <p className="mt-0.5 text-xs text-slate-400">{a.user?.name ?? "System"} · {fmtDateTime(a.createdAt)}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function DocumentsPanel({ lead, onChange }) {
  const { can } = useAuth();
  const toast = useToast();
  const [type, setType] = useState("MEDICAL_REPORT");
  const [uploading, setUploading] = useState(false);
  const [toDelete, setToDelete] = useState(null);
  const [reading, setReading] = useState(null);
  const input = useRef(null);
  const readWithAi = async (d) => {
    setReading(d.id);
    try {
      const r = await api.post(`/documents/${d.id}/ai-parse`);
      toast.success(r.approvals.length ? `${r.approvals.length} suggestion(s) waiting in Automations › Approvals. Nothing is changed until someone approves.` : "Read by AI: nothing to suggest.");
      onChange();
    } catch (e) { toast.error(e); } finally { setReading(null); }
  };
  const upload = async (files) => {
    if (!files?.length) return;
    const fd = new FormData();
    [...files].forEach((f) => fd.append("files", f));
    fd.append("type", type);
    fd.append("leadId", lead.id);
    setUploading(true);
    try { await api.post(`/patients/${lead.patientId}/documents`, fd); toast.success(`${files.length} file(s) uploaded.`); onChange(); }
    catch (e) { toast.error(e); } finally { setUploading(false); if (input.current) input.current.value = ""; }
  };
  return (
    <div className="p-5">
      {can("documents.write") && (
        <div className="mb-4 flex flex-wrap items-end gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4">
          <Field label="Document type" className="w-48"><Select value={type} onChange={(e) => setType(e.target.value)}>{DOCUMENT_TYPES.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}</Select></Field>
          <input ref={input} type="file" multiple className="hidden" accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.doc,.docx,.xls,.xlsx,.txt,.dcm,.zip" onChange={(e) => upload(e.target.files)} />
          <Button icon={Upload} loading={uploading} onClick={() => input.current?.click()}>Upload files</Button>
          <p className="w-full text-xs text-slate-400">PDF, images, Word, Excel, DICOM or ZIP · up to 15 MB each. Uploading medical reports moves the lead to “Reports Received”.</p>
        </div>
      )}
      {!lead.documents.length ? <EmptyState icon={FileText} title="No documents" message="Medical reports, passports and travel documents appear here." /> : (
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
          {lead.documents.map((d) => (
            <li key={d.id} className="flex items-center gap-3 px-4 py-3">
              <FileText className="h-5 w-5 text-indigo-500" />
              <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-slate-800">{d.fileName}</p><p className="text-xs text-slate-400">{DOCUMENT_TYPES.find((t) => t.key === d.type)?.label} · {fileSize(d.sizeBytes)} · {d.uploadedBy?.name ?? "—"} · {fmtDate(d.createdAt)}</p></div>
              {/^(image\/|application\/pdf)/.test(d.mimeType) && <Button size="icon-sm" variant="ghost" icon={ExternalLink} aria-label="Open" onClick={() => api.open(`/documents/${d.id}/download`).catch((e) => toast.error(e))} />}
              {can("ai.review") && /^(image\/(jpeg|png|webp|gif)|application\/pdf)/.test(d.mimeType) && <Button size="icon-sm" variant="ghost" icon={Sparkles} loading={reading === d.id} aria-label="Read with AI" title={d.aiParsedAt ? `Read with AI again (last ${fmtDate(d.aiParsedAt)})` : "Read with AI: suggests details to file, for approval"} onClick={() => readWithAi(d)} />}
              <Button size="icon-sm" variant="ghost" icon={Download} aria-label="Download" onClick={() => api.download(`/documents/${d.id}/download`, undefined, d.fileName).catch((e) => toast.error(e))} />
              {can("documents.write") && <Button size="icon-sm" variant="danger-ghost" icon={Trash2} aria-label="Delete" onClick={() => setToDelete(d)} />}
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog open={!!toDelete} danger title="Delete document?" confirmLabel="Delete" onClose={() => setToDelete(null)} message={`“${toDelete?.fileName}” will be permanently deleted.`}
        onConfirm={async () => { try { await api.del(`/documents/${toDelete.id}`); toast.success("Document deleted."); setToDelete(null); onChange(); } catch (e) { toast.error(e); } }} />
    </div>
  );
}

function PlanModal({ open, onClose, lead, plan, onSaved }) {
  const toast = useToast();
  const { hospitals = [] } = useLookups("hospitals");
  const [f, setF] = useState({});
  const [doctors, setDoctors] = useState([]);
  const [saving, setSaving] = useState(false);
  const init = () => { setF(plan ? { hospitalId: plan.hospitalId ?? "", doctorId: plan.doctorId ?? "", estimatedCostInr: plan.estimatedCostInr ?? "", durationDays: plan.durationDays ?? "", details: plan.details ?? "", status: plan.status, validUntil: plan.validUntil ? isoDate(plan.validUntil) : "" } : { hospitalId: "", doctorId: "", estimatedCostInr: lead.estimatedValueInr ?? "", durationDays: "", details: "", status: "DRAFT", validUntil: "" }); };
  const loadDoctors = (hid) => hid ? api.get("/doctors", { hospitalId: hid, pageSize: 100 }).then((r) => setDoctors(r.data)).catch(() => setDoctors([])) : setDoctors([]);
  const set = (k) => (e) => { setF((s) => ({ ...s, [k]: e.target.value })); if (k === "hospitalId") { setF((s) => ({ ...s, doctorId: "" })); loadDoctors(e.target.value); } };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { init(); if (plan?.hospitalId) loadDoctors(plan.hospitalId); }, []);
  const save = async () => {
    setSaving(true);
    try {
      const body = { ...f, hospitalId: f.hospitalId || null, doctorId: f.doctorId || null, validUntil: f.validUntil || null };
      plan ? await api.patch(`/treatment-plans/${plan.id}`, body) : await api.post(`/leads/${lead.id}/treatment-plans`, body);
      toast.success("Treatment plan saved."); onSaved();
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title={plan ? "Update treatment plan" : "New treatment plan"} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Save plan</Button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Hospital"><Select value={f.hospitalId ?? ""} onChange={set("hospitalId")}><option value="">Select</option>{hospitals.map((h) => <option key={h.id} value={h.id}>{h.name} · {h.city}</option>)}</Select></Field>
        <Field label="Doctor"><Select value={f.doctorId ?? ""} onChange={set("doctorId")} disabled={!f.hospitalId}><option value="">Select</option>{doctors.map((d) => <option key={d.id} value={d.id}>{d.name} · {d.specialization}</option>)}</Select></Field>
        <Field label="Estimated cost (₹)"><Input type="number" value={f.estimatedCostInr ?? ""} onChange={set("estimatedCostInr")} /></Field>
        <Field label="Duration (days)"><Input type="number" value={f.durationDays ?? ""} onChange={set("durationDays")} /></Field>
        <Field label="Valid until" hint="Leave empty to use the default from Automations › Settings"><Input type="date" value={f.validUntil ?? ""} onChange={set("validUntil")} /></Field>
        <Field label="Status"><Select value={f.status ?? "DRAFT"} onChange={set("status")}>{["DRAFT", "SHARED", "ACCEPTED", "REJECTED"].map((s) => <option key={s} value={s}>{s.charAt(0) + s.slice(1).toLowerCase()}</option>)}</Select></Field>
        <Field label="Plan details" className="col-span-2"><Textarea value={f.details ?? ""} onChange={set("details")} placeholder="Procedure, inclusions, hospital stay, follow-up care…" /></Field>
      </div>
    </Modal>
  );
}

/** Patient's read-only link to a shared plan, and whether they opened it. A new link replaces the old one. */
function PlanLink({ plan, canEdit }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const copy = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/treatment-plans/${plan.id}/public-link`);
      const url = `${window.location.origin}${r.path}`;
      try { await navigator.clipboard.writeText(url); toast.success("Patient link copied. Any older link no longer works."); } catch { window.prompt("Copy the patient link:", url); }
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3 text-xs text-slate-500">
      <span className="flex items-center gap-1"><Eye className="h-3.5 w-3.5" />{plan.viewCount ? `Opened ${plan.viewCount}× · first ${fmtDateTime(plan.firstViewedAt)}${plan.viewCount > 1 ? ` · last ${timeAgo(plan.lastViewedAt)}` : ""}` : plan.hasPublicLink ? "Link not opened yet" : "No patient link yet"}</span>
      {canEdit && <Button size="sm" variant="ghost" icon={Link2} loading={busy} onClick={copy}>{plan.hasPublicLink ? "New patient link" : "Copy patient link"}</Button>}
    </div>
  );
}

/** One click: up to three tier options (DRAFT, never shared). Prices come from code, not the AI. */
function PlanDraftModal({ open, onClose, lead, onSaved }) {
  const toast = useToast();
  const [tiers, setTiers] = useState(["STANDARD", "PREMIUM", "SUPER_SPECIALTY"]);
  const [busy, setBusy] = useState(false);
  const toggle = (t) => setTiers((x) => (x.includes(t) ? x.filter((y) => y !== t) : [...x, t]));
  const go = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/leads/${lead.id}/treatment-plans/ai-draft`, { tiers });
      toast.success(`${r.plans.length} draft plan(s) created. Review and edit before sharing.${r.note ? ` ${r.note}.` : ""}`);
      onSaved();
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Draft treatment plans with AI" subtitle={`${lead.treatment?.name ?? ""}: one draft per hospital tier. Prices come from the treatment's average cost or approved price items, never from the AI.`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" icon={Sparkles} loading={busy} disabled={!tiers.length} onClick={go}>Create drafts</Button></>}>
      <div className="space-y-2">
        {Object.entries(PLAN_TIER_LABELS).map(([k, label]) => (
          <label key={k} className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 rounded border-slate-300 text-indigo-600" checked={tiers.includes(k)} onChange={() => toggle(k)} />{label} hospital</label>
        ))}
        <p className="pt-2 text-xs text-slate-500">Hospitals are chosen from those offering this treatment, by their tier (Hospitals › edit › Tier). Plans are created as drafts and are never sent automatically.</p>
      </div>
    </Modal>
  );
}

function VisaModal({ open, onClose, lead, vil, onSaved }) {
  const toast = useToast();
  const { hospitals = [] } = useLookups("hospitals");
  const [f, setF] = useState(null);
  const [saving, setSaving] = useState(false);
  if (open && !f) setF(vil ? { hospitalId: vil.hospitalId ?? "", embassy: vil.embassy ?? "", attendantCount: vil.attendantCount, status: vil.status, notes: vil.notes ?? "" } : { hospitalId: "", embassy: "", attendantCount: 1, status: "PENDING", notes: "" });
  if (!open && f) setF(null);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const save = async () => {
    setSaving(true);
    try {
      const body = { ...f, hospitalId: f.hospitalId || null, attendantCount: Number(f.attendantCount) };
      vil ? await api.patch(`/visa-letters/${vil.id}`, body) : await api.post(`/leads/${lead.id}/visa-letters`, body);
      toast.success("Visa invitation letter saved."); onSaved();
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title={vil ? "Update visa invitation letter" : "Request visa invitation letter"} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Save</Button></>}>
      {f && <div className="grid grid-cols-2 gap-3">
        <Field label="Hospital"><Select value={f.hospitalId} onChange={set("hospitalId")}><option value="">Select</option>{hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</Select></Field>
        <Field label="Indian embassy / mission"><Input value={f.embassy} onChange={set("embassy")} placeholder="High Commission of India, Maputo" /></Field>
        <Field label="Attendants"><Input type="number" min="0" max="10" value={f.attendantCount} onChange={set("attendantCount")} /></Field>
        <Field label="Status"><Select value={f.status} onChange={set("status")}>{["PENDING", "REQUESTED", "ISSUED", "SHARED", "REJECTED"].map((s) => <option key={s} value={s}>{s.charAt(0) + s.slice(1).toLowerCase()}</option>)}</Select></Field>
        <Field label="Notes" className="col-span-2"><Textarea value={f.notes} onChange={set("notes")} /></Field>
      </div>}
    </Modal>
  );
}

export default function LeadDetailPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const { channels } = useRealtime();
  const startConversation = useStartConversation();
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState(searchParams.get("tab") || "timeline");
  const [modal, setModal] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const { data: lead, loading, error, reload } = useApi(`/leads/${id}`, { _r: refreshKey });
  const refresh = () => { setModal(null); setRefreshKey((k) => k + 1); };
  useRealtimeEvent(["lead:updated", "lead:status", "lead:assigned"], (p) => p.id === id && setRefreshKey((k) => k + 1));
  const connected = (c) => channels.find((x) => x.channel === c)?.status === "CONNECTED";

  if (loading && !lead) return <div className="space-y-4"><Skeleton className="h-24" /><Skeleton className="h-96" /></div>;
  if (error) return <Card><ErrorState error={error} onRetry={reload} /></Card>;
  if (!lead) return null;
  const p = lead.patient;
  const pendingFu = lead.followUps.filter((f) => f.status === "PENDING");

  return (
    <div>
      <button onClick={() => navigate(-1)} className="mb-3 inline-flex items-center gap-1.5 text-sm font-semibold text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />Back</button>
      <Card>
        <div className="flex flex-col gap-4 p-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-4">
            <Avatar name={p.fullName} className="h-14 w-14 text-base" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-extrabold text-slate-900">{p.fullName}</h1>
                <LeadStatusBadge status={lead.status} long />
                <PriorityBadge priority={lead.priority} />
                <TierBadge tier={lead.leadTier} score={lead.leadScore} />
                {lead.isDemo && <Badge tone="amber">Demo record</Badge>}
                {lead.sensitiveCase && <Badge tone="rose"><ShieldAlert className="mr-1 inline h-3 w-3" />Sensitive case</Badge>}
              </div>
              <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-500">
                <span>{lead.code} · {p.code}</span>
                <span className="flex items-center gap-1"><ChannelIcon channel={lead.channel} />{lead.source?.name ?? CHANNELS[lead.channel]?.label}</span>
                <span>Created {fmtDateTime(lead.createdAt)}</span>
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" icon={MessageCircle} disabled={!connected("WHATSAPP") || !p.phone} title={connected("WHATSAPP") ? "" : "WhatsApp is not connected"} onClick={() => startConversation(lead, "WHATSAPP")}>WhatsApp</Button>
            {connected("GMAIL") ? <Button size="sm" icon={Mail} disabled={!p.email} onClick={() => startConversation(lead, "GMAIL")}>Email</Button> : <a href={p.email ? `mailto:${p.email}` : undefined}><Button size="sm" icon={Mail} disabled={!p.email}>Email</Button></a>}
            <a href={p.phone ? `tel:${p.phone}` : undefined}><Button size="sm" icon={Phone} disabled={!p.phone}>Call</Button></a>
            {can("leads.update") && <Button size="sm" variant="solid" icon={ArrowDownUp} onClick={() => setModal("status")}>Update status</Button>}
            {can("leads.update") && <Button size="sm" icon={Edit3} onClick={() => setModal("edit")}>Edit</Button>}
            {can("leads.assign") && <Button size="sm" icon={UserPlus} onClick={() => setModal("assign")}>Assign</Button>}
            {can("leads.delete") && <Button size="sm" variant="danger-ghost" icon={Trash2} onClick={() => setModal("delete")} aria-label="Delete" />}
          </div>
        </div>
        <div className="border-t border-slate-100"><Journey status={lead.status} /></div>
      </Card>

      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-[360px_minmax(0,1fr)]">
        <div className="space-y-5">
          <Card>
            <CardHeader title="Patient details" actions={can("patients.read") && <span className="text-xs text-slate-400">{lead.otherLeads.length ? `${lead.otherLeads.length} other lead(s)` : ""}</span>} />
            <dl className="grid grid-cols-2 gap-4 p-5">
              <Info label="Phone">{p.phone}</Info><Info label="Email"><span className="break-all">{p.email}</span></Info>
              <Info label="Country">{p.country}</Info><Info label="City">{p.city}</Info>
              <Info label="Gender">{p.gender ? p.gender.charAt(0) + p.gender.slice(1).toLowerCase() : null}</Info><Info label="Date of birth">{p.dateOfBirth ? fmtDate(p.dateOfBirth) : null}</Info>
              <Info label="Passport">{p.passportNumber ? `•••• ${p.passportNumber.slice(-3)}` : null}</Info><Info label="Language">{p.preferredLanguage}</Info>
            </dl>
            {lead.otherLeads.length > 0 && <div className="border-t border-slate-100 px-5 py-3 text-sm">{lead.otherLeads.map((o) => <Link key={o.id} to={`/leads/${o.id}`} className="mr-2 inline-flex items-center gap-1.5 text-indigo-600">{o.code}<LeadStatusBadge status={o.status} /></Link>)}</div>}
          </Card>
          {can("ai.read") && <LeadAiPanel leadId={lead.id} patientId={lead.patientId} />}
          <LeadInsightCard lead={lead} onChanged={() => setRefreshKey((k) => k + 1)} />
          <LeadAutomationsPanel leadId={lead.id} onChanged={() => setRefreshKey((k) => k + 1)} />
          <Card>
            <CardHeader title="Enquiry" />
            <dl className="grid grid-cols-2 gap-4 p-5">
              <Info label="Treatment">{lead.treatment?.name}</Info><Info label="Primary hospital">{lead.hospital?.name}</Info>
              {lead.hospital?.city && <Info label="Hospital city">{lead.hospital.city}</Info>}<Info label="Category">{lead.treatment?.category}</Info>
              <Info label="Lead owner">{lead.owner?.name ?? "Unassigned"}</Info><Info label="Campaign">{lead.campaign?.name}</Info>
              <Info label="Estimated value">{lead.estimatedValueInr ? fmtInr(lead.estimatedValueInr, { compact: false }) : null}</Info><Info label="First response">{lead.firstResponseAt ? timeAgo(lead.firstResponseAt) : "Not yet"}</Info>
              <div className="col-span-2"><Info label="Details"><span className="whitespace-pre-wrap">{lead.enquiry}</span></Info></div>
              {lead.notes && <div className="col-span-2"><Info label="Notes"><span className="whitespace-pre-wrap">{lead.notes}</span></Info></div>}
              {lead.lostReason && <div className="col-span-2"><Info label="Drop reason"><span className="text-rose-600">{lead.lostReason}</span></Info></div>}
            </dl>
          </Card>
          <Card>
            <CardHeader title="Next follow-ups" actions={can("followups.manage") && <Button size="sm" icon={Plus} onClick={() => setModal("followup")}>Schedule</Button>} />
            <div className="space-y-2 p-5">
              {!pendingFu.length && <p className="text-sm text-slate-500">No pending follow-ups.</p>}
              {pendingFu.map((f) => {
                const overdue = new Date(f.dueAt) < new Date();
                return (
                  <div key={f.id} className={cx("rounded-xl border p-3", overdue ? "border-rose-200 bg-rose-50/50" : "border-slate-200")}>
                    <div className="flex items-center justify-between gap-2">
                      <p className={cx("flex items-center gap-1.5 text-sm font-semibold", overdue ? "text-rose-700" : "text-slate-800")}><Clock className="h-3.5 w-3.5" />{fmtDateTime(f.dueAt)}</p>
                      <span className="flex gap-1">{f.autoSend && <Badge tone={f.autoSendError ? "rose" : "violet"}>Auto message{f.autoSendError ? " · failed" : ""}</Badge>}<Badge tone="sky">{FOLLOWUP_TYPES.find((t) => t.key === f.type)?.label}</Badge></span>
                    </div>
                    {f.autoSend && f.message && <p className="mt-1 text-xs italic text-slate-600">“{f.message}”</p>}
                    {f.attachments?.length > 0 && <p className="mt-1 truncate text-xs text-slate-500">📎 {f.attachments.map((a) => a.name ?? "Attached file").join(", ")}</p>}
                    {f.autoSendError && <p className="mt-1 text-xs text-rose-600">Not sent: {f.autoSendError}</p>}
                    {f.notes && <p className="mt-1 text-xs text-slate-600">{f.notes}</p>}
                    <div className="mt-2 flex items-center justify-between text-xs text-slate-400">
                      <span>{f.assignedTo?.name ?? "Unassigned"}</span>
                      {can("followups.manage") && <span className="flex gap-1"><Button size="sm" variant="ghost" onClick={() => setModal({ type: "reschedule", fu: f })}>{f.autoSend ? "Edit" : "Reschedule"}</Button><Button size="sm" variant="success" icon={CheckCircle2} onClick={() => setModal({ type: "complete", fu: { ...f, lead } })}>Done</Button></span>}
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>

        <Card className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3">
            <Tabs value={tab} onChange={setTab} tabs={[
              { key: "timeline", label: "Timeline" }, { key: "documents", label: "Documents", count: lead.documents.length },
              { key: "plans", label: "Treatment Plans", count: lead.treatmentPlans.length }, { key: "visa", label: "Visa Letters", count: lead.visaLetters.length },
              { key: "arrival", label: "Arrival" }, { key: "hospital", label: "Hospital requests" },
              ...(can("accounts.read") ? [{ key: "payments", label: "Payments" }] : []),
              { key: "followups", label: "Follow-up history", count: lead.followUps.length }, { key: "chats", label: "Conversations", count: lead.conversations.length },
            ]} />
            <Button size="sm" icon={StickyNote} onClick={() => setModal("note")}>Add note</Button>
          </div>
          {tab === "timeline" && <Timeline leadId={lead.id} refreshKey={refreshKey} />}
          {tab === "documents" && <DocumentsPanel lead={lead} onChange={() => setRefreshKey((k) => k + 1)} />}
          {tab === "plans" && (
            <div className="space-y-3 p-5">
              {can("leads.update") && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" icon={Plus} onClick={() => setModal({ type: "plan" })}>New treatment plan</Button>
                  {can("ai.review") && <Button size="sm" icon={Sparkles} onClick={() => setModal({ type: "planDraft" })} disabled={!lead.treatmentId} title={lead.treatmentId ? "" : "Choose the treatment on the lead first"}>Draft with AI</Button>}
                </div>
              )}
              {!lead.treatmentPlans.length ? <EmptyState icon={FileText} title="No treatment plans yet" message="Create a plan once the hospital has reviewed the medical reports." /> : lead.treatmentPlans.map((tp) => (
                <div key={tp.id} className="rounded-xl border border-slate-200 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="flex flex-wrap items-center gap-2 font-semibold text-slate-800">{tp.hospital?.name ?? "Hospital not set"}{tp.doctor && <span className="font-normal text-slate-500"> · {tp.doctor.name}</span>}{tp.tier && <Badge tone="indigo">{PLAN_TIER_LABELS[tp.tier] ?? tp.tier}</Badge>}{tp.aiGenerated && <Badge tone="violet">AI draft</Badge>}</p>
                    <div className="flex items-center gap-2"><Badge tone={{ DRAFT: "slate", SHARED: "blue", ACCEPTED: "emerald", REJECTED: "rose" }[tp.status]}>{tp.status.toLowerCase()}</Badge>{can("leads.update") && <Button size="sm" variant="ghost" icon={Edit3} onClick={() => setModal({ type: "plan", plan: tp })}>Edit</Button>}</div>
                  </div>
                  <p className="mt-1 text-sm text-slate-600">{tp.estimatedCostInr ? fmtInr(tp.estimatedCostInr, { compact: false }) : "Cost TBD"}{tp.durationDays ? ` · ${tp.durationDays} days` : ""}{tp.sharedAt ? ` · shared ${fmtDate(tp.sharedAt)}` : ""}{tp.validUntil ? ` · valid until ${fmtDate(tp.validUntil)}` : ""}</p>
                  {tp.costBreakdown?.note && <p className="mt-0.5 text-xs text-slate-400">Price: {tp.costBreakdown.note}</p>}
                  {tp.details && <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700">{tp.details}</p>}
                  {tp.status !== "DRAFT" && <PlanLink plan={tp} canEdit={can("leads.update")} />}
                </div>
              ))}
            </div>
          )}
          {tab === "visa" && (
            <div className="space-y-3 p-5">
              {can("leads.update") && <Button size="sm" icon={Plus} onClick={() => setModal({ type: "visa" })}>Request visa letter</Button>}
              {!lead.visaLetters.length ? <EmptyState icon={FileText} title="No visa invitation letters" /> : lead.visaLetters.map((v) => (
                <div key={v.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-4">
                  <div><p className="font-semibold text-slate-800">{v.hospital?.name ?? "Hospital not set"}</p><p className="text-sm text-slate-500">{v.embassy ?? "Embassy not set"} · {v.attendantCount} attendant(s){v.issuedAt ? ` · issued ${fmtDate(v.issuedAt)}` : ""}{v.sharedAt ? ` · shared ${fmtDate(v.sharedAt)}` : ""}</p></div>
                  <div className="flex items-center gap-2"><Badge tone={{ PENDING: "slate", REQUESTED: "amber", ISSUED: "blue", SHARED: "emerald", REJECTED: "rose" }[v.status]}>{v.status.toLowerCase()}</Badge>{can("leads.update") && <Button size="sm" variant="ghost" icon={Edit3} onClick={() => setModal({ type: "visa", vil: v })}>Edit</Button>}</div>
                </div>
              ))}
            </div>
          )}
          {tab === "arrival" && (
            <div className="p-5">
              {lead.arrival ? (
                <div className="rounded-xl border border-slate-200 p-4">
                  <div className="flex items-center justify-between"><p className="flex items-center gap-2 font-semibold text-slate-800"><Plane className="h-4 w-4 text-indigo-500" />{fmtDate(lead.arrival.expectedArrivalDate)}</p><ArrivalStatusBadge status={lead.arrival.status} /></div>
                  <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <Info label="Hospital">{lead.arrival.hospital?.name}</Info><Info label="Coordinator">{lead.arrival.coordinator?.name}</Info><Info label="Flight">{lead.arrival.flightDetails}</Info>
                    <Info label="Accommodation">{lead.arrival.accommodation}</Info><Info label="Treatment progress">{lead.arrival.treatmentProgress}%</Info><Info label="Departure">{lead.arrival.departureDate ? fmtDate(lead.arrival.departureDate) : null}</Info>
                  </dl>
                  <Link to="/arrivals" className="mt-3 inline-block text-sm font-semibold text-indigo-600">Manage in Patient Arrivals →</Link>
                </div>
              ) : (
                <EmptyState icon={Plane} title="No arrival planned" message="Plan the arrival once the visa is issued." action={can("arrivals.write") && <Button variant="solid" onClick={() => setModal("arrival")}>Plan arrival</Button>} />
              )}
            </div>
          )}
          {tab === "hospital" && <HospitalRequestsPanel lead={lead} canEdit={can("leads.update")} />}
          {tab === "payments" && can("accounts.read") && <LeadAccountsPanel lead={lead} canManage={can("accounts.manage")} />}
          {tab === "followups" && (
            <ul className="divide-y divide-slate-100">
              {!lead.followUps.length && <EmptyState icon={CalendarClock} title="No follow-ups" />}
              {lead.followUps.map((f) => (
                <li key={f.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
                  <Badge tone={{ PENDING: "amber", COMPLETED: "emerald", CANCELLED: "gray" }[f.status]}>{f.status.toLowerCase()}</Badge>
                  <span className="font-semibold text-slate-800">{fmtDateTime(f.dueAt)}</span>
                  <span className="text-slate-500">{FOLLOWUP_TYPES.find((t) => t.key === f.type)?.label} · {f.assignedTo?.name ?? "Unassigned"}</span>
                  {f.rescheduleCount > 0 && <span className="text-xs text-slate-400">rescheduled {f.rescheduleCount}×</span>}
                  {f.autoSentAt && <Badge tone="emerald">auto message sent</Badge>}
                  {f.autoSend && !f.autoSentAt && f.status === "PENDING" && <Badge tone={f.autoSendError ? "rose" : "violet"}>auto message {f.autoSendError ? "failed" : "scheduled"}</Badge>}
                  {(f.outcome || f.notes) && <span className="w-full text-slate-600">{f.outcome ?? f.notes}</span>}
                </li>
              ))}
            </ul>
          )}
          {tab === "chats" && (
            <div className="space-y-2 p-5">
              {!lead.conversations.length && <EmptyState title="No conversations linked" message="Messages from this patient on any connected channel are linked automatically." />}
              {lead.conversations.map((c) => (
                <Link key={c.id} to={`/inbox?c=${c.id}`} className="flex items-center gap-3 rounded-xl border border-slate-200 p-3 hover:bg-slate-50">
                  <ChannelIcon channel={c.channel} className="h-5 w-5" />
                  <span className="min-w-0 flex-1 truncate text-sm text-slate-700">{c.lastMessagePreview}</span>
                  <span className="text-xs text-slate-400">{timeAgo(c.lastMessageAt)}</span>
                </Link>
              ))}
            </div>
          )}
        </Card>
      </div>

      <LeadFormModal open={modal === "edit"} lead={lead} onClose={() => setModal(null)} onSaved={refresh} />
      <StatusModal open={modal === "status"} lead={lead} onClose={() => setModal(null)} onSaved={refresh} />
      <AssignModal open={modal === "assign"} lead={lead} onClose={() => setModal(null)} onSaved={refresh} />
      <NoteModal open={modal === "note"} lead={lead} onClose={() => setModal(null)} onSaved={() => { setTab("timeline"); refresh(); }} />
      <FollowUpModal open={modal === "followup" || modal?.type === "reschedule"} lead={lead} followUp={modal?.fu && modal.type === "reschedule" ? modal.fu : undefined} onClose={() => setModal(null)} onSaved={refresh} />
      <CompleteFollowUpModal open={modal?.type === "complete"} followUp={modal?.fu} onClose={() => setModal(null)} onSaved={refresh} />
      {modal?.type === "plan" && <PlanModal open lead={lead} plan={modal.plan} onClose={() => setModal(null)} onSaved={refresh} />}
      {modal?.type === "planDraft" && <PlanDraftModal open lead={lead} onClose={() => setModal(null)} onSaved={() => { refresh(); setTab("plans"); }} />}
      <VisaModal open={modal?.type === "visa"} lead={lead} vil={modal?.vil} onClose={() => setModal(null)} onSaved={refresh} />
      <ArrivalQuickModal open={modal === "arrival"} lead={lead} onClose={() => setModal(null)} onSaved={refresh} />
      <ConfirmDialog open={modal === "delete"} danger title="Delete lead?" confirmLabel="Delete lead" onClose={() => setModal(null)}
        message={<>Delete <b>{p.fullName}</b> ({lead.code})? Pending follow-ups will be cancelled. This is recorded in the audit log.</>}
        onConfirm={async () => { try { await api.del(`/leads/${lead.id}`); toast.success("Lead deleted."); navigate("/leads"); } catch (e) { toast.error(e); } }} />
    </div>
  );
}

function ArrivalQuickModal({ open, onClose, lead, onSaved }) {
  const toast = useToast();
  const { hospitals = [], users = [] } = useLookups("hospitals", "users");
  const [f, setF] = useState(() => ({ expectedArrivalDate: isoDate(new Date(Date.now() + 14 * 86400000)), hospitalId: "", coordinatorId: "", flightDetails: "" }));
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const save = async () => {
    setSaving(true);
    try { await api.post("/arrivals", { leadId: lead.id, ...f, hospitalId: f.hospitalId || null, coordinatorId: f.coordinatorId || null }); toast.success("Arrival planned."); onSaved(); }
    catch (e) { toast.error(e); } finally { setSaving(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Plan patient arrival" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Save</Button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Expected arrival" required><Input type="date" value={f.expectedArrivalDate} onChange={set("expectedArrivalDate")} /></Field>
        <Field label="Hospital"><Select value={f.hospitalId} onChange={set("hospitalId")}><option value="">Select</option>{hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</Select></Field>
        <Field label="Coordinator"><Select value={f.coordinatorId} onChange={set("coordinatorId")}><option value="">Select</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
        <Field label="Flight details"><Input value={f.flightDetails} onChange={set("flightDetails")} placeholder="ET 688 · 14:20" /></Field>
      </div>
    </Modal>
  );
}
