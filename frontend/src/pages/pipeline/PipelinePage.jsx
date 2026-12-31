import { useState } from "react";
import { Link } from "react-router-dom";
import { CalendarClock, Globe2, GripVertical, RotateCcw, Stethoscope, UserRound } from "lucide-react";
import { Button, Card, cx, ErrorState, Field, PageHeader, Select, Skeleton } from "../../components/ui";
import { ChannelIcon } from "../../components/ChannelIcon";
import { STATUS_MAP, TONES } from "../../constants/crm";
import { useAuth } from "../../contexts/AuthContext";
import { useRealtimeEvent } from "../../contexts/RealtimeContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";
import { customerDisplayName, fmtDate, fmtInr, fmtNum } from "../../utils/format";
import { StatusModal } from "../leads/LeadActions";

function LeadCard({ lead, draggable, onDragStart }) {
  const overdue = lead.nextFollowUpAt && new Date(lead.nextFollowUpAt) < new Date();
  return (
    <div draggable={draggable} onDragStart={onDragStart} className={cx("group rounded-xl border border-slate-200 bg-white p-3 shadow-sm transition hover:border-indigo-200 hover:shadow-md", draggable && "cursor-grab active:cursor-grabbing")}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <Link to={`/leads/${lead.id}`} className="block truncate text-sm font-bold text-slate-900 hover:text-indigo-700">{customerDisplayName(lead.patient)}</Link>
          <p className="text-[11px] text-slate-400">{lead.code}</p>
        </div>
        <ChannelIcon channel={lead.channel} className="h-4 w-4 shrink-0" />
        {draggable && <GripVertical className="h-4 w-4 shrink-0 text-slate-300 group-hover:text-slate-400" />}
      </div>
      <div className="mt-2 space-y-1 text-xs text-slate-600">
        <p className="flex items-center gap-1.5 truncate"><Stethoscope className="h-3.5 w-3.5 text-slate-400" />{lead.treatment?.name ?? "Treatment not set"}</p>
        <p className="flex items-center gap-1.5"><Globe2 className="h-3.5 w-3.5 text-slate-400" />{lead.patient.country ?? "—"}</p>
        <p className="flex items-center gap-1.5"><UserRound className="h-3.5 w-3.5 text-slate-400" />{lead.owner?.name ?? "Unassigned"}</p>
        <p className={cx("flex items-center gap-1.5", overdue && "font-semibold text-rose-600")}><CalendarClock className="h-3.5 w-3.5 text-slate-400" />{lead.nextFollowUpAt ? `${fmtDate(lead.nextFollowUpAt)}${overdue ? " · overdue" : ""}` : "No follow-up"}</p>
      </div>
      {lead.estimatedValueInr && <p className="mt-2 text-xs font-bold text-slate-800">{fmtInr(lead.estimatedValueInr)}</p>}
    </div>
  );
}

export default function PipelinePage() {
  const { can } = useAuth();
  const toast = useToast();
  const [filters, setFilters] = useState({ ownerId: "", treatmentId: "", country: "", sourceId: "" });
  const [refresh, setRefresh] = useState(0);
  const [dragOver, setDragOver] = useState(null);
  const [pendingDrop, setPendingDrop] = useState(null);
  const { users = [], treatments = [], countries = [], sources = [] } = useLookups("users", "treatments", "countries", "sources");
  const { data: columns, setData, loading, error, reload } = useApi("/leads/pipeline", { ...filters, perColumn: 60, _r: refresh });
  const canMove = can("leads.update");
  useRealtimeEvent(["lead:created", "lead:status", "lead:assigned", "lead:deleted"], () => setRefresh((r) => r + 1), { debounce: 1500 });

  const move = async (lead, from, to) => {
    if (from === to) return;
    if (to === "DROPPED") return setPendingDrop({ lead, to });
    // Optimistic update, rolled back on failure.
    const prev = columns;
    setData((cols) => cols.map((c) => c.status === from ? { ...c, count: c.count - 1, items: c.items.filter((i) => i.id !== lead.id) } : c.status === to ? { ...c, count: c.count + 1, items: [{ ...lead, status: to }, ...c.items] } : c));
    try {
      await api.patch(`/leads/${lead.id}/status`, { status: to, note: "Moved on pipeline board" });
      toast.success(`${customerDisplayName(lead.patient)} → ${STATUS_MAP[to].short}`);
    } catch (e) {
      setData(prev);
      toast.error(e);
    }
  };

  const onDrop = (e, status) => {
    e.preventDefault();
    setDragOver(null);
    try {
      const { id, from } = JSON.parse(e.dataTransfer.getData("application/json"));
      const lead = columns.find((c) => c.status === from)?.items.find((i) => i.id === id);
      if (lead) move(lead, from, status);
    } catch { /* ignore foreign drops */ }
  };
  const set = (k) => (e) => setFilters((f) => ({ ...f, [k]: e.target.value }));
  const totalOpen = (columns ?? []).filter((c) => !["DROPPED", "INVALID", "TREATMENT_DONE", "DORMANT", "DEAD", "OPTED_OUT"].includes(c.status)).reduce((s, c) => s + c.valueInr, 0);

  return (
    <div>
      <PageHeader title="Patient Pipeline" subtitle={`Drag patients between stages to update their status. Every move is recorded in the lead history. Open pipeline: ${fmtInr(totalOpen)}.`} />
      <Card className="mb-4 p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {can("leads.read.all") && <Field label="Owner"><Select value={filters.ownerId} onChange={set("ownerId")}><option value="">All owners</option><option value="unassigned">Unassigned</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>}
          <Field label="Treatment"><Select value={filters.treatmentId} onChange={set("treatmentId")}><option value="">All treatments</option>{treatments.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></Field>
          <Field label="Country"><Select value={filters.country} onChange={set("country")}><option value="">All countries</option>{countries.map((c) => <option key={c}>{c}</option>)}</Select></Field>
          <Field label="Source"><Select value={filters.sourceId} onChange={set("sourceId")}><option value="">All sources</option>{sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
          <div className="flex items-end"><Button icon={RotateCcw} variant="ghost" onClick={() => setFilters({ ownerId: "", treatmentId: "", country: "", sourceId: "" })}>Reset</Button></div>
        </div>
      </Card>

      {error ? <Card><ErrorState error={error} onRetry={reload} /></Card> : (
        <div className="-mx-4 overflow-x-auto px-4 pb-4 scroll-thin sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
          <div className="flex gap-3">
            {(loading && !columns ? Array.from({ length: 6 }) : columns).map((col, i) => {
              if (!col) return <Skeleton key={i} className="h-[520px] w-72 shrink-0" />;
              const tone = TONES[STATUS_MAP[col.status].tone];
              return (
                <section key={col.status} onDragOver={(e) => { if (canMove) { e.preventDefault(); setDragOver(col.status); } }} onDragLeave={() => setDragOver((d) => (d === col.status ? null : d))} onDrop={(e) => onDrop(e, col.status)}
                  className={cx("flex max-h-[calc(100vh-280px)] min-h-[420px] w-72 shrink-0 flex-col rounded-2xl border bg-slate-100/70 transition", dragOver === col.status ? "border-indigo-400 bg-indigo-50/60" : "border-slate-200")}
                  aria-label={col.label}>
                  <header className="flex items-center justify-between gap-2 px-3 py-3">
                    <span className="flex items-center gap-2 text-sm font-bold text-slate-800"><span className={cx("h-2.5 w-2.5 rounded-full", tone.dot)} />{STATUS_MAP[col.status].short}</span>
                    <span className="flex items-center gap-1.5 text-xs"><span className="rounded-full bg-white px-2 py-0.5 font-bold text-slate-700">{fmtNum(col.count)}</span></span>
                  </header>
                  <p className="-mt-2 px-3 pb-2 text-[11px] text-slate-500">{fmtInr(col.valueInr)}</p>
                  <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 pb-2 scroll-thin">
                    {col.items.map((lead) => (
                      <LeadCard key={lead.id} lead={lead} draggable={canMove} onDragStart={(e) => { e.dataTransfer.setData("application/json", JSON.stringify({ id: lead.id, from: col.status })); e.dataTransfer.effectAllowed = "move"; }} />
                    ))}
                    {!col.items.length && <p className="px-2 py-6 text-center text-xs text-slate-400">Drop leads here</p>}
                    {col.count > col.items.length && <Link to={`/leads?search=`} className="block py-2 text-center text-xs font-semibold text-indigo-600">+{fmtNum(col.count - col.items.length)} more in Manage Leads</Link>}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      )}
      <StatusModal open={!!pendingDrop} lead={pendingDrop?.lead} initialStatus={pendingDrop?.to} onClose={() => setPendingDrop(null)} onSaved={() => { setPendingDrop(null); setRefresh((r) => r + 1); }} />
    </div>
  );
}
