import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, LabelList, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, ArrowRight, CalendarClock, Clock, Inbox, IndianRupee, MessageSquare, RefreshCw, Search, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import { Badge, BarSpark, Button, Card, CardHeader, cx, EmptyState, ErrorState, Input, PageHeader, Select, Skeleton, Tabs } from "../../components/ui";
import { ChannelIcon } from "../../components/ChannelIcon";
import { CHANNELS, DASHBOARD_CHANNELS } from "../../constants/crm";
import { useAuth } from "../../contexts/AuthContext";
import { useRealtime, useRealtimeEvent } from "../../contexts/RealtimeContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { usePrefersReducedMotion } from "../../hooks/usePrefersReducedMotion";
import { api } from "../../services/api";
import { fmtDuration, fmtInr, fmtNum, monthKey, monthLabel, timeAgo } from "../../utils/format";

function monthOptions(count = 24) {
  const now = new Date();
  return Array.from({ length: count }, (_, i) => monthKey(new Date(now.getFullYear(), now.getMonth() - i, 1)));
}

function Growth({ value }) {
  if (value === null || value === undefined) return <span className="text-xs text-slate-400">No prior data</span>;
  const up = value >= 0;
  return <span className={cx("inline-flex items-center gap-1 text-xs font-semibold", up ? "text-emerald-600" : "text-rose-600")}>{up ? <TrendingUp className="h-3.5 w-3.5" /> : <TrendingDown className="h-3.5 w-3.5" />}{up ? "+" : ""}{value}% <span className="font-medium text-slate-400">vs last month</span></span>;
}

function KpiCard({ title, value, sub, spark, color, loading }) {
  return (
    <Card className="dashboard-kpi-card p-5">
      <p className="text-sm font-medium text-slate-500">{title}</p>
      {loading ? <Skeleton className="mt-3 h-14" /> : (
        <div className="mt-2 flex items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[28px] font-extrabold leading-tight tracking-tight text-slate-900">{value}</p>
            <div className="mt-1 truncate text-xs text-slate-500">{sub}</div>
          </div>
          <BarSpark values={spark} color={color} />
        </div>
      )}
    </Card>
  );
}

function ChartTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs shadow-xl">
      <p className="mb-1.5 font-bold text-slate-900">{label} {row.year} · {fmtNum(row.total)} leads</p>
      {DASHBOARD_CHANNELS.map((c) => (
        <p key={c} className="flex items-center justify-between gap-6 py-0.5 text-slate-600">
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: CHANNELS[c].color }} />{CHANNELS[c].label}</span>
          <b className="text-slate-900">{fmtNum(row[c])}</b>
        </p>
      ))}
      {row.OTHER > 0 && <p className="flex justify-between py-0.5 text-slate-600"><span>Other</span><b>{row.OTHER}</b></p>}
      <p className="mt-1 border-t border-slate-100 pt-1 text-slate-500">Pipeline {fmtInr(row.revenueInr)}</p>
    </div>
  );
}

function MonthlyBreakdown({ month, onSelectMonth, refreshKey }) {
  const [view, setView] = useState("bars");
  const [showAll, setShowAll] = useState(false);
  const reducedMotion = usePrefersReducedMotion();
  const year = Number(month.slice(0, 4));
  const { data, loading, error, reload } = useApi("/dashboard/monthly-leads", showAll ? { year, _r: refreshKey } : { month, months: 6, _r: refreshKey });
  const rows = useMemo(() => (data ?? []).map((m) => ({ ...m, ...m.channels, name: m.label })), [data]);
  const empty = rows.length && rows.every((r) => r.total === 0);

  return (
    <Card className="dashboard-chart-card flex flex-col">
      <CardHeader
        title={`Month-Wise Lead Breakdown (${showAll ? year : `${monthLabel(rows[0]?.key ?? month)} – ${monthLabel(month)}`})`}
        subtitle="Click any month bar to view that month's Meta Ads, Gmail, Instagram, WhatsApp & Phone leads"
        actions={<Tabs value={view} onChange={setView} tabs={[{ key: "bars", label: "Monthly Bars" }, { key: "curve", label: "Growth Curve" }]} />}
      />
      <div className="h-[340px] px-3 pt-4">
        {loading && !data ? <Skeleton className="mx-2 h-full" /> : error ? <ErrorState error={error} onRetry={reload} /> : empty ? (
          <EmptyState title="No leads in this period" message="Leads will appear here as soon as they are captured from any channel or added manually." />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            {view === "bars" ? (
              <BarChart data={rows} margin={{ top: 24, right: 8, left: -12, bottom: 0 }} onClick={(s) => s?.activePayload && onSelectMonth(s.activePayload[0].payload.key)}>
                <CartesianGrid vertical={false} stroke="#F1F5F9" />
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={({ x, y, payload }) => {
                  const sel = rows[payload.index]?.key === month;
                  return <text x={x} y={y + 14} textAnchor="middle" fontSize={13} fontWeight={sel ? 800 : 600} fill={sel ? "#4F46E5" : "#475569"}>{payload.value}</text>;
                }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 11, fill: "#94A3B8" }} width={44} />
                <Tooltip content={<ChartTooltip />} cursor={{ fill: "rgba(99,102,241,0.06)", radius: 8 }} />
                {DASHBOARD_CHANNELS.map((c, i) => (
                  <Bar key={c} dataKey={c} stackId="a" fill={CHANNELS[c].color} maxBarSize={56} radius={i === DASHBOARD_CHANNELS.length - 1 ? [10, 10, 0, 0] : 0} className="cursor-pointer" isAnimationActive={!reducedMotion} animationBegin={i * 110} animationDuration={900} animationEasing="ease-out">
                    {rows.map((r) => <Cell key={r.key} fillOpacity={r.key === month ? 1 : 0.78} stroke={r.key === month ? "#1E40AF" : undefined} strokeWidth={r.key === month ? 1.5 : 0} />)}
                    {i === DASHBOARD_CHANNELS.length - 1 && (
                      <LabelList dataKey="total" content={({ x, y, width, index }) => (
                        <text x={x + width / 2} y={y - 8} textAnchor="middle" fontSize={12} fontWeight={800} fill={rows[index]?.key === month ? "#4F46E5" : "#334155"}>{fmtNum(rows[index]?.total)}</text>
                      )} />
                    )}
                  </Bar>
                ))}
              </BarChart>
            ) : (
              <AreaChart data={rows} margin={{ top: 24, right: 12, left: -12, bottom: 0 }} onClick={(s) => s?.activePayload && onSelectMonth(s.activePayload[0].payload.key)}>
                <defs><linearGradient id="tot" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#6366F1" stopOpacity={0.25} /><stop offset="1" stopColor="#6366F1" stopOpacity={0} /></linearGradient></defs>
                <CartesianGrid vertical={false} stroke="#F1F5F9" />
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 13, fill: "#475569", fontWeight: 600 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 11, fill: "#94A3B8" }} width={44} />
                <Tooltip content={<ChartTooltip />} />
                <Area type="monotone" dataKey="total" stroke="#4F46E5" strokeWidth={3} fill="url(#tot)" dot={{ r: 4, fill: "#4F46E5" }} activeDot={{ r: 6 }} isAnimationActive={!reducedMotion} animationBegin={100} animationDuration={1100} animationEasing="ease-out" />
                {DASHBOARD_CHANNELS.map((c, i) => <Line key={c} type="monotone" dataKey={c} stroke={CHANNELS[c].color} strokeWidth={2} dot={false} isAnimationActive={!reducedMotion} animationBegin={350 + i * 100} animationDuration={850} animationEasing="ease-out" />)}
              </AreaChart>
            )}
          </ResponsiveContainer>
        )}
      </div>
      <div className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-3.5">
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {DASHBOARD_CHANNELS.map((c) => <span key={c} className="flex items-center gap-1.5 text-xs font-medium text-slate-600"><span className="h-2.5 w-2.5 rounded-full" style={{ background: CHANNELS[c].color }} />{CHANNELS[c].label}</span>)}
        </div>
        <button className="text-xs font-bold text-indigo-600 hover:text-indigo-800" onClick={() => setShowAll((s) => !s)}>{showAll ? "Show Last 6 Months" : "Show All Months"}</button>
      </div>
    </Card>
  );
}

function ChannelAttribution({ month, refreshKey }) {
  const navigate = useNavigate();
  const { data, loading, error, reload } = useApi("/dashboard/channel-attribution", { month, _r: refreshKey });
  const rows = (data?.channels ?? []).filter((c) => DASHBOARD_CHANNELS.includes(c.channel) || c.leads > 0);
  return (
    <Card className="dashboard-chart-card flex flex-col">
      <CardHeader title="Channel Attribution" subtitle={`${fmtNum(data?.total ?? 0)} Total Leads · Click channel to filter chats`} actions={<Badge tone="indigo">{monthLabel(month)}</Badge>} />
      <div key={month} className="flex-1 space-y-5 px-5 py-5">
        {loading && !data ? Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-10" />) : error ? <ErrorState error={error} onRetry={reload} /> : rows.map((c, i) => (
          <button key={c.channel} className="block w-full rounded-lg text-left transition hover:bg-slate-50 disabled:hover:bg-transparent" disabled={!CHANNELS[c.channel]?.path} onClick={() => CHANNELS[c.channel]?.path && navigate(CHANNELS[c.channel].path)}>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2.5 text-sm font-semibold text-slate-800"><ChannelIcon channel={c.channel} className="h-[18px] w-[18px]" />{CHANNELS[c.channel]?.label ?? c.channel}</span>
              <span className="flex items-baseline gap-2.5 text-sm"><b className="text-slate-900">{fmtNum(c.leads)}</b><b className="w-11 text-right text-xs" style={{ color: CHANNELS[c.channel]?.color }}>{Math.round(c.sharePct)}%</b></span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className="dashboard-channel-fill h-full rounded-full" style={{ width: `${c.sharePct}%`, background: CHANNELS[c.channel]?.color, "--channel-delay": `${i * 90}ms` }} /></div>
            <p className="mt-1 text-[11px] text-slate-400">{c.converted} converted · {c.conversionPct}% conversion · {fmtInr(c.revenueInr)} pipeline</p>
          </button>
        ))}
      </div>
      <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3.5 text-sm">
        <span className="text-slate-500">Top Channel ({monthLabel(month)}):</span>
        <b style={{ color: CHANNELS[data?.topChannel?.channel]?.color }}>{data?.topChannel ? `${CHANNELS[data.topChannel.channel]?.label} (${fmtNum(data.topChannel.leads)})` : "—"}</b>
      </div>
    </Card>
  );
}

function LiveOps({ live, loading }) {
  const items = [
    { icon: Inbox, label: "Unread conversations", value: live?.unreadConversations, to: "/inbox", tone: "text-indigo-600 bg-indigo-50" },
    { icon: CalendarClock, label: "Follow-ups due today", value: live?.followUpsToday, to: "/follow-ups", tone: "text-amber-600 bg-amber-50" },
    { icon: AlertTriangle, label: "Overdue follow-ups", value: live?.followUpsOverdue, to: "/follow-ups", tone: "text-rose-600 bg-rose-50" },
    { icon: Wallet, label: `Open pipeline (${fmtNum(live?.openLeads)} leads)`, value: fmtInr(live?.openPipelineInr), to: "/pipeline", tone: "text-emerald-600 bg-emerald-50" },
  ];
  return (
    <Card>
      <CardHeader title="Live Operations" subtitle="What needs attention right now" />
      <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-2">
        {items.map((i) => (
          <Link key={i.label} to={i.to} className="group flex items-center gap-3 rounded-xl border border-slate-100 p-3.5 transition hover:border-slate-200 hover:bg-slate-50">
            <span className={cx("flex h-10 w-10 items-center justify-center rounded-xl", i.tone)}><i.icon className="h-5 w-5" /></span>
            <span className="min-w-0 flex-1"><span className="block text-xl font-extrabold text-slate-900">{loading ? "…" : i.value ?? 0}</span><span className="block truncate text-xs text-slate-500">{i.label}</span></span>
            <ArrowRight className="h-4 w-4 text-slate-300 group-hover:text-slate-500" />
          </Link>
        ))}
      </div>
    </Card>
  );
}

function RecentChats({ refreshKey }) {
  const { can } = useAuth();
  const { data, loading } = useApi("/conversations", { pageSize: 6, _r: refreshKey }, { enabled: can("inbox.read") });
  if (!can("inbox.read")) return null;
  return (
    <Card>
      <CardHeader title="Latest Omnichannel Chats" subtitle="Most recent conversations across all channels" actions={<Link to="/inbox" className="text-xs font-bold text-indigo-600">Open inbox</Link>} />
      <div className="divide-y divide-slate-100 px-2 py-2">
        {loading && !data ? <Skeleton className="m-3 h-40" /> : !data?.length ? <EmptyState icon={MessageSquare} title="No conversations yet" message="Conversations appear here when a connected channel receives a message." /> : data.map((c) => (
          <Link key={c.id} to={`/inbox?c=${c.id}`} className="flex items-center gap-3 rounded-lg px-3 py-2.5 hover:bg-slate-50">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white"><ChannelIcon channel={c.channel} /></span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2"><b className="truncate text-sm text-slate-800">{c.contactName}</b>{c.unreadCount > 0 && <span className="rounded-full bg-indigo-600 px-1.5 text-[10px] font-bold text-white">{c.unreadCount}</span>}</span>
              <span className="block truncate text-xs text-slate-500">{c.lastMessagePreview}</span>
            </span>
            <span className="shrink-0 text-[11px] text-slate-400">{timeAgo(c.lastMessageAt)}</span>
          </Link>
        ))}
      </div>
    </Card>
  );
}

export default function OverviewPage() {
  const [month, setMonth] = useState(monthKey());
  const [refreshKey, setRefreshKey] = useState(0);
  const [search, setSearch] = useState("");
  const [syncing, setSyncing] = useState(false);
  const { connected, reloadChannels, reloadInbox } = useRealtime();
  const { can } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const { data: o, loading, error, reload } = useApi("/dashboard/overview", { month, _r: refreshKey });

  // Live updates: new leads / status changes refresh the numbers (debounced).
  const [pending, setPending] = useState(null);
  useRealtimeEvent("dashboard:refresh", () => {
    if (pending) return;
    setPending(setTimeout(() => { setPending(null); setRefreshKey((k) => k + 1); }, 1500));
  });

  const sync = async () => {
    setSyncing(true);
    try {
      if (can("channels.manage")) {
        const channels = await api.get("/channels");
        const configured = channels.filter((c) => c.configured);
        await Promise.all(configured.map((c) => api.post(`/channels/${c.channel}/verify`).catch(() => null)));
        const fresh = await api.get("/channels");
        const ok = fresh.filter((c) => c.status === "CONNECTED").length;
        toast.success(configured.length ? `${ok} of ${fresh.length} channels verified and connected.` : "No channels are configured yet. Add credentials in Settings › Channels.", "Channels synced");
      } else toast.success("Dashboard refreshed.");
      await Promise.all([reloadChannels(), reloadInbox()]);
      setRefreshKey((k) => k + 1);
    } catch (e) {
      toast.error(e);
    } finally {
      setSyncing(false);
    }
  };

  const months = monthOptions();
  return (
    <div>
      <PageHeader
        title="Omnichannel Command Center"
        subtitle="Track month-wise leads and chats across WhatsApp, Instagram, Meta Ads, Gmail and Phone."
        badges={<>
          <Badge tone={connected ? "emerald" : "gray"} dot>{connected ? "Live Stream" : "Reconnecting…"}</Badge>
          <Badge tone="indigo">Viewing: {monthLabel(month)}</Badge>
        </>}
        actions={<>
          <Select value={month} onChange={(e) => setMonth(e.target.value)} className="w-36 font-semibold sm:w-40" aria-label="Month">
            {(months.includes(month) ? months : [month, ...months]).map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
          </Select>
          <form onSubmit={(e) => { e.preventDefault(); if (search.trim()) navigate(`/leads?search=${encodeURIComponent(search.trim())}`); }} className="order-last w-full sm:order-none sm:w-56">
            <Input icon={Search} placeholder="Search leads or chats…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </form>
          <Button variant="primary" icon={RefreshCw} loading={syncing} onClick={sync}>Sync Channels</Button>
        </>}
      />

      {o?.demoLeads > 0 && (
        <div className="mb-5 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p><b>Demo data loaded.</b> {fmtNum(o.demoLeads)} leads in this workspace are fictitious sample records created by the development seed script. Remove them with <code className="rounded bg-amber-100 px-1">npm run db:purge-demo</code> before going live.</p>
        </div>
      )}

      {error ? <Card><ErrorState error={error} onRetry={reload} /></Card> : (
        <div className="dashboard-kpi-grid grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard loading={loading && !o} title={`Total Leads (${monthLabel(month).split(" ")[0]})`} value={fmtNum(o?.totalLeads.value)} sub={<Growth value={o?.totalLeads.growthPct} />} spark={o?.totalLeads.trend} color="#10B981" />
          <KpiCard loading={loading && !o} title="Meta Ads + Instagram" value={fmtNum(o?.metaInstagram.value)} sub={`Meta: ${fmtNum(o?.metaInstagram.meta)} · IG: ${fmtNum(o?.metaInstagram.instagram)}`} spark={o?.metaInstagram.trend} color="#3B82F6" />
          <KpiCard loading={loading && !o} title="WhatsApp + Gmail + Phone" value={fmtNum(o?.whatsappGmailPhone.value)} sub={`WA: ${fmtNum(o?.whatsappGmailPhone.whatsapp)} · GM: ${fmtNum(o?.whatsappGmailPhone.gmail)} · PH: ${fmtNum(o?.whatsappGmailPhone.phone)}`} spark={o?.whatsappGmailPhone.trend} color="#8B5CF6" />
          <KpiCard loading={loading && !o} title="Pipeline Revenue" value={fmtInr(o?.pipelineRevenue.valueInr)} sub={<span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" />Avg response {fmtDuration(o?.pipelineRevenue.avgResponseSeconds)} · {o?.pipelineRevenue.conversionPct ?? 0}% conv.</span>} spark={o?.pipelineRevenue.trend} color="#F59E0B" />
        </div>
      )}

      <div className="dashboard-chart-grid mt-5 grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
        <MonthlyBreakdown month={month} onSelectMonth={setMonth} refreshKey={refreshKey} />
        <ChannelAttribution month={month} refreshKey={refreshKey} />
      </div>

      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-2">
        <LiveOps live={o?.live} loading={loading && !o} />
        <RecentChats refreshKey={refreshKey} />
      </div>
      <p className="mt-4 flex items-center gap-1.5 text-xs text-slate-400"><IndianRupee className="h-3 w-3" />Pipeline revenue is the estimated treatment value of leads created in the month, excluding dropped and invalid leads.</p>
    </div>
  );
}
