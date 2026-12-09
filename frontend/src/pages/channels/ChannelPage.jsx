import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { CheckCircle2, Circle, Copy, ExternalLink, Phone, PhoneCall, Plus, RefreshCw, Search, Settings } from "lucide-react";
import { Badge, Button, Card, CardHeader, cx, EmptyState, Input, Skeleton, StatCard } from "../../components/ui";
import { ChannelIcon } from "../../components/ChannelIcon";
import { ConnectionBadge, LeadStatusBadge } from "../../components/StatusBadge";
import { CHANNELS } from "../../constants/crm";
import { useAuth } from "../../contexts/AuthContext";
import { useRealtime, useRealtimeEvent } from "../../contexts/RealtimeContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi, useDebounce } from "../../hooks/useApi";
import { api } from "../../services/api";
import { fmtDateTime, fmtInr, fmtNum, monthKey, monthLabel, timeAgo } from "../../utils/format";
import { InboxWorkspace } from "../inbox/InboxPage";
import LeadFormModal from "../leads/LeadFormModal";
import { MessageSquare, Users, TrendingUp, Wallet } from "lucide-react";

const COPY = {
  WHATSAPP: { title: "WhatsApp", subtitle: "Patient chats from your WhatsApp Business number via the Cloud API." },
  INSTAGRAM: { title: "Instagram", subtitle: "Direct messages and story replies from your Instagram business account." },
  FACEBOOK: { title: "Meta / Facebook", subtitle: "Lead Ads form submissions and Messenger conversations from your Facebook Page." },
  GMAIL: { title: "Gmail", subtitle: "Patient emails, medical reports and enquiries from your shared Gmail inbox." },
  PHONE: { title: "Phone Leads", subtitle: "Phone enquiries logged by your team. Click a number to call the patient from this device." },
};

function SetupChecklist({ conn }) {
  const toast = useToast();
  const steps = [
    { label: "Credentials saved", done: conn.configured },
    { label: "Verified with the provider API", done: conn.status === "CONNECTED" },
    { label: "Webhook security configured on the server", done: conn.warnings?.length === 0 },
    { label: "First event received", done: !!conn.lastSyncAt },
  ];
  return (
    <Card>
      <CardHeader title="Connection setup" subtitle={conn.label} actions={<ConnectionBadge status={conn.status} />} />
      <div className="grid gap-5 p-5 md:grid-cols-2">
        <ol className="space-y-2.5">
          {steps.map((s) => <li key={s.label} className="flex items-center gap-2 text-sm">{s.done ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> : <Circle className="h-4 w-4 text-slate-300" />}<span className={s.done ? "text-slate-800" : "text-slate-500"}>{s.label}</span></li>)}
          {conn.lastError && <li className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">Last error: {conn.lastError}</li>}
          {conn.warnings?.map((w) => <li key={w} className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{w}</li>)}
        </ol>
        <div className="space-y-3 text-sm">
          <div>
            <p className="text-[11px] font-semibold uppercase text-slate-400">Webhook URL (register this with the provider)</p>
            <div className="mt-1 flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-700">
              <span className="min-w-0 flex-1 truncate">{conn.webhookUrl}</span>
              <button onClick={() => { navigator.clipboard?.writeText(conn.webhookUrl); toast.success("Webhook URL copied."); }} aria-label="Copy"><Copy className="h-4 w-4 text-slate-400 hover:text-slate-700" /></button>
            </div>
          </div>
          {conn.docsUrl && <a href={conn.docsUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600">Provider documentation <ExternalLink className="h-3 w-3" /></a>}
          <Link to="/settings?tab=channels"><Button size="sm" icon={Settings} className="mt-1">Manage credentials</Button></Link>
        </div>
      </div>
    </Card>
  );
}

/** Phone enquiries are logged by hand (no telephony provider), so the page lists the leads themselves. */
function PhoneLeadsList({ onAdd, refreshKey }) {
  const { can } = useAuth();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const q = useDebounce(search);
  const { data, meta, loading, error, reload } = useApi("/leads", { channel: "PHONE", pageSize: 25, page, sortBy: "createdAt", sortDir: "desc", search: q || undefined });
  // A lead was just logged: show it.
  useEffect(() => { if (refreshKey) reload(); }, [refreshKey, reload]);
  return (
    <Card className="mt-5">
      <CardHeader
        className="pb-4"
        title="Phone leads"
        subtitle={meta ? `${fmtNum(meta.total)} lead${meta.total === 1 ? "" : "s"}` : undefined}
        actions={<div className="relative w-56 max-w-full"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><Input className="h-9 pl-9 text-sm" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search name, phone, lead ID" /></div>}
      />
      {error ? <div className="p-5 text-sm text-rose-600">{error.message} <button className="font-semibold underline" onClick={reload}>Retry</button></div>
        : loading && !data ? <div className="p-5"><Skeleton className="h-48" /></div>
        : !data?.length ? (
          <EmptyState icon={Phone} title={q ? "No matching phone leads" : "No phone leads yet"} message={q ? "Try another name or number." : "When a patient calls, log the enquiry here so it is tracked and followed up."}
            action={!q && can("leads.create") ? <Button variant="primary" icon={Plus} onClick={onAdd}>Log phone lead</Button> : null} className="py-14" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead><tr className="border-y border-slate-100 bg-slate-50/70 text-left text-[11px] font-bold uppercase tracking-wider text-slate-400">
                <th className="px-5 py-2.5">Patient</th><th className="px-3 py-2.5">Phone</th><th className="px-3 py-2.5">Treatment</th><th className="px-3 py-2.5">Owner</th><th className="px-3 py-2.5">Status</th><th className="px-3 py-2.5">Logged</th><th className="px-5 py-2.5 text-right">Call</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {data.map((l) => (
                  <tr key={l.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-3"><Link to={`/leads/${l.id}`} className="block max-w-[220px] truncate font-semibold text-slate-800 hover:text-indigo-600">{l.patient.fullName}</Link><span className="text-xs text-slate-400">{l.code}{l.patient.country ? ` · ${l.patient.country}` : ""}</span></td>
                    <td className="whitespace-nowrap px-3 py-3">{l.patient.phone ? <a href={`tel:${l.patient.phone}`} className="text-blue-600 hover:underline">{l.patient.phone}</a> : <span className="text-slate-400">{l.patient.email ?? "—"}</span>}</td>
                    <td className="max-w-[180px] truncate px-3 py-3 text-slate-600">{l.treatment?.name ?? "—"}</td>
                    <td className="max-w-[140px] truncate px-3 py-3 text-slate-600">{l.owner?.name ?? "Unassigned"}</td>
                    <td className="px-3 py-3"><LeadStatusBadge status={l.status} /></td>
                    <td className="whitespace-nowrap px-3 py-3 text-xs text-slate-500">{fmtDateTime(l.createdAt)}</td>
                    <td className="px-5 py-3 text-right">{l.patient.phone && <a href={`tel:${l.patient.phone}`} title={`Call ${l.patient.phone}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50"><PhoneCall className="h-3.5 w-3.5" />Call</a>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {meta && meta.totalPages > 1 && (
        <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
          <span>Page {meta.page} of {meta.totalPages}</span>
          <div className="flex gap-2"><Button size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button><Button size="sm" disabled={page >= meta.totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button></div>
        </div>
      )}
    </Card>
  );
}

export default function ChannelPage({ channel }) {
  const { can } = useAuth();
  const toast = useToast();
  const { channels, reloadChannels, inboxCounts } = useRealtime();
  const [verifying, setVerifying] = useState(false);
  const [addLead, setAddLead] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  const month = monthKey();
  // Phone leads are logged manually (Twilio is hidden), so the phone page needs no provider connection.
  const manual = channel === "PHONE";
  const conn = channels.find((c) => c.channel === channel);
  const [liveKey, setLiveKey] = useState(0);
  const { data: attr } = useApi("/dashboard/channel-attribution", { month, _r: liveKey }, { enabled: can("dashboard.read") });
  const { data: recentLeads, meta: recentMeta, loading: leadsLoading, reload: reloadRecent } = useApi("/leads", { channel, pageSize: 8, sortBy: "createdAt", sortDir: "desc", _r: liveKey });
  // Live: new leads, status changes and messages refresh the cards and the latest-leads list without a page reload.
  useRealtimeEvent(["lead:created", "lead:updated", "lead:status", "lead:assigned", "lead:deleted", "conversation:new"], () => setLiveKey((k) => k + 1), { debounce: 1500 });
  const stats = attr?.channels?.find((c) => c.channel === channel);
  const copy = COPY[channel];

  const verify = async () => {
    setVerifying(true);
    try {
      const r = await api.post(`/channels/${channel}/verify`);
      r.result.ok ? toast.success(`Connected as ${r.result.displayName ?? r.result.accountId}.`) : toast.error(r.result.error ?? "Verification failed", "Not connected");
      await reloadChannels();
    } catch (e) { toast.error(e); } finally { setVerifying(false); }
  };

  return (
    <div>
      <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-4">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-slate-200 bg-white shadow-sm"><ChannelIcon channel={channel} className="h-7 w-7" /></span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">{copy.title}</h1>
              {manual ? <Badge tone="emerald" dot>Active</Badge> : conn ? <ConnectionBadge status={conn.status} /> : <Skeleton className="h-6 w-24" />}
            </div>
            <p className="mt-1 text-sm text-slate-500">{copy.subtitle}</p>
            {conn?.displayName && <p className="mt-0.5 text-xs text-slate-400">Account: {conn.displayName}{conn.lastSyncAt ? ` · last event ${timeAgo(conn.lastSyncAt)}` : ""}</p>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {can("leads.create") && (channel === "PHONE" || channel === "FACEBOOK") && <Button variant="primary" icon={Plus} onClick={() => setAddLead(true)}>{channel === "PHONE" ? "Log phone lead" : "Add lead manually"}</Button>}
          {can("channels.manage") && !manual && <Button icon={RefreshCw} loading={verifying} onClick={verify} disabled={!conn?.configured}>Verify connection</Button>}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard icon={Users} tone="indigo" label={`Leads (${monthLabel(month)})`} value={stats ? fmtNum(stats.leads) : "—"} sub={stats ? <span className="text-xs text-slate-400">{stats.sharePct}% share{recentMeta ? ` · ${fmtNum(recentMeta.total)} all time` : ""}</span> : null} />
        <StatCard icon={TrendingUp} tone="emerald" label="Conversion" value={stats ? `${stats.conversionPct}%` : "—"} />
        <StatCard icon={Wallet} tone="amber" label="Pipeline value" value={stats ? fmtInr(stats.revenueInr) : "—"} />
        {manual ? <StatCard icon={Phone} tone="violet" label="All phone leads" value={recentMeta ? fmtNum(recentMeta.total) : "—"} /> : <StatCard icon={MessageSquare} tone="violet" label="Open conversations" value={fmtNum(inboxCounts?.channels?.[channel]?.open ?? 0)} sub={inboxCounts?.channels?.[channel]?.unread ? <Badge tone="indigo">{inboxCounts.channels[channel].unread} unread</Badge> : null} />}
      </div>

      {!manual && conn && conn.status !== "CONNECTED" && can("channels.manage") && <div className="mt-5"><SetupChecklist conn={conn} /></div>}
      {!manual && conn && conn.status !== "CONNECTED" && !can("channels.manage") && (
        <p className="mt-5 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">{copy.title} is not connected yet, so new messages are not being received and replies can't be sent. An administrator can connect it in Settings › Channels.</p>
      )}

      {manual ? <PhoneLeadsList onAdd={() => setAddLead(true)} refreshKey={savedCount} /> : (
      <div className="mt-5 grid grid-cols-1 gap-5 min-[1800px]:grid-cols-[minmax(0,1fr)_340px]">
        <InboxWorkspace channel={channel} height="h-[calc(100vh-260px)]" />
        <Card>
          <CardHeader title={`Latest ${CHANNELS[channel].label} leads${recentMeta ? ` (${fmtNum(recentMeta.total)})` : ""}`} actions={<Link to={`/leads?channel=${channel}`} className="text-xs font-bold text-indigo-600">All leads</Link>} />
          <div className="divide-y divide-slate-100 p-2">
            {leadsLoading && !recentLeads ? <Skeleton className="m-3 h-40" /> : !recentLeads?.length ? <EmptyState title="No leads from this channel yet" /> : recentLeads.map((l) => (
              <Link key={l.id} to={`/leads/${l.id}`} className={cx("flex items-center gap-3 rounded-lg px-3 py-2.5 hover:bg-slate-50")}>
                <span className="min-w-0 flex-1"><b className="block truncate text-sm text-slate-800">{l.patient.fullName}</b><span className="text-xs text-slate-500">{l.patient.country ?? "—"} · {fmtDateTime(l.createdAt)}</span></span>
                <LeadStatusBadge status={l.status} />
              </Link>
            ))}
          </div>
        </Card>
      </div>
      )}
      <LeadFormModal open={addLead} defaultChannel={channel} onClose={() => setAddLead(false)} onSaved={() => { setAddLead(false); setSavedCount((n) => n + 1); reloadRecent(); }} />
    </div>
  );
}
