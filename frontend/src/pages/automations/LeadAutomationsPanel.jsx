import { useState } from "react";
import { Link } from "react-router-dom";
import { ShieldAlert, Star, Workflow } from "lucide-react";
import { Badge, Button, Card, CardHeader, ConfirmDialog, Field, Input, Skeleton } from "../../components/ui";
import { useAuth } from "../../contexts/AuthContext";
import { useRealtimeEvent } from "../../contexts/RealtimeContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { fmtDateTime, timeAgo } from "../../utils/format";
import { RunDetail } from "./RunsTab";
import { jobLabel } from "./labels";
import { RunStatusBadge } from "./shared";

/** Lead page: what automation will do next for this lead, what it did, and the sensitive-case switch. */
export default function LeadAutomationsPanel({ leadId, onChanged }) {
  const { can } = useAuth();
  const toast = useToast();
  const { data, loading, reload } = useApi(`/leads/${leadId}/automations`);
  const { data: feedback } = useApi(`/leads/${leadId}/feedback`);
  const [confirm, setConfirm] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(null);
  useRealtimeEvent(["automation:run", "automation:queue"], (p) => (!p?.leadId || p.leadId === leadId) && reload(), { debounce: 1500 });

  const setSensitive = async (value) => {
    setBusy(true);
    try {
      await api.patch(`/leads/${leadId}/sensitive-case`, value ? { sensitiveCase: true, ...(reason.trim() ? { reason: reason.trim() } : {}) } : { sensitiveCase: false });
      toast.success(value ? "Marked as a sensitive case." : "Sensitive case flag removed.");
      setConfirm(false); setReason(""); reload(); onChanged?.();
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };

  if (loading && !data) return <Skeleton className="h-40" />;
  if (!data) return null;
  return (
    <Card>
      <CardHeader title="Automations" actions={can("automation.read") && <Link to="/automations?tab=runs" className="text-xs font-semibold text-indigo-600">All activity</Link>} />
      <div className="space-y-4 px-5 pb-5">
        <div className={`flex items-start gap-3 rounded-xl border p-3 ${data.sensitiveCase ? "border-rose-200 bg-rose-50/60" : "border-slate-200"}`}>
          <ShieldAlert className={`mt-0.5 h-4 w-4 ${data.sensitiveCase ? "text-rose-600" : "text-slate-400"}`} />
          <div className="min-w-0 flex-1 text-xs">
            <p className="font-semibold text-slate-800">{data.sensitiveCase ? "Sensitive case" : "Not marked sensitive"}</p>
            <p className="text-slate-500">{data.sensitiveCase ? "Feedback requests, greetings and marketing messages are stopped. Care and payment messages continue." : "Mark after a complaint or a difficult outcome to stop feedback, greetings and marketing."}</p>
          </div>
          {can("leads.update") && (data.sensitiveCase
            ? <Button size="sm" variant="ghost" loading={busy} onClick={() => setSensitive(false)}>Remove</Button>
            : <Button size="sm" onClick={() => setConfirm(true)}>Mark</Button>)}
        </div>

        <div>
          <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-slate-400">Coming up</p>
          {!data.queued.length && <p className="text-sm text-slate-500">Nothing scheduled.</p>}
          <ul className="space-y-1.5">
            {data.queued.map((j) => (
              <li key={j.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="flex items-center gap-2 text-slate-700"><Workflow className="h-3.5 w-3.5 text-indigo-500" />{jobLabel(j.type)}</span>
                <span className="text-xs text-slate-500" title={j.lastError ?? undefined}>{fmtDateTime(j.runAt)}{j.lastError && <Badge tone="amber" className="ml-1">postponed</Badge>}</span>
              </li>
            ))}
          </ul>
        </div>

        {data.approvals.length > 0 && (
          <p className="rounded-lg bg-violet-50 p-2 text-xs text-violet-800">{data.approvals.length} item(s) waiting for approval. {can("automation.approve") && <Link className="font-semibold underline" to="/automations?tab=approvals">Review</Link>}</p>
        )}

        {feedback?.length > 0 && (
          <div>
            <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-slate-400">Patient feedback</p>
            <ul className="space-y-1.5">
              {feedback.map((f) => (
                <li key={f.id} className="text-sm">
                  {f.status === "SUBMITTED" ? (
                    <span className="flex items-center gap-1.5">
                      <span className="flex" aria-label={`${f.rating} of 5 stars`}>{[1, 2, 3, 4, 5].map((n) => <Star key={n} className={`h-3.5 w-3.5 ${n <= f.rating ? "fill-amber-400 text-amber-400" : "text-slate-300"}`} />)}</span>
                      <span className="text-xs text-slate-500">{timeAgo(f.submittedAt)}</span>
                      {f.escalatedAt && <Badge tone="rose">escalated</Badge>}
                    </span>
                  ) : <span className="text-xs text-slate-500">Feedback requested {timeAgo(f.sentAt)} · {f.status === "EXPIRED" ? "expired" : "no answer yet"}</span>}
                  {f.comment && <p className="mt-0.5 text-xs italic text-slate-600">“{f.comment}”</p>}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-slate-400">Recent</p>
          {!data.runs.length && <p className="text-sm text-slate-500">No automated actions yet.</p>}
          <ul className="space-y-1">
            {data.runs.slice(0, 8).map((r) => (
              <li key={r.id}>
                <button type="button" className="flex w-full items-center gap-2 rounded-lg px-1 py-1 text-left hover:bg-slate-50" onClick={() => setOpen(r)}>
                  <RunStatusBadge status={r.status} />
                  <span className="min-w-0 flex-1 truncate text-xs text-slate-700">{r.summary}</span>
                  <span className="text-[11px] text-slate-400">{timeAgo(r.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} onConfirm={() => setSensitive(true)} loading={busy} title="Mark as a sensitive case?" confirmLabel="Mark sensitive"
        message="Feedback requests, review invites, greetings and marketing messages stop for this patient. Care, visit and payment messages continue.">
        <Field className="mt-3" label="Reason (optional, kept in the timeline)"><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>
      </ConfirmDialog>
      <RunDetail run={open} onClose={() => setOpen(null)} onRetried={reload} />
    </Card>
  );
}
