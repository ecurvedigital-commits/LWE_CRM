import { useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, CalendarCheck, CalendarClock, CalendarDays, CheckCircle2, Clock, Plus, Search, Send, XCircle } from "lucide-react";
import { Badge, Button, Card, ConfirmDialog, cx, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Pagination, Select, Skeleton, StatCard } from "../../components/ui";
import { LeadStatusBadge } from "../../components/StatusBadge";
import { AUTO_SEND_CHANNELS, FOLLOWUP_TYPES } from "../../constants/crm";
import { useAuth } from "../../contexts/AuthContext";
import { useRealtimeEvent } from "../../contexts/RealtimeContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi, useDebounce } from "../../hooks/useApi";
import { useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";
import { fmtDateTime, timeAgo } from "../../utils/format";
import { CompleteFollowUpModal, FollowUpModal } from "../leads/LeadActions";

/** Search-as-you-type lead picker used to schedule a follow-up from scratch. */
export function LeadPickerModal({ open, onClose, onPick, title = "Choose a lead" }) {
  const [q, setQ] = useState("");
  const search = useDebounce(q, 300);
  const { data, loading } = useApi("/leads", { search, pageSize: 8, sortBy: "lastActivityAt" }, { enabled: open });
  return (
    <Modal open={open} onClose={onClose} title={title} size="sm">
      <Input icon={Search} autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, phone, email or lead ID" />
      <div className="mt-3 max-h-80 divide-y divide-slate-100 overflow-y-auto">
        {loading && !data ? <Skeleton className="h-32" /> : !data?.length ? <p className="py-6 text-center text-sm text-slate-500">No leads found.</p> : data.map((l) => (
          <button key={l.id} onClick={() => onPick(l)} className="flex w-full items-center gap-3 px-2 py-2.5 text-left hover:bg-slate-50">
            <span className="min-w-0 flex-1"><b className="block truncate text-sm text-slate-800">{l.patient.fullName}</b><span className="text-xs text-slate-500">{l.code} · {l.patient.country ?? "—"}</span></span>
            <LeadStatusBadge status={l.status} />
          </button>
        ))}
      </div>
    </Modal>
  );
}

function AutoSendBadge({ f }) {
  const channel = AUTO_SEND_CHANNELS.find((c) => c.key === f.sendChannel)?.label.split(" (")[0] ?? f.sendChannel;
  if (f.autoSentAt) return <Badge tone="emerald">Sent via {channel}</Badge>;
  if (f.status !== "PENDING") return <Badge tone="gray">Auto {channel}</Badge>;
  if (f.autoSendError) return <Badge tone="rose">Auto {channel} · failed</Badge>;
  return <Badge tone="violet">Auto {channel} · scheduled</Badge>;
}

export default function FollowUpsPage() {
  const { can } = useAuth();
  const toast = useToast();
  const [bucket, setBucket] = useState("today");
  const [assigned, setAssigned] = useState(can("leads.read.all") ? "" : "me");
  const [type, setType] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [modal, setModal] = useState(null);
  const search = useDebounce(q, 300);
  const { users = [] } = useLookups("users");
  const { data: counts } = useApi("/followups/counts", { assignedToId: assigned === "me" ? "me" : undefined, _r: refresh });
  const { data, meta, loading, error, reload } = useApi("/followups", { bucket, assignedToId: assigned, type, search, page, pageSize: 25, _r: refresh });
  useRealtimeEvent(["followup:reminder", "lead:updated"], () => setRefresh((r) => r + 1));
  const [sending, setSending] = useState("");
  const done = () => { setModal(null); setRefresh((r) => r + 1); };
  const sendNow = async (f) => {
    setSending(f.id);
    try { await api.post(`/followups/${f.id}/send-now`); toast.success(`Message sent to ${f.lead.patient.fullName}.`); }
    catch (e) { toast.error(e, "Message not sent"); }
    finally { setSending(""); setRefresh((r) => r + 1); }
  };
  const pick = (b) => { setBucket(b); setPage(1); };

  return (
    <div>
      <PageHeader title="Follow-ups" subtitle="Never miss a patient: today's calls, upcoming reminders and overdue follow-ups." actions={<Button variant="primary" icon={Plus} onClick={() => setModal({ type: "pick" })}>New follow-up</Button>} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard icon={CalendarClock} tone="indigo" label="Due today" value={counts?.today ?? "—"} onClick={() => pick("today")} active={bucket === "today"} />
        <StatCard icon={CalendarDays} tone="sky" label="Upcoming" value={counts?.upcoming ?? "—"} onClick={() => pick("upcoming")} active={bucket === "upcoming"} />
        <StatCard icon={AlertTriangle} tone="rose" label="Overdue" value={counts?.overdue ?? "—"} onClick={() => pick("overdue")} active={bucket === "overdue"} />
        <StatCard icon={CalendarCheck} tone="emerald" label="Completed" value={counts?.completed ?? "—"} onClick={() => pick("completed")} active={bucket === "completed"} />
      </div>

      <Card className="mt-4">
        <div className="grid grid-cols-1 gap-3 border-b border-slate-100 p-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Show"><Select value={bucket} onChange={(e) => pick(e.target.value)}>{[["today", "Today"], ["upcoming", "Upcoming"], ["overdue", "Overdue"], ["pending", "All pending"], ["completed", "Completed"], ["cancelled", "Cancelled"], ["all", "Everything"]].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
          <Field label="Assigned to"><Select value={assigned} onChange={(e) => { setAssigned(e.target.value); setPage(1); }}>{can("leads.read.all") && <option value="">Everyone</option>}<option value="me">Me</option>{can("leads.read.all") && users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
          <Field label="Type"><Select value={type} onChange={(e) => setType(e.target.value)}><option value="">All types</option>{FOLLOWUP_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</Select></Field>
          <Field label="Search"><Input icon={Search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Patient, lead ID, notes" /></Field>
        </div>
        <div className="divide-y divide-slate-100">
          {loading && !data ? <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-16" />)}</div>
            : error ? <ErrorState error={error} onRetry={reload} />
            : !data?.length ? <EmptyState icon={CheckCircle2} title={bucket === "overdue" ? "Nothing overdue 🎉" : "No follow-ups here"} message="Schedule follow-ups from a lead, the inbox, or with “New follow-up”." />
            : data.map((f) => {
              const overdue = f.status === "PENDING" && new Date(f.dueAt) < new Date();
              return (
                <div key={f.id} className="flex flex-col gap-3 px-4 py-3.5 lg:flex-row lg:items-center">
                  <div className={cx("flex w-44 shrink-0 items-center gap-2 text-sm font-semibold", overdue ? "text-rose-600" : f.status === "COMPLETED" ? "text-emerald-700" : "text-slate-800")}>
                    <Clock className="h-4 w-4" /><span>{fmtDateTime(f.dueAt)}<span className="block text-[11px] font-normal text-slate-400">{f.status === "COMPLETED" ? `done ${timeAgo(f.completedAt)}` : timeAgo(f.dueAt).replace(" ago", overdue ? " overdue" : " ago")}</span></span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link to={`/leads/${f.lead.id}`} className="font-bold text-indigo-700 hover:underline">{f.lead.patient.fullName}</Link>
                      <span className="text-xs text-slate-400">{f.lead.code} · {f.lead.patient.country ?? "—"}</span>
                      <LeadStatusBadge status={f.lead.status} />
                      <Badge tone="sky">{FOLLOWUP_TYPES.find((t) => t.key === f.type)?.label}</Badge>
                      {f.rescheduleCount > 0 && <Badge tone="amber">Rescheduled {f.rescheduleCount}×</Badge>}
                      {f.autoSend && <AutoSendBadge f={f} />}
                    </div>
                    <p className="mt-0.5 truncate text-sm text-slate-600">{f.outcome ?? f.notes ?? (f.message ? `“${f.message}”` : "No notes")}</p>
                    {f.attachments?.length > 0 && <p className="mt-0.5 truncate text-xs text-slate-500">📎 {f.attachments.map((a) => a.name ?? "Attached file").join(", ")}</p>}
                    {f.status === "PENDING" && f.autoSendError && <p className="mt-0.5 text-xs text-rose-600">Not sent{f.autoSendAttempts ? ` (attempt ${f.autoSendAttempts})` : ""}: {f.autoSendError}</p>}
                    <p className="text-xs text-slate-400">{f.assignedTo?.name ?? "Unassigned"}{f.lead.treatment ? ` · ${f.lead.treatment.name}` : ""}{f.lead.patient.phone ? ` · ${f.lead.patient.phone}` : ""}</p>
                  </div>
                  {f.status === "PENDING" && (
                    <div className="flex shrink-0 gap-1.5">
                      {f.sendChannel && (f.message || f.attachments?.length > 0) && <Button size="sm" variant="solid" icon={Send} loading={sending === f.id} onClick={() => sendNow(f)}>Send now</Button>}
                      <Button size="sm" variant="success" icon={CheckCircle2} onClick={() => setModal({ type: "complete", fu: f })}>Complete</Button>
                      <Button size="sm" onClick={() => setModal({ type: "edit", fu: f })}>{f.autoSend ? "Edit" : "Reschedule"}</Button>
                      <Button size="sm" variant="danger-ghost" icon={XCircle} aria-label="Cancel follow-up" onClick={() => setModal({ type: "cancel", fu: f })} />
                    </div>
                  )}
                </div>
              );
            })}
        </div>
        <div className="border-t border-slate-100"><Pagination meta={meta} onPage={setPage} label="follow-ups" /></div>
      </Card>

      <LeadPickerModal open={modal?.type === "pick"} onClose={() => setModal(null)} onPick={(lead) => setModal({ type: "create", lead })} title="Schedule follow-up for…" />
      <FollowUpModal open={modal?.type === "create" || modal?.type === "edit"} lead={modal?.lead} followUp={modal?.type === "edit" ? modal.fu : undefined} onClose={() => setModal(null)} onSaved={done} />
      <CompleteFollowUpModal open={modal?.type === "complete"} followUp={modal?.fu} onClose={() => setModal(null)} onSaved={done} />
      <ConfirmDialog open={modal?.type === "cancel"} onClose={() => setModal(null)} title="Cancel follow-up?" confirmLabel="Cancel follow-up" danger
        message={`The follow-up with ${modal?.fu?.lead.patient.fullName} on ${fmtDateTime(modal?.fu?.dueAt)} will be cancelled.`}
        onConfirm={async () => { try { await api.patch(`/followups/${modal.fu.id}/cancel`); toast.success("Follow-up cancelled."); done(); } catch (e) { toast.error(e); } }} />
    </div>
  );
}
