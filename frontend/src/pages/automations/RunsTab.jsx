import { useState } from "react";
import { Link } from "react-router-dom";
import { RotateCcw } from "lucide-react";
import { Button, Card, Drawer, EmptyState, ErrorState, Input, Pagination, Select, Skeleton } from "../../components/ui";
import { useAuth } from "../../contexts/AuthContext";
import { useRealtimeEvent } from "../../contexts/RealtimeContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi, useDebounce } from "../../hooks/useApi";
import { api } from "../../services/api";
import { fmtDateTime, timeAgo } from "../../utils/format";
import { TRIGGER_LABELS, triggerLabel } from "./labels";
import { RunStatusBadge } from "./shared";

export function RunDetail({ run, onClose, onRetried }) {
  const { can } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!run) return null;
  const retry = async () => {
    setBusy(true);
    try { await api.post(`/automations/runs/${run.id}/retry`); toast.success("Queued again. Guardrails still apply."); onRetried?.(); onClose(); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <Drawer open onClose={onClose} title="Automation run">
      <div className="space-y-3 text-sm">
        <p className="flex items-center gap-2"><RunStatusBadge status={run.status} /><span className="text-slate-500">{fmtDateTime(run.createdAt)}</span></p>
        <p className="font-semibold text-slate-800">{run.summary}</p>
        {run.reasonLabel && <p className="text-slate-600">Why: {run.reasonLabel}</p>}
        {run.error && <p className="rounded-lg bg-rose-50 p-2 text-xs text-rose-700">{run.error}</p>}
        <dl className="grid grid-cols-3 gap-2 text-xs">
          <dt className="text-slate-500">Trigger</dt><dd className="col-span-2">{triggerLabel(run.trigger)}</dd>
          {run.rule && <><dt className="text-slate-500">Rule</dt><dd className="col-span-2">{run.rule.name}</dd></>}
          {run.lead && <><dt className="text-slate-500">Lead</dt><dd className="col-span-2"><Link className="text-indigo-600" to={`/leads/${run.lead.id}`}>{run.lead.patient.fullName} · {run.lead.code}</Link></dd></>}
          {run.durationMs != null && <><dt className="text-slate-500">Took</dt><dd className="col-span-2">{run.durationMs} ms</dd></>}
          {Number(run.costUsd) > 0 && <><dt className="text-slate-500">AI cost</dt><dd className="col-span-2">${Number(run.costUsd).toFixed(4)}</dd></>}
        </dl>
        {run.details && <pre className="max-h-72 overflow-auto rounded-lg bg-slate-50 p-3 text-[11px] text-slate-700">{JSON.stringify(run.details, null, 2)}</pre>}
        {can("automation.manage") && ["FAILED", "SKIPPED"].includes(run.status) && run.jobId && <Button icon={RotateCcw} loading={busy} onClick={retry}>Run again</Button>}
      </div>
    </Drawer>
  );
}

export default function RunsTab({ initial = {} }) {
  const [status, setStatus] = useState(initial.status ?? "");
  const [trigger, setTrigger] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const q = useDebounce(search);
  const { data, meta, loading, error, reload } = useApi("/automations/runs", { page, pageSize: 25, status: status || undefined, trigger: trigger || undefined, search: q || undefined });
  useRealtimeEvent(["automation:run"], () => page === 1 && reload(), { debounce: 1500 });

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-4">
        <Select className="h-9 w-44 text-sm" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All results</option><option value="SUCCESS">Done</option><option value="DRY_RUN">Dry run</option><option value="SKIPPED">Skipped</option><option value="FAILED">Failed</option><option value="PENDING_APPROVAL">Waiting for approval</option>
        </Select>
        <Select className="h-9 w-52 text-sm" value={trigger} onChange={(e) => { setTrigger(e.target.value); setPage(1); }}>
          <option value="">All triggers</option>{Object.entries(TRIGGER_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
        <Input className="h-9 max-w-xs text-sm" placeholder="Search summaries" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
      </div>
      {loading && !data && <Skeleton className="m-4 h-64" />}
      {error && <ErrorState error={error} onRetry={reload} />}
      {data && !data.length && <EmptyState title="Nothing logged yet" message="Each automated action, skip and failure appears here with the reason." />}
      {data?.length > 0 && (
        <ul className="divide-y divide-slate-100">
          {data.map((r) => (
            <li key={r.id}>
              <button type="button" className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left hover:bg-slate-50" onClick={() => setOpen(r)}>
                <RunStatusBadge status={r.status} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-slate-800">{r.summary}</span>
                  <span className="block truncate text-xs text-slate-500">{triggerLabel(r.trigger)}{r.lead ? ` · ${r.lead.patient.fullName} (${r.lead.code})` : ""}{r.reasonLabel ? ` · ${r.reasonLabel}` : ""}</span>
                </span>
                <span className="text-xs text-slate-400" title={fmtDateTime(r.createdAt)}>{timeAgo(r.createdAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="p-3"><Pagination meta={meta} onPage={setPage} label="runs" /></div>
      <RunDetail run={open} onClose={() => setOpen(null)} onRetried={reload} />
    </Card>
  );
}
