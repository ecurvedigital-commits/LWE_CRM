import { useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Bot, MessageSquare, ShieldAlert } from "lucide-react";
import { Badge, Card, EmptyState, ErrorState, PageHeader, Pagination, Skeleton, Tabs } from "../../components/ui";
import { ChannelIcon } from "../../components/ChannelIcon";
import { MessageText } from "../../components/MessageText";
import { LeadStatusBadge } from "../../components/StatusBadge";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { useRealtimeEvent } from "../../contexts/RealtimeContext";
import { useApi } from "../../hooks/useApi";
import { timeAgo } from "../../utils/format";
import { isFilePlaceholder } from "../../utils/messageText";
import { ChatAttachment } from "../inbox/ChatAttachment";
import { handoffText } from "./handoff";

const STATUS = {
  PENDING: ["amber", "not sent"], APPROVED: ["blue", "sending"], SENT: ["emerald", "sent"],
  REJECTED: ["slate", "rejected"], FAILED: ["rose", "not delivered"], SKIPPED: ["gray", "not sent"],
};

function PatientMessage({ m, channel, canOpenFiles }) {
  const toast = useToast();
  const files = canOpenFiles && Array.isArray(m.attachments) ? m.attachments : [];
  return (
    <div className="mt-3 rounded-xl bg-slate-100 px-3 py-2 text-sm text-slate-700">
      <p className="mb-0.5 text-[11px] font-semibold uppercase text-slate-500">Patient wrote · {timeAgo(m.createdAt)}</p>
      {!(files.length && isFilePlaceholder(m.body)) && <MessageText body={m.body} />}
      {files.map((a, i) => <ChatAttachment key={i} a={a} channel={channel} externalId={m.externalId} toast={toast} />)}
    </div>
  );
}

function ReplyCard({ d }) {
  const { can } = useAuth();
  const [tone, label] = STATUS[d.status];
  const canChat = !!d.conversation && can("inbox.read");
  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center gap-2">
        {d.conversation && <ChannelIcon channel={d.conversation.channel} />}
        <Link to={`/leads/${d.lead.id}`} className="font-bold text-slate-900 hover:text-indigo-600">{d.lead.patient.fullName}</Link>
        <span className="text-xs text-slate-500">{d.lead.code} · {d.lead.patient.country ?? "—"} · {d.lead.owner?.name ?? "Unassigned"}</span>
        <LeadStatusBadge status={d.lead.status} />
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          <Badge tone={tone}>{label}{d.dryRun ? " (dry-run, not really sent)" : ""}</Badge>
          <span className="text-xs text-slate-500">{timeAgo(d.createdAt)}</span>
        </span>
      </div>
      {d.lead.handoffReason && <p className="mt-2 flex items-center gap-1.5 rounded-lg bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700"><ShieldAlert className="h-4 w-4 shrink-0" />Please also look at this chat: {handoffText(d.lead.handoffReason)}</p>}
      {d.patientMessage && <PatientMessage m={d.patientMessage} channel={d.conversation?.channel} canOpenFiles={canChat} />}
      <div className="mt-2 rounded-xl border border-indigo-100 bg-indigo-50/50 px-3 py-2 text-sm text-slate-800">
        <p className="mb-0.5 flex items-center gap-1 text-[11px] font-semibold uppercase text-indigo-600"><Bot className="h-3.5 w-3.5" />AI reply ({d.language})</p>
        <MessageText body={d.body} />
      </div>
      {d.error && <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-rose-600"><AlertTriangle className="h-3.5 w-3.5 shrink-0" />{d.error}</p>}
      {canChat && <Link to={`/inbox?c=${d.conversation.id}`} className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-indigo-700 hover:underline"><MessageSquare className="h-4 w-4" />Open chat</Link>}
    </Card>
  );
}

/** What the AI answered. Replies are sent by themselves; there is nothing to approve here. */
export default function AiInboxPage() {
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [tick, setTick] = useState(0);
  const { data, meta, loading, error, reload } = useApi("/ai/drafts", { status: status || undefined, page, pageSize: 20, _r: tick });
  useRealtimeEvent(["ai:draft"], () => setTick((t) => t + 1));
  return (
    <div>
      <PageHeader title="AI Replies" subtitle="The AI answers every message by itself. Here you can see what it sent." />
      <Tabs className="mb-4" value={status} onChange={(s) => { setStatus(s); setPage(1); }} tabs={[
        { key: "", label: "All" }, { key: "SENT", label: "Sent" }, { key: "FAILED", label: "Not delivered" }, { key: "SKIPPED", label: "Not sent" },
      ]} />
      {loading && !data && <div className="space-y-3"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>}
      {error && <Card><ErrorState error={error} onRetry={reload} /></Card>}
      {data && !data.length && <Card><EmptyState icon={Bot} title="No replies" message="When patients write in, the AI's replies appear here." /></Card>}
      <div className="space-y-3">{data?.map((d) => <ReplyCard key={d.id} d={d} />)}</div>
      {meta && meta.total > 0 && <Pagination meta={meta} onPage={setPage} label="replies" />}
    </div>
  );
}
