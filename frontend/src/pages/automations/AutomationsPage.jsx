import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Clock, FlaskConical, Inbox, ListChecks, PauseCircle, Settings2, ShieldCheck, Workflow, XCircle, Zap } from "lucide-react";
import { Badge, Card, CardHeader, ErrorState, PageHeader, Skeleton, StatCard, Tabs } from "../../components/ui";
import { useAuth } from "../../contexts/AuthContext";
import { useRealtimeEvent } from "../../contexts/RealtimeContext";
import { useApi } from "../../hooks/useApi";
import { timeAgo } from "../../utils/format";
import RulesTab from "./RulesTab";
import RunsTab from "./RunsTab";
import QueueTab from "./QueueTab";
import ApprovalsTab from "./ApprovalsTab";
import SettingsTab from "./SettingsTab";

const SCANNER_LABELS = { plan_expiry: "Plan expiry check", untouched: "Untouched leads check" };

function Overview({ onOpen }) {
  const { data, loading, error, reload } = useApi("/automations/overview");
  useRealtimeEvent(["automation:run", "automation:approval", "automation:queue"], reload, { debounce: 1500 });
  if (loading && !data) return <Skeleton className="h-64" />;
  if (error) return <Card><ErrorState error={error} onRetry={reload} /></Card>;
  const s = data.state;
  return (
    <div className="space-y-4">
      {(!s.enabled || s.paused || s.dryRun) && (
        <Card className="flex items-start gap-3 border-amber-200 bg-amber-50/60 p-4">
          {s.paused ? <PauseCircle className="mt-0.5 h-5 w-5 text-amber-600" /> : <FlaskConical className="mt-0.5 h-5 w-5 text-amber-600" />}
          <div className="text-sm text-amber-900">
            {s.paused && <p><b>All automation is paused.</b> Nothing is sent until it is resumed (top bar or Settings › AI Assistant).</p>}
            {!s.paused && !s.enabled && <p><b>Automations are switched off</b> in the Settings tab. Staff and AI drafts still work.</p>}
            {!s.paused && s.enabled && s.dryRun && <p><b>Dry run is on.</b> Automations run and are logged, but no message reaches patients. Turn it off in Settings › AI Assistant when you are ready.</p>}
          </div>
        </Card>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard icon={CheckCircle2} tone="emerald" label="Done today" value={data.today.success} sub={data.today.dryRun ? <span className="text-xs text-sky-600">+{data.today.dryRun} dry run</span> : null} onClick={() => onOpen("runs", { status: "SUCCESS" })} />
        <StatCard icon={XCircle} tone="slate" label="Skipped today" value={data.today.skipped} sub={data.topSkipReason ? <span className="truncate text-xs text-slate-500">mostly: {data.topSkipReason.label}</span> : null} onClick={() => onOpen("runs", { status: "SKIPPED" })} />
        <StatCard icon={AlertTriangle} tone="rose" label="Failed / needs review" value={data.today.failed + data.queue.needsReview} onClick={() => onOpen("runs", { status: "FAILED" })} />
        <StatCard icon={ShieldCheck} tone="violet" label="Waiting for approval" value={data.approvals.pending} onClick={() => onOpen("approvals")} />
        <StatCard icon={Clock} tone="sky" label="Queued" value={data.queue.queued} sub={data.queue.deferred ? <span className="text-xs text-amber-600">{data.queue.deferred} postponed</span> : null} onClick={() => onOpen("queue")} />
        <StatCard icon={Zap} tone="indigo" label="AI cost today" value={`$${data.today.aiCostUsd.toFixed(2)}`} />
      </div>
      <Card>
        <CardHeader title="Status" />
        <div className="grid gap-3 px-5 pb-5 text-sm sm:grid-cols-2">
          <p className="flex items-center gap-2">Automations <Badge tone={s.enabled ? "emerald" : "slate"} dot>{s.enabled ? "On" : "Off"}</Badge></p>
          <p className="flex items-center gap-2">Sending <Badge tone={s.paused ? "rose" : s.dryRun ? "sky" : "emerald"} dot>{s.paused ? "Paused" : s.dryRun ? "Dry run" : "Live"}</Badge></p>
          <p className="flex items-center gap-2">Claude AI <Badge tone={data.ai.connected ? "emerald" : data.ai.configured ? "amber" : "slate"} dot>{data.ai.connected ? "Connected" : data.ai.configured ? "Not reachable" : "Not set up"}</Badge></p>
          {Object.entries(data.scanners ?? {}).map(([k, v]) => (
            <p key={k} className="text-slate-600">{SCANNER_LABELS[k] ?? k}: <span className="text-slate-900">{v ? timeAgo(v) : "not run yet"}</span></p>
          ))}
        </div>
      </Card>
    </div>
  );
}

const TABS = [
  { key: "overview", label: "Overview", icon: Workflow },
  { key: "rules", label: "Rules", icon: ListChecks },
  { key: "approvals", label: "Approvals", icon: ShieldCheck, perm: "automation.approve" },
  { key: "queue", label: "Queue", icon: Clock },
  { key: "runs", label: "Activity log", icon: Inbox },
  { key: "settings", label: "Settings", icon: Settings2 },
];

export default function AutomationsPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "overview";
  const [filters, setFilters] = useState({});
  const open = (key, f = {}) => { setFilters(f); setParams({ tab: key }); };
  return (
    <div>
      <PageHeader title="Automations" subtitle="Welcome replies, follow-ups, reminders and tasks that run by themselves – with consent, office hours, rate limits and approvals built in." actions={<Link to="/settings?tab=ai" className="text-sm font-semibold text-indigo-600">Pause / dry run settings</Link>} />
      <Tabs className="mb-4" value={tab} onChange={(k) => open(k)} tabs={TABS.filter((t) => !t.perm || can(t.perm))} />
      {tab === "overview" && <Overview onOpen={open} />}
      {tab === "rules" && <RulesTab />}
      {tab === "approvals" && <ApprovalsTab />}
      {tab === "queue" && <QueueTab />}
      {tab === "runs" && <RunsTab initial={filters} />}
      {tab === "settings" && <SettingsTab />}
    </div>
  );
}
