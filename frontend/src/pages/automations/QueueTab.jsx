import { useState } from "react";
import { Link } from "react-router-dom";
import { Ban, Play } from "lucide-react";
import { Button, Card, ConfirmDialog, EmptyState, ErrorState, Pagination, Skeleton, Tabs } from "../../components/ui";
import { useAuth } from "../../contexts/AuthContext";
import { useRealtimeEvent } from "../../contexts/RealtimeContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { fmtDateTime, timeAgo } from "../../utils/format";
import { jobLabel } from "./labels";
import { JobStatusBadge } from "./shared";

/** Shows when a job runs in the patient's own time zone too, so staff can see it lands at a sensible hour. */
function patientTime(date, tz) {
  if (!tz) return null;
  try { return new Date(date).toLocaleString("en-GB", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit" }); } catch { return null; }
}

export default function QueueTab() {
  const { can } = useAuth();
  const toast = useToast();
  const [status, setStatus] = useState("QUEUED");
  const [page, setPage] = useState(1);
  const [cancelling, setCancelling] = useState(null);
  const { data, meta, loading, error, reload } = useApi("/automations/queue", { status, page, pageSize: 25 });
  useRealtimeEvent(["automation:queue", "automation:run"], reload, { debounce: 2000 });
  const manage = can("automation.manage");

  const runNow = async (j) => {
    try { const r = await api.post(`/automations/queue/${j.id}/run-now`); toast.success(r.note ?? "Queued to run now."); reload(); } catch (e) { toast.error(e); }
  };
  const cancel = async () => {
    try { await api.post(`/automations/queue/${cancelling.id}/cancel`); toast.success("Cancelled."); setCancelling(null); reload(); } catch (e) { toast.error(e); }
  };

  return (
    <Card>
      <div className="border-b border-slate-100 p-4">
        <Tabs value={status} onChange={(s) => { setStatus(s); setPage(1); }} tabs={[
          { key: "QUEUED", label: "Waiting" }, { key: "NEEDS_REVIEW", label: "Needs review" }, { key: "FAILED", label: "Failed" }, { key: "CANCELLED", label: "Cancelled" }, { key: "SUCCEEDED", label: "Finished" },
        ]} />
      </div>
      {loading && !data && <Skeleton className="m-4 h-64" />}
      {error && <ErrorState error={error} onRetry={reload} />}
      {data && !data.length && <EmptyState title={status === "QUEUED" ? "Nothing waiting" : "Nothing here"} message={status === "QUEUED" ? "Upcoming follow-ups, reminders and greetings appear here before they run." : undefined} />}
      {data?.length > 0 && (
        <ul className="divide-y divide-slate-100">
          {data.map((j) => {
            const local = patientTime(j.runAt, j.lead?.patient?.timezone);
            return (
              <li key={j.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <JobStatusBadge status={j.status} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-slate-800">{jobLabel(j.type)}</p>
                  <p className="text-xs text-slate-500">
                    {j.lead ? <Link className="text-indigo-600" to={`/leads/${j.lead.id}`}>{j.lead.patient.fullName} · {j.lead.code}</Link> : j.entityType}
                    {" · "}{j.status === "QUEUED" ? `runs ${fmtDateTime(j.runAt)}${local ? ` (patient time ${local})` : ""}` : `updated ${timeAgo(j.completedAt ?? j.runAt)}`}
                    {j.attempts > 0 && ` · attempt ${j.attempts}/${j.maxAttempts}`}
                  </p>
                  {(j.cancelReason || j.lastError) && <p className="mt-0.5 text-xs text-amber-700">{j.cancelReason || j.lastError}</p>}
                </div>
                {manage && j.status === "QUEUED" && (
                  <div className="flex gap-1">
                    <Button size="sm" icon={Play} onClick={() => runNow(j)}>Run now</Button>
                    <Button size="sm" variant="ghost" icon={Ban} onClick={() => setCancelling(j)}>Cancel</Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="p-3"><Pagination meta={meta} onPage={setPage} label="jobs" /></div>
      <ConfirmDialog open={!!cancelling} onClose={() => setCancelling(null)} onConfirm={cancel} danger title="Cancel this automation?" message={cancelling ? `${jobLabel(cancelling.type)}${cancelling.lead ? ` for ${cancelling.lead.patient.fullName}` : ""} will not run.` : ""} confirmLabel="Cancel it" />
    </Card>
  );
}
