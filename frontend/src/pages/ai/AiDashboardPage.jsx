import { useState } from "react";
import { Link } from "react-router-dom";
import { Bot, CheckCircle2, ClipboardCheck, DollarSign, HeartPulse, Inbox, MessageSquareText, RefreshCcw, ShieldAlert, Siren, Sparkles, TrendingUp, XCircle } from "lucide-react";
import { Badge, Button, Card, CardHeader, EmptyState, ErrorState, PageHeader, Select, Skeleton, StatCard } from "../../components/ui";
import { LeadStatusBadge } from "../../components/StatusBadge";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { fmtNum } from "../../utils/format";

function Onboarded() {
  const { can } = useAuth();
  const toast = useToast();
  const { data, loading, error, reload } = useApi("/ai/onboarded");
  const [busy, setBusy] = useState(null);
  const plan = async (lead) => {
    setBusy(lead.id);
    try {
      const r = await api.post(`/ai/onboarded/${lead.id}/plan`);
      toast.success([
        r.tasksCreated.length ? `${r.tasksCreated.length} task(s) created` : "No new tasks needed",
        r.draftQueued ? "a message draft is being written (see AI Inbox)" : r.needsConversation ? "no WhatsApp/email conversation to draft a message in" : null,
      ].filter(Boolean).join("; ") + ".");
      reload();
    } catch (e) { toast.error(e); } finally { setBusy(null); }
  };
  return (
    <Card>
      <CardHeader title="Onboarded patients" subtitle="Quote sent onwards. Missing items are read from CRM records only (documents, plans, visa letters, arrival)." />
      <div className="space-y-3 p-5">
        {loading && !data && <Skeleton className="h-32" />}
        {error && <ErrorState error={error} onRetry={reload} />}
        {data && !data.length && <EmptyState icon={HeartPulse} title="No onboarded patients yet" />}
        {data?.map((l) => (
          <div key={l.id} className="rounded-xl border border-slate-200 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Link to={`/leads/${l.id}`} className="font-bold text-slate-900 hover:text-indigo-600">{l.patient.fullName}</Link>
              <span className="text-xs text-slate-500">{l.code} · {l.patient.country ?? "—"} · {l.treatment ?? "treatment not set"} · {l.owner?.name ?? "Unassigned"}</span>
              <LeadStatusBadge status={l.status} />
              <Badge tone="violet">Stage: {l.stage.label}</Badge>
              {can("ai.review") && <Button size="sm" className="ml-auto" icon={Sparkles} loading={busy === l.id} onClick={() => plan(l)}>Create next steps</Button>}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {l.checklist.map((i) => <Badge key={i.key} tone={i.done ? "emerald" : "amber"}>{i.done ? <CheckCircle2 className="mr-1 inline h-3 w-3" /> : <XCircle className="mr-1 inline h-3 w-3" />}{i.label}</Badge>)}
            </div>
            {l.openTasks.length > 0 && <p className="mt-1.5 text-xs text-slate-500">Open tasks: {l.openTasks.map((t) => t.title ?? t.category).filter(Boolean).join(", ")}</p>}
          </div>
        ))}
      </div>
    </Card>
  );
}

export default function AiDashboardPage() {
  const [days, setDays] = useState(30);
  const { data: d, loading, error, reload } = useApi("/ai/dashboard", { days });
  const { data: settings } = useApi("/ai/settings");
  return (
    <div>
      <PageHeader title="AI assistant" subtitle="What the AI read, drafted and sent, and what it cost."
        badges={settings && <>{settings.dryRun && <Badge tone="amber">Dry-run: nothing is sent</Badge>}{settings.globalPause && <Badge tone="rose">Paused</Badge>}</>}
        actions={<><Select value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-36"><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></Select><Link to="/ai-inbox"><Button variant="primary" icon={Inbox}>AI Inbox{d?.replies.pending ? ` (${d.replies.pending})` : ""}</Button></Link></>} />
      {loading && !d && <Skeleton className="h-40" />}
      {error && <Card><ErrorState error={error} onRetry={reload} /></Card>}
      {d && (
        <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard icon={MessageSquareText} label="Messages read" value={fmtNum(d.messagesRead)} tone="indigo" />
          <StatCard icon={Bot} label="Replies sent" value={fmtNum(d.replies.sent)} sub={<span className="text-xs text-slate-500">{d.replies.autoSent} auto · {d.replies.approvedSent} approved</span>} tone="emerald" />
          <StatCard icon={Inbox} label="Waiting for review" value={fmtNum(d.replies.pending)} tone="amber" />
          <StatCard icon={ClipboardCheck} label="Dry-run (not sent)" value={fmtNum(d.replies.dryRun)} tone="slate" />
          <StatCard icon={ShieldAlert} label="Handed to a person" value={fmtNum(d.handoffs)} tone="orange" />
          <StatCard icon={Siren} label="Possible emergencies" value={fmtNum(d.emergencies)} tone="rose" />
          <StatCard icon={RefreshCcw} label="Revived leads" value={fmtNum(d.revivedLeads)} sub={<span className="text-xs text-slate-500">{d.followUpsSent} follow-ups</span>} tone="violet" />
          <StatCard icon={TrendingUp} label="Conversions (AI-assisted)" value={fmtNum(d.conversions)} tone="lime" />
          <StatCard icon={DollarSign} label="Claude API cost" value={`$${d.cost.usd.toFixed(2)}`} sub={<span className="text-xs text-slate-500">{fmtNum(d.cost.inputTokens + d.cost.outputTokens)} tokens</span>} tone="sky" />
          <StatCard icon={XCircle} label="Rejected / failed" value={`${d.replies.rejected} / ${d.replies.failed}`} tone="slate" />
        </div>
      )}
      <Onboarded />
    </div>
  );
}
