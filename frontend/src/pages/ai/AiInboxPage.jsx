import { useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Bot, Check, Edit3, ShieldAlert, X } from "lucide-react";
import { Badge, Button, Card, Checkbox, EmptyState, ErrorState, Modal, PageHeader, Pagination, Skeleton, Tabs, Textarea } from "../../components/ui";
import { ChannelIcon } from "../../components/ChannelIcon";
import { MessageText } from "../../components/MessageText";
import { LeadStatusBadge } from "../../components/StatusBadge";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { useRealtimeEvent } from "../../contexts/RealtimeContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { timeAgo } from "../../utils/format";

const STATUS_TONE = { PENDING: "amber", APPROVED: "blue", SENT: "emerald", REJECTED: "slate", FAILED: "rose", SKIPPED: "gray" };
const RISK_TONE = { LOW: "emerald", MEDIUM: "amber", HIGH: "rose" };
const WINDOW_MS = 24 * 3600_000;

function DraftCard({ d, onDone }) {
  const { can } = useAuth();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(d.body);
  const [applyStage, setApplyStage] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [now] = useState(() => Date.now());
  const stage = (Array.isArray(d.proposedActions) ? d.proposedActions : []).find((a) => a.type === "stage_proposed");
  const tasks = (Array.isArray(d.proposedActions) ? d.proposedActions : []).filter((a) => a.type === "task_created");
  const windowClosed = d.conversation?.channel === "WHATSAPP" && (!d.conversation.lastInboundAt || now - new Date(d.conversation.lastInboundAt).getTime() > WINDOW_MS);
  const optedOut = d.lead.patient.messagingConsent === "OPTED_OUT";

  const approve = async () => {
    setBusy(true);
    try { await api.post(`/ai/drafts/${d.id}/approve`, { ...(editing && body.trim() !== d.body ? { body: body.trim() } : {}), ...(applyStage ? { applyStage: true } : {}) }); toast.success("Approved. Sending now."); onDone(); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const reject = async () => {
    setBusy(true);
    try { await api.post(`/ai/drafts/${d.id}/reject`, reason.trim() ? { reason: reason.trim() } : {}); toast.success("Draft rejected."); setRejecting(false); onDone(); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center gap-2">
        {d.conversation && <ChannelIcon channel={d.conversation.channel} />}
        <Link to={`/leads/${d.lead.id}`} className="font-bold text-slate-900 hover:text-indigo-600">{d.lead.patient.fullName}</Link>
        <span className="text-xs text-slate-500">{d.lead.code} · {d.lead.patient.country ?? "—"} · {d.lead.owner?.name ?? "Unassigned"}</span>
        <LeadStatusBadge status={d.lead.status} />
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          {d.kind !== "reply" && <Badge tone="violet">{d.kind}</Badge>}
          <Badge tone={RISK_TONE[d.riskLevel]}>{d.riskLevel.toLowerCase()} risk</Badge>
          <Badge tone={STATUS_TONE[d.status]}>{d.status.toLowerCase()}{d.dryRun ? " (dry-run)" : ""}{d.autoSent ? " · auto" : ""}</Badge>
          <span className="text-xs text-slate-400">{timeAgo(d.createdAt)}</span>
        </span>
      </div>
      {d.lead.handoffReason && <p className="mt-2 flex items-center gap-1.5 rounded-lg bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700"><ShieldAlert className="h-4 w-4" />Needs a person: {d.lead.handoffReason}</p>}
      {d.analysis && <p className="mt-2 text-xs text-slate-500"><span className="font-semibold text-slate-600">AI reading:</span> {d.analysis.intent.toLowerCase().replace(/_/g, " ")} · urgency {d.analysis.urgency.toLowerCase()} · {d.analysis.language} · confidence {Math.round(d.analysis.confidence * 100)}% — {d.analysis.summary}</p>}
      {d.patientMessage && <div className="mt-3 rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-700"><p className="mb-0.5 text-[11px] font-semibold uppercase text-slate-400">Patient wrote · {timeAgo(d.patientMessage.createdAt)}</p><MessageText body={d.patientMessage.body} /></div>}
      <div className="mt-2 rounded-xl border border-indigo-100 bg-indigo-50/50 px-3 py-2">
        <p className="mb-0.5 flex items-center gap-1 text-[11px] font-semibold uppercase text-indigo-500"><Bot className="h-3.5 w-3.5" />Draft reply ({d.language})</p>
        {editing ? <Textarea rows={5} value={body} onChange={(e) => setBody(e.target.value)} /> : <p className="whitespace-pre-wrap text-sm text-slate-800">{d.body}</p>}
      </div>
      {(tasks.length > 0 || stage) && (
        <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
          {tasks.map((t) => <Badge key={t.followUpId} tone="sky">Task: {t.title}</Badge>)}
          {stage && <Badge tone="violet">Suggests stage: {stage.stage.replace(/_/g, " ").toLowerCase()} — {stage.reason}</Badge>}
        </div>
      )}
      {d.error && <p className="mt-2 text-xs text-rose-600">{d.error}</p>}
      {(windowClosed || optedOut) && d.status === "PENDING" && (
        <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-amber-700"><AlertTriangle className="h-3.5 w-3.5" />
          {optedOut ? "This patient opted out: the reply will not be sent." : "WhatsApp's 24-hour window has closed: a free-text reply cannot be delivered. Use an approved template from the lead page."}
        </p>
      )}
      {can("ai.review") && (d.status === "PENDING" || d.status === "FAILED") && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="success" icon={Check} loading={busy} onClick={approve}>{editing ? "Approve edited" : "Approve & send"}</Button>
          <Button size="sm" icon={Edit3} onClick={() => setEditing((v) => !v)}>{editing ? "Cancel edit" : "Edit"}</Button>
          {d.status === "PENDING" && <Button size="sm" variant="danger-ghost" icon={X} onClick={() => setRejecting(true)}>Reject</Button>}
          {stage && <Checkbox label="Also move the lead to the suggested stage" checked={applyStage} onChange={(e) => setApplyStage(e.target.checked)} />}
        </div>
      )}
      <Modal open={rejecting} onClose={() => setRejecting(false)} title="Reject draft" footer={<><Button onClick={() => setRejecting(false)}>Cancel</Button><Button variant="danger" loading={busy} onClick={reject}>Reject</Button></>}>
        <Textarea rows={3} placeholder="Why? (optional, helps improve the knowledge base)" value={reason} onChange={(e) => setReason(e.target.value)} />
      </Modal>
    </Card>
  );
}

export default function AiInboxPage() {
  const [status, setStatus] = useState("PENDING");
  const [page, setPage] = useState(1);
  const [tick, setTick] = useState(0);
  const { data, meta, loading, error, reload } = useApi("/ai/drafts", { status: status || undefined, page, pageSize: 20, _r: tick });
  useRealtimeEvent(["ai:draft"], () => setTick((t) => t + 1));
  return (
    <div>
      <PageHeader title="AI Inbox" subtitle="On leads in Auto mode the AI replies by itself. Only sensitive replies, company emails and leads in Draft mode wait here." />
      <Tabs className="mb-4" value={status} onChange={(s) => { setStatus(s); setPage(1); }} tabs={[
        { key: "PENDING", label: "Needs review" }, { key: "SENT", label: "Sent" }, { key: "FAILED", label: "Failed" }, { key: "SKIPPED", label: "Skipped" }, { key: "REJECTED", label: "Rejected" }, { key: "", label: "All" },
      ]} />
      {loading && !data && <div className="space-y-3"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>}
      {error && <Card><ErrorState error={error} onRetry={reload} /></Card>}
      {data && !data.length && <Card><EmptyState icon={Bot} title={status === "PENDING" ? "Nothing to review" : "No drafts"} message="When patients write in, the AI's suggested replies appear here." /></Card>}
      <div className="space-y-3">{data?.map((d) => <DraftCard key={d.id} d={d} onDone={() => setTick((t) => t + 1)} />)}</div>
      {meta && meta.total > 0 && <Pagination meta={meta} onPage={setPage} label="drafts" />}
    </div>
  );
}
