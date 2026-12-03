import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend, Line, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CheckCircle2, Clock, Download, PercentCircle, TrendingDown, Users, Wallet, XCircle } from "lucide-react";
import { Button, Card, CardHeader, EmptyState, ErrorState, Input, Menu, MenuItem, PageHeader, Select, Skeleton, StatCard } from "../../components/ui";
import { ChannelIcon } from "../../components/ChannelIcon";
import { CHANNELS, DASHBOARD_CHANNELS } from "../../constants/crm";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { usePrefersReducedMotion } from "../../hooks/usePrefersReducedMotion";
import { api } from "../../services/api";
import { DATE_PRESETS, datePreset, fmtDuration, fmtInr, fmtNum } from "../../utils/format";

const FU_LABEL = { CALL: "Call", WHATSAPP: "WhatsApp", EMAIL: "Email", MEETING: "Meeting", VIDEO_CALL: "Video call", OTHER: "Other" };
const PIE = ["#6366F1", "#22C55E", "#F59E0B", "#EC4899", "#0EA5E9", "#8B5CF6", "#EF4444", "#14B8A6"];

function ExportMenu({ path, params, name }) {
  const toast = useToast();
  const go = async (format) => { try { await api.download(path, { ...params, format }, `${name}.${format}`); } catch (e) { toast.error(e); } };
  return (
    <Menu width="w-40" trigger={<Button size="sm" icon={Download}>Export</Button>}>
      <MenuItem onClick={() => go("csv")}>CSV</MenuItem>
      <MenuItem onClick={() => go("xlsx")}>Excel (.xlsx)</MenuItem>
    </Menu>
  );
}

function Section({ title, subtitle, path, params, name, children, loading, error, reload, empty }) {
  return (
    <Card className="app-chart-section flex flex-col">
      <CardHeader title={title} subtitle={subtitle} actions={path && <ExportMenu path={path} params={params} name={name} />} />
      <div className="flex-1 p-5">{loading ? <Skeleton className="h-64" /> : error ? <ErrorState error={error} onRetry={reload} /> : empty ? <EmptyState title="No data for this period" /> : children}</div>
    </Card>
  );
}

const Th = ({ children, right }) => <th className={`px-3 py-2.5 text-xs font-semibold text-slate-500 ${right ? "text-right" : ""}`}>{children}</th>;
const Td = ({ children, right, bold }) => <td className={`px-3 py-2.5 ${right ? "text-right tabular-nums" : ""} ${bold ? "font-semibold text-slate-900" : "text-slate-700"}`}>{children}</td>;

export default function ReportsPage() {
  const [preset, setPreset] = useState("thisYear");
  const [range, setRange] = useState(datePreset("thisYear"));
  const [year, setYear] = useState(new Date().getFullYear());
  const reducedMotion = usePrefersReducedMotion();
  const p = { from: range.from, to: range.to };
  const overview = useApi("/reports/overview", p);
  const channels = useApi("/reports/channels", p);
  const countries = useApi("/reports/countries", p);
  const treatments = useApi("/reports/treatments", p);
  const employees = useApi("/reports/employees", p);
  const monthly = useApi("/reports/monthly", { year });
  const o = overview.data;
  const changePreset = (k) => { setPreset(k); if (k !== "custom") setRange(datePreset(k)); };
  const years = Array.from({ length: 5 }, (_, i) => new Date().getFullYear() - i);

  return (
    <div>
      <PageHeader title="Reports & Analytics" subtitle="Performance across channels, countries, treatments, campaigns and your team – calculated live from CRM records."
        actions={<>
          <Select className="w-40" value={preset} onChange={(e) => changePreset(e.target.value)}>{DATE_PRESETS.filter((d) => d.key !== "all").map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}</Select>
          <Input type="date" className="w-40" value={range.from} onChange={(e) => { setPreset("custom"); setRange((r) => ({ ...r, from: e.target.value })); }} aria-label="From" />
          <Input type="date" className="w-40" value={range.to} min={range.from} onChange={(e) => { setPreset("custom"); setRange((r) => ({ ...r, to: e.target.value })); }} aria-label="To" />
        </>} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatCard icon={Users} tone="indigo" label="Total leads" value={o ? fmtNum(o.totalLeads) : "—"} sub={o?.growthPct != null ? <span className={`text-xs font-bold ${o.growthPct >= 0 ? "text-emerald-600" : "text-rose-600"}`}>{o.growthPct >= 0 ? "+" : ""}{o.growthPct}%</span> : null} />
        <StatCard icon={PercentCircle} tone="emerald" label="Conversion rate" value={o ? `${o.conversionPct}%` : "—"} sub={o ? <span className="text-xs text-slate-400">{fmtNum(o.converted)} arrived</span> : null} />
        <StatCard icon={CheckCircle2} tone="lime" label="Treatment done" value={o ? fmtNum(o.treatmentDone) : "—"} sub={o ? <span className="text-xs text-slate-400">{o.treatmentCompletionPct}% of arrivals</span> : null} />
        <StatCard icon={Wallet} tone="amber" label="Pipeline revenue" value={o ? fmtInr(o.pipelineRevenueInr) : "—"} />
        <StatCard icon={Clock} tone="sky" label="Avg first response" value={o ? fmtDuration(o.avgResponseSeconds) : "—"} />
        <StatCard icon={XCircle} tone="rose" label="Dropped" value={o ? fmtNum(o.dropped) : "—"} sub={o ? <span className="text-xs text-slate-400">{o.dropRatePct}% · {fmtNum(o.invalid)} invalid</span> : null} />
      </div>

      <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-2">
        <Section title="Monthly growth" subtitle="Leads per month by channel, with conversions" path="/reports/monthly" params={{ year }} name={`monthly-${year}`} loading={monthly.loading && !monthly.data} error={monthly.error} reload={monthly.reload}>
          <div className="mb-2 flex justify-end"><Select className="h-8 w-28 text-xs" value={year} onChange={(e) => setYear(Number(e.target.value))}>{years.map((y) => <option key={y}>{y}</option>)}</Select></div>
          <div className="h-72">
            <ResponsiveContainer>
              <ComposedChart data={monthly.data ?? []} margin={{ left: -16, right: 8 }}>
                <CartesianGrid vertical={false} stroke="#F1F5F9" />
                <XAxis dataKey="month" tickFormatter={(m) => m.split(" ")[0]} tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={{ borderRadius: 12, fontSize: 12 }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                {DASHBOARD_CHANNELS.map((c, i) => <Bar key={c} dataKey={c} name={CHANNELS[c].label} stackId="a" fill={CHANNELS[c].color} radius={i === 4 ? [6, 6, 0, 0] : 0} maxBarSize={36} isAnimationActive={!reducedMotion} animationBegin={i * 100} animationDuration={850} animationEasing="ease-out" />)}
                <Line dataKey="converted" name="Converted" stroke="#0F172A" strokeWidth={2} dot={{ r: 3 }} isAnimationActive={!reducedMotion} animationBegin={500} animationDuration={900} animationEasing="ease-out" />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </Section>

        <Section title="Leads by channel" path="/reports/channels" params={p} name="channels" loading={channels.loading && !channels.data} error={channels.error} reload={channels.reload} empty={channels.data && !channels.data.some((c) => c.leads)}>
          <table className="w-full text-sm">
            <thead className="border-b border-slate-100"><tr><Th>Channel</Th><Th right>Leads</Th><Th right>Share</Th><Th right>Converted</Th><Th right>Conv. %</Th><Th right>Pipeline</Th></tr></thead>
            <tbody className="divide-y divide-slate-50">
              {(channels.data ?? []).map((c) => (
                <tr key={c.channel}>
                  <Td><span className="flex items-center gap-2"><ChannelIcon channel={c.channel} />{CHANNELS[c.channel]?.label}</span></Td>
                  <Td right bold>{fmtNum(c.leads)}</Td>
                  <Td right><span className="inline-flex items-center gap-2"><span className="hidden h-1.5 w-16 rounded-full bg-slate-100 sm:inline-block"><span className="block h-full rounded-full" style={{ width: `${c.sharePct}%`, background: CHANNELS[c.channel]?.color }} /></span>{c.sharePct}%</span></Td>
                  <Td right>{fmtNum(c.converted)}</Td><Td right>{c.conversionPct}%</Td><Td right>{fmtInr(c.revenueInr)}</Td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section title="Leads by country" path="/reports/countries" params={p} name="countries" loading={countries.loading && !countries.data} error={countries.error} reload={countries.reload} empty={countries.data && !countries.data.length}>
          <div className="h-72">
            <ResponsiveContainer>
              <BarChart data={(countries.data ?? []).slice(0, 10)} layout="vertical" margin={{ left: 20, right: 16 }}>
                <CartesianGrid horizontal={false} stroke="#F1F5F9" />
                <XAxis type="number" tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} />
                <YAxis type="category" dataKey="country" width={90} tick={{ fontSize: 12, fill: "#334155" }} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={{ borderRadius: 12, fontSize: 12 }} formatter={(v, n) => [fmtNum(v), n === "leads" ? "Leads" : "Converted"]} />
                <Bar dataKey="leads" fill="#6366F1" radius={[0, 6, 6, 0]} maxBarSize={18} isAnimationActive={!reducedMotion} animationDuration={850} animationEasing="ease-out" />
                <Bar dataKey="converted" fill="#10B981" radius={[0, 6, 6, 0]} maxBarSize={18} isAnimationActive={!reducedMotion} animationBegin={180} animationDuration={850} animationEasing="ease-out" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Section>

        <Section title="Follow-up performance & drop reasons" loading={overview.loading && !o} error={overview.error} reload={overview.reload}>
          {o && (
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <div>
                <dl className="grid grid-cols-2 gap-3 text-sm">
                  {[["Scheduled", o.followUps.total], ["Completed", o.followUps.completed], ["Completion rate", `${o.followUps.completionPct}%`], ["Overdue", o.followUps.overdue], ["On time", o.followUps.onTime], ["Late", o.followUps.late]].map(([k, v]) => (
                    <div key={k} className="rounded-xl bg-slate-50 p-3"><dt className="text-xs text-slate-500">{k}</dt><dd className="text-lg font-extrabold text-slate-900">{typeof v === "number" ? fmtNum(v) : v}</dd></div>
                  ))}
                </dl>
                <p className="mt-3 text-xs text-slate-500">By type: {o.followUps.byType.map((t) => `${FU_LABEL[t.type]} ${t.count}`).join(" · ") || "—"}</p>
              </div>
              <div>
                <p className="mb-1 text-xs font-bold uppercase text-slate-400"><TrendingDown className="mr-1 inline h-3.5 w-3.5" />Why leads were dropped</p>
                {!o.dropReasons.length ? <p className="text-sm text-slate-500">No dropped leads.</p> : (
                  <div className="h-56">
                    <ResponsiveContainer>
                      <PieChart>
                        <Pie data={o.dropReasons} dataKey="count" nameKey="reason" innerRadius={45} outerRadius={75} paddingAngle={2} isAnimationActive={!reducedMotion} animationBegin={120} animationDuration={900} animationEasing="ease-out">{o.dropReasons.map((_, i) => <Cell key={i} fill={PIE[i % PIE.length]} />)}</Pie>
                        <Tooltip contentStyle={{ borderRadius: 12, fontSize: 12 }} />
                        <Legend wrapperStyle={{ fontSize: 11 }} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>
            </div>
          )}
        </Section>
      </div>

      <div className="mt-5 space-y-5">
        <Section title="Employee performance" subtitle="Leads owned, response times, conversions and follow-up discipline" path="/reports/employees" params={p} name="employees" loading={employees.loading && !employees.data} error={employees.error} reload={employees.reload} empty={employees.data && !employees.data.length}>
          <div className="-mx-5 overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="border-b border-slate-100"><tr><Th>Employee</Th><Th right>Leads</Th><Th right>Contacted</Th><Th right>Converted</Th><Th right>Conv. %</Th><Th right>Done</Th><Th right>Dropped</Th><Th right>Avg response</Th><Th right>Follow-ups done</Th><Th right>Overdue</Th><Th right>Messages</Th><Th right>Pipeline</Th></tr></thead>
              <tbody className="divide-y divide-slate-50">
                {(employees.data ?? []).map((e) => (
                  <tr key={e.userId}>
                    <Td><b className="text-slate-900">{e.name}</b><div className="text-xs text-slate-400">{e.role}</div></Td>
                    <Td right bold>{fmtNum(e.leads)}</Td><Td right>{fmtNum(e.contacted)}</Td><Td right>{fmtNum(e.converted)}</Td><Td right>{e.conversionPct}%</Td>
                    <Td right>{fmtNum(e.treatmentDone)}</Td><Td right>{fmtNum(e.dropped)}</Td><Td right>{fmtDuration(e.avgResponseSeconds)}</Td>
                    <Td right>{fmtNum(e.followUpsCompleted)}</Td><Td right><span className={e.followUpsOverdue ? "font-semibold text-rose-600" : ""}>{fmtNum(e.followUpsOverdue)}</span></Td>
                    <Td right>{fmtNum(e.messagesSent)}</Td><Td right>{fmtInr(e.revenueInr)}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          <Section title="Treatments" path="/reports/treatments" params={p} name="treatments" loading={treatments.loading && !treatments.data} error={treatments.error} reload={treatments.reload} empty={treatments.data && !treatments.data.length}>
            <div className="-mx-5 max-h-96 overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 border-b border-slate-100 bg-white"><tr><Th>Treatment</Th><Th right>Leads</Th><Th right>Converted</Th><Th right>Done</Th><Th right>Pipeline</Th></tr></thead>
                <tbody className="divide-y divide-slate-50">{(treatments.data ?? []).map((t) => <tr key={t.treatment}><Td><b className="text-slate-900">{t.treatment}</b><div className="text-xs text-slate-400">{t.category}</div></Td><Td right bold>{fmtNum(t.leads)}</Td><Td right>{fmtNum(t.converted)} ({t.conversionPct}%)</Td><Td right>{fmtNum(t.treatmentDone)}</Td><Td right>{fmtInr(t.revenueInr)}</Td></tr>)}</tbody>
              </table>
            </div>
          </Section>
          <Section title="Campaign performance" path="/reports/campaigns" params={p} name="campaigns" loading={overview.loading && !o} error={overview.error} reload={overview.reload} empty={o && !o.campaigns.length}>
            <div className="-mx-5 overflow-x-auto">
              <table className="w-full min-w-[560px] text-sm">
                <thead className="border-b border-slate-100"><tr><Th>Campaign</Th><Th right>Budget</Th><Th right>Leads</Th><Th right>Cost / lead</Th><Th right>Converted</Th><Th right>Pipeline</Th></tr></thead>
                <tbody className="divide-y divide-slate-50">{(o?.campaigns ?? []).map((c) => <tr key={c.campaignId}><Td><span className="flex items-center gap-2"><ChannelIcon channel={c.channel} /><b className="text-slate-900">{c.name}</b></span></Td><Td right>{c.budgetInr ? fmtInr(c.budgetInr) : "—"}</Td><Td right bold>{fmtNum(c.leads)}</Td><Td right>{c.costPerLeadInr ? fmtInr(c.costPerLeadInr) : "—"}</Td><Td right>{fmtNum(c.converted)} ({c.conversionPct}%)</Td><Td right>{fmtInr(c.revenueInr)}</Td></tr>)}</tbody>
              </table>
            </div>
          </Section>
        </div>
      </div>
    </div>
  );
}
