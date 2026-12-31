import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowDownUp, Bookmark, Building2, CalendarClock, CheckCircle2, ChevronDown, Download, Edit3, Eye, FileClock, FileText, Filter, Mail, MessageCircle,
  MoreHorizontal, Phone, PlaneLanding, RotateCcw, Send, Star, StickyNote, Trash2, Upload, UserPlus, Users, X,
} from "lucide-react";
import { Badge, Button, Card, ConfirmDialog, cx, EmptyState, ErrorState, Field, Input, Menu, MenuItem, Modal, PageHeader, Pagination, Select, Skeleton, StatCard } from "../../components/ui";
import { ChannelIcon } from "../../components/ChannelIcon";
import { LeadStatusBadge } from "../../components/StatusBadge";
import { CHANNELS, LEAD_STATUSES, STATUS_MAP, TONES } from "../../constants/crm";
import { useAuth } from "../../contexts/AuthContext";
import { useRealtime, useRealtimeEvent } from "../../contexts/RealtimeContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";
import { customerDisplayName, DATE_PRESETS, datePreset, fmtDate, fmtDateTime, fmtNum, timeAgo } from "../../utils/format";
import LeadFormModal from "./LeadFormModal";
import LeadSearchInput from "./LeadSearchInput";
import ImportLeadsModal from "./ImportLeadsModal";
import { AssignHospitalModal, AssignModal, FollowUpModal, NoteModal, StatusModal, useStartConversation } from "./LeadActions";

const CHIP_STATUSES = ["NEW_LEAD", "CONTACTED", "REPORTS_PENDING", "REPORTS_RECEIVED", "TP_PENDING", "TP_SHARED", "VIL_PENDING", "VIL_SHARED", "ARRIVAL", "TREATMENT_IN_PROGRESS", "TREATMENT_DONE", "DROPPED", "INVALID", "DORMANT", "DEAD", "OPTED_OUT"];
const FLAGS = { Mozambique: "🇲🇿", Ethiopia: "🇪🇹", Ghana: "🇬🇭", Cameroon: "🇨🇲", Kenya: "🇰🇪", Liberia: "🇱🇷", Zambia: "🇿🇲", Nigeria: "🇳🇬", Tanzania: "🇹🇿", Uganda: "🇺🇬", India: "🇮🇳", Iraq: "🇮🇶", Bangladesh: "🇧🇩", "South Africa": "🇿🇦", Rwanda: "🇷🇼", Somalia: "🇸🇴", Sudan: "🇸🇩", Oman: "🇴🇲", Yemen: "🇾🇪", Afghanistan: "🇦🇫", Uzbekistan: "🇺🇿" };

const initialFilters = (search = "") => ({ preset: "thisMonth", ...datePreset("thisMonth"), sourceId: "", status: "", country: "", ownerId: "", category: "", campaignId: "", hospitalId: "", search });

function SortHeader({ label, field, sort, setSort }) {
  const active = sort.sortBy === field;
  return (
    <button className={cx("inline-flex items-center gap-1 font-semibold", active ? "text-indigo-700" : "")} onClick={() => setSort({ sortBy: field, sortDir: active && sort.sortDir === "desc" ? "asc" : "desc" })}>
      {label}<ArrowDownUp className={cx("h-3 w-3", active ? "opacity-100" : "opacity-40")} />
    </button>
  );
}

export default function LeadsPage() {
  const { can } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const { channels } = useRealtime();
  const startConversation = useStartConversation();
  const [params] = useSearchParams();
  // Opened from a channel page (/leads?channel=INSTAGRAM): that channel's leads from every date.
  const channelParam = params.get("channel") || "";
  const [filters, setFilters] = useState(() => (channelParam ? { ...initialFilters(params.get("search") ?? ""), preset: "all", from: "", to: "" } : initialFilters(params.get("search") ?? "")));
  const [chip, setChip] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [sort, setSort] = useState({ sortBy: "createdAt", sortDir: "desc" });
  const [selected, setSelected] = useState(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [modal, setModal] = useState(null); // { type, lead }
  const [refresh, setRefresh] = useState(0);
  const [showFilters, setShowFilters] = useState(true);
  // A new key clears what is typed but not searched yet, when all filters are replaced.
  const [searchKey, setSearchKey] = useState(0);
  const { sources = [], treatments = [], hospitals = [], campaigns = [], users = [], countries = [] } = useLookups("sources", "treatments", "hospitals", "campaigns", "users", "countries");
  const categories = useMemo(() => [...new Set(treatments.map((t) => t.category))].sort(), [treatments]);
  const connected = (c) => channels.find((x) => x.channel === c)?.status === "CONNECTED";

  useEffect(() => { const s = params.get("search"); if (s !== null) setFilters((f) => ({ ...f, search: s, preset: "all", from: "", to: "" })); }, [params]);

  const query = {
    from: filters.from, to: filters.to, sourceId: filters.sourceId, country: filters.country, ownerId: filters.ownerId, hospitalId: filters.hospitalId,
    category: filters.category, campaignId: filters.campaignId, search: filters.search, status: chip || filters.status, channel: channelParam || undefined, _r: refresh,
  };
  const listQ = { ...query, page, pageSize, ...sort };
  const { data: rows, meta, loading, error, reload } = useApi("/leads", listQ);
  const { data: summary } = useApi("/leads/summary", { ...query, status: undefined });
  const { data: saved, reload: reloadSaved } = useApi("/saved-filters", { module: "leads" });

  useEffect(() => { setPage(1); setSelected(new Set()); }, [JSON.stringify(query)]); // eslint-disable-line react-hooks/exhaustive-deps
  useRealtimeEvent(["lead:created", "lead:updated", "lead:status", "lead:assigned", "lead:deleted"], () => setRefresh((r) => r + 1), { debounce: 1500 });

  const counts = summary?.counts ?? {};
  const setF = (k) => (e) => setFilters((f) => ({ ...f, [k]: e.target.value }));
  const setPreset = (preset) => setFilters((f) => ({ ...f, preset, ...(preset === "custom" ? {} : datePreset(preset)) }));
  const done = () => { setModal(null); setRefresh((r) => r + 1); };

  const exportAs = async (format) => {
    try { await api.download("/leads", { ...query, ...sort, format }, `leads.${format}`); toast.success("Export downloaded."); }
    catch (e) { toast.error(e); }
  };
  const saveFilter = async (name) => {
    try { await api.post("/saved-filters", { module: "leads", name, filters: { ...filters, chip } }); reloadSaved(); toast.success(`Filter “${name}” saved.`); setModal(null); }
    catch (e) { toast.error(e); }
  };
  const applySaved = (id) => {
    const s = saved?.find((x) => x.id === id);
    if (!s) return;
    const { chip: c = "", ...f } = s.filters;
    setFilters({ ...initialFilters(), ...f }); setChip(c); setSearchKey((k) => k + 1);
  };
  const toggleStar = async (lead) => {
    try { await api.put(`/leads/${lead.id}`, { isStarred: !lead.isStarred }); setRefresh((r) => r + 1); } catch (e) { toast.error(e); }
  };
  const remove = async () => {
    try { await api.del(`/leads/${modal.lead.id}`); toast.success(`Lead ${modal.lead.code} deleted.`); done(); } catch (e) { toast.error(e); }
  };
  const bulk = async (fn, label) => {
    const ids = [...selected];
    const failed = [];
    setBulkBusy(true);
    // A few at a time, so a large selection does not overload the server.
    for (let i = 0; i < ids.length; i += 5) {
      const part = ids.slice(i, i + 5);
      (await Promise.allSettled(part.map(fn))).forEach((r, k) => { if (r.status === "rejected") failed.push(part[k]); });
    }
    setBulkBusy(false);
    const ok = ids.length - failed.length;
    if (ok) toast.success(`${label} ${ok} lead${ok === 1 ? "" : "s"}.`);
    if (failed.length) toast.error(`${failed.length} of ${ids.length} leads failed. They are still selected.`);
    setSelected(new Set(failed)); setModal(null); setRefresh((r) => r + 1);
  };

  const allChecked = rows?.length > 0 && rows.every((r) => selected.has(r.id));
  const growth = summary?.growth;

  return (
    <div>
      <PageHeader
        title="Manage Patient Leads"
        subtitle="Manage enquiries, medical reports, treatment plans, visa letters and patient arrivals."
        actions={<>
          <Select className="w-44 font-semibold" value={filters.preset} onChange={(e) => setPreset(e.target.value)} aria-label="Date period">
            {DATE_PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </Select>
          {can("leads.create") && <Button icon={Upload} onClick={() => setModal({ type: "importCsv" })}>Import CSV</Button>}
          {can("leads.export") && (
            <Menu width="w-44" trigger={<Button icon={Download}>Export<ChevronDown className="h-3.5 w-3.5" /></Button>}>
              <MenuItem icon={FileText} onClick={() => exportAs("csv")}>CSV</MenuItem>
              <MenuItem icon={FileText} onClick={() => exportAs("xlsx")}>Excel (.xlsx)</MenuItem>
            </Menu>
          )}
        </>}
      />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatCard icon={Users} tone="indigo" label="Total Leads" value={fmtNum(summary?.total ?? 0)} sub={growth !== null && growth !== undefined ? <span className={cx("text-xs font-bold", growth >= 0 ? "text-emerald-600" : "text-rose-600")}>{growth >= 0 ? "↑" : "↓"}{Math.abs(growth)}%</span> : null} onClick={() => setChip("")} active={!chip} />
        <StatCard icon={FileClock} tone="amber" label="Reports Pending" value={fmtNum(counts.REPORTS_PENDING ?? 0)} onClick={() => setChip("REPORTS_PENDING")} active={chip === "REPORTS_PENDING"} />
        <StatCard icon={FileText} tone="orange" label="TP Pending" value={fmtNum(counts.TP_PENDING ?? 0)} onClick={() => setChip("TP_PENDING")} active={chip === "TP_PENDING"} />
        <StatCard icon={Send} tone="blue" label="TP Shared" value={fmtNum(counts.TP_SHARED ?? 0)} onClick={() => setChip("TP_SHARED")} active={chip === "TP_SHARED"} />
        <StatCard icon={PlaneLanding} tone="lime" label="Arrivals" value={fmtNum(counts.ARRIVAL ?? 0)} onClick={() => setChip("ARRIVAL")} active={chip === "ARRIVAL"} />
        <StatCard icon={CheckCircle2} tone="emerald" label="Treatment Done" value={fmtNum(counts.TREATMENT_DONE ?? 0)} onClick={() => setChip("TREATMENT_DONE")} active={chip === "TREATMENT_DONE"} />
      </div>

      <Card className="mt-4">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5">
          <button className="flex items-center gap-2 text-[15px] font-bold text-slate-900" onClick={() => setShowFilters((s) => !s)}>
            <Filter className="h-4 w-4 text-indigo-600" />Advanced Filters<ChevronDown className={cx("h-4 w-4 text-slate-400 transition", showFilters && "rotate-180")} />
          </button>
          <div className="flex flex-wrap items-center gap-2">
            {saved?.length > 0 && (
              <Select className="h-8 w-44 text-xs" value="" onChange={(e) => applySaved(e.target.value)} aria-label="Saved filters">
                <option value="">Saved filters…</option>{saved.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            )}
            <Button size="sm" variant="ghost" icon={RotateCcw} className="text-indigo-600" onClick={() => { setFilters(initialFilters()); setChip(""); setSearchKey((k) => k + 1); }}>Reset Filters</Button>
            <Button size="sm" icon={Bookmark} className="text-indigo-600" onClick={() => setModal({ type: "saveFilter" })}>Save Filter</Button>
          </div>
        </div>
        {showFilters && (
          <div className="grid grid-cols-1 gap-x-4 gap-y-3 border-t border-slate-100 px-5 py-4 sm:grid-cols-2 lg:grid-cols-5">
            <Field label="Date Period"><Select value={filters.preset} onChange={(e) => setPreset(e.target.value)}>{DATE_PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</Select></Field>
            <Field label="From Date"><Input type="date" value={filters.from} onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value, preset: "custom" }))} /></Field>
            <Field label="To Date"><Input type="date" value={filters.to} min={filters.from} onChange={(e) => setFilters((f) => ({ ...f, to: e.target.value, preset: "custom" }))} /></Field>
            <Field label="Lead Source"><Select value={filters.sourceId} onChange={setF("sourceId")}><option value="">All Sources</option>{sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
            <Field label="Lead Status"><Select value={filters.status} onChange={(e) => { setChip(""); setF("status")(e); }}><option value="">All Statuses</option>{LEAD_STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</Select></Field>
            <Field label="Country"><Select value={filters.country} onChange={setF("country")}><option value="">All Countries</option>{countries.map((c) => <option key={c}>{c}</option>)}</Select></Field>
            {can("leads.read.all") && <Field label="Lead Owner"><Select value={filters.ownerId} onChange={setF("ownerId")}><option value="">All Owners</option><option value="unassigned">Unassigned</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>}
            <Field label="Hospital"><Select value={filters.hospitalId} onChange={setF("hospitalId")}><option value="">All Hospitals</option>{hospitals.map((hospital) => <option key={hospital.id} value={hospital.id}>{hospital.name}</option>)}</Select></Field>
            <Field label="Treatment Category"><Select value={filters.category} onChange={setF("category")}><option value="">All Categories</option>{categories.map((c) => <option key={c}>{c}</option>)}</Select></Field>
            <Field label="Campaign"><Select value={filters.campaignId} onChange={setF("campaignId")}><option value="">All Campaigns</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <LeadSearchInput key={searchKey} value={filters.search} onSearch={(s) => { setPage(1); setFilters((f) => ({ ...f, search: s })); }} onOpen={(l) => navigate(`/leads/${l.id}`)} />
          </div>
        )}
      </Card>

      <div className="mt-4 flex gap-2 overflow-x-auto pb-1 scroll-thin">
        <button onClick={() => setChip("")} className={cx("whitespace-nowrap rounded-full border px-4 py-1.5 text-sm font-semibold", !chip ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-200 bg-white text-slate-600")}>All ({fmtNum(summary?.total ?? 0)})</button>
        {CHIP_STATUSES.map((s) => {
          const t = TONES[STATUS_MAP[s].tone];
          return (
            <button key={s} onClick={() => setChip(chip === s ? "" : s)} className={cx("whitespace-nowrap rounded-full border px-4 py-1.5 text-sm font-semibold transition", chip === s ? "border-indigo-600 bg-indigo-600 text-white" : t.chip)}>
              {STATUS_MAP[s].short} ({fmtNum(counts[s] ?? 0)})
            </button>
          );
        })}
      </div>

      {selected.size > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-sm">
          <b className="text-indigo-900">{selected.size} selected</b>
          {can("leads.assign") && <Button size="sm" icon={UserPlus} onClick={() => setModal({ type: "bulkAssign" })}>Assign</Button>}
          {can("leads.update") && <Button size="sm" icon={Edit3} onClick={() => setModal({ type: "bulkStatus" })}>Change status</Button>}
          {can("leads.delete") && <Button size="sm" variant="danger-ghost" icon={Trash2} onClick={() => setModal({ type: "bulkDelete" })}>Delete</Button>}
          <button className="ml-auto text-indigo-700" aria-label="Clear selection" onClick={() => setSelected(new Set())}><X className="h-4 w-4" /></button>
        </div>
      )}

      <Card className="mt-3 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1280px] text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50/80 text-xs text-slate-600">
              <tr>
                <th className="w-10 px-4 py-3"><input type="checkbox" className="accent-indigo-600" checked={allChecked} onChange={() => setSelected(allChecked ? new Set() : new Set(rows.map((r) => r.id)))} aria-label="Select all" /></th>
                <th className="w-8" />
                <th className="px-3 py-3"><SortHeader label="Lead Name" field="patientName" sort={sort} setSort={setSort} /></th>
                <th className="px-3 py-3"><SortHeader label="Country" field="country" sort={sort} setSort={setSort} /></th>
                <th className="px-3 py-3 font-semibold">Contact</th>
                <th className="px-3 py-3 font-semibold">Source</th>
                <th className="px-3 py-3"><SortHeader label="Lead Status" field="status" sort={sort} setSort={setSort} /></th>
                <th className="px-3 py-3 font-semibold">Treatment</th>
                <th className="px-3 py-3 font-semibold">Hospital</th>
                <th className="px-3 py-3 font-semibold">Lead Owner</th>
                <th className="px-3 py-3"><SortHeader label="Created On" field="createdAt" sort={sort} setSort={setSort} /></th>
                <th className="px-3 py-3"><SortHeader label="Next Follow-up" field="nextFollowUpAt" sort={sort} setSort={setSort} /></th>
                <th className="px-3 py-3"><SortHeader label="Last Activity" field="lastActivityAt" sort={sort} setSort={setSort} /></th>
                <th className="px-3 py-3 text-center font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && !rows ? Array.from({ length: 6 }).map((_, i) => <tr key={i}><td colSpan={14} className="px-4 py-3"><Skeleton className="h-6" /></td></tr>)
                : error ? <tr><td colSpan={14}><ErrorState error={error} onRetry={reload} /></td></tr>
                : !rows?.length ? <tr><td colSpan={14}><EmptyState title="No leads match these filters" message="Try widening the date period or resetting filters." action={can("leads.create") && <Button variant="primary" onClick={() => setModal({ type: "create" })}>Add a lead</Button>} /></td></tr>
                : rows.map((l) => {
                  const overdue = l.nextFollowUpAt && new Date(l.nextFollowUpAt) < new Date();
                  return (
                    <tr key={l.id} className={cx("hover:bg-slate-50/70", selected.has(l.id) && "bg-indigo-50/40")}>
                      <td className="px-4 py-3"><input type="checkbox" className="accent-indigo-600" checked={selected.has(l.id)} onChange={() => setSelected((s) => { const n = new Set(s); n.has(l.id) ? n.delete(l.id) : n.add(l.id); return n; })} aria-label={`Select ${customerDisplayName(l.patient)}`} /></td>
                      <td><button onClick={() => toggleStar(l)} aria-label="Star"><Star className={cx("h-4 w-4", l.isStarred ? "fill-amber-400 text-amber-400" : "text-slate-300 hover:text-slate-400")} /></button></td>
                      <td className="px-3 py-3">
                        <Link to={`/leads/${l.id}`} className="whitespace-nowrap font-bold text-indigo-700 hover:underline">{customerDisplayName(l.patient)}</Link>
                        <div className="flex items-center gap-1.5 whitespace-nowrap text-[11px] text-slate-400">{l.code}{l.isDemo && <span className="rounded bg-amber-100 px-1 font-semibold text-amber-700">DEMO</span>}</div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-slate-700">{l.patient.country ? <>{FLAGS[l.patient.country] ?? "🌍"} {l.patient.country}</> : "—"}</td>
                      <td className="px-3 py-3 text-xs text-slate-600"><div className="whitespace-nowrap">{l.patient.phone ?? "—"}</div><div className="max-w-[160px] truncate text-slate-400">{l.patient.email}</div></td>
                      <td className="whitespace-nowrap px-3 py-3"><span className="flex items-center gap-1.5 text-slate-700"><ChannelIcon channel={l.channel} />{l.source?.name ?? CHANNELS[l.channel]?.label}</span></td>
                      <td className="px-3 py-3"><LeadStatusBadge status={l.status} /></td>
                      <td className="max-w-[160px] truncate px-3 py-3 text-slate-700" title={l.treatment?.name}>{l.treatment?.name ?? "—"}</td>
                      <td className="max-w-[180px] truncate px-3 py-3 text-slate-700" title={l.hospital?.name}>{l.hospital?.name ?? <span className="text-slate-400">Not assigned</span>}</td>
                      <td className="whitespace-nowrap px-3 py-3 text-slate-700">{l.owner?.name ?? <span className="text-slate-400">Unassigned</span>}</td>
                      <td className="whitespace-nowrap px-3 py-3 text-xs text-slate-600">{fmtDateTime(l.createdAt)}</td>
                      <td className={cx("whitespace-nowrap px-3 py-3 text-xs", overdue ? "font-semibold text-rose-600" : "text-slate-600")}>{l.nextFollowUpAt ? fmtDate(l.nextFollowUpAt) : "—"}{overdue && " · overdue"}</td>
                      <td className="max-w-[170px] px-3 py-3 text-xs text-slate-500"><div className="truncate" title={l.activities?.[0]?.description}>{l.activities?.[0]?.description ?? "—"}</div><div className="text-slate-400">{timeAgo(l.lastActivityAt)}</div></td>
                      <td className="px-3 py-3">
                        <div className="flex items-center justify-center gap-0.5">
                          <button className="rounded-lg p-1.5 hover:bg-emerald-50 disabled:opacity-30" disabled={!connected("WHATSAPP") || !l.patient.phone} title={connected("WHATSAPP") ? "Send WhatsApp message" : "WhatsApp is not connected"} onClick={() => startConversation(l, "WHATSAPP")}><MessageCircle className="h-4 w-4 text-emerald-600" /></button>
                          {connected("GMAIL")
                            ? <button className="rounded-lg p-1.5 hover:bg-blue-50 disabled:opacity-30" disabled={!l.patient.email} title="Send email via Gmail" onClick={() => startConversation(l, "GMAIL")}><Mail className="h-4 w-4 text-blue-600" /></button>
                            : <a className={cx("rounded-lg p-1.5 hover:bg-blue-50", !l.patient.email && "pointer-events-none opacity-30")} href={l.patient.email ? `mailto:${l.patient.email}` : undefined} title="Email (opens your mail app – Gmail not connected)"><Mail className="h-4 w-4 text-blue-600" /></a>}
                          <a className={cx("rounded-lg p-1.5 hover:bg-violet-50", !l.patient.phone && "pointer-events-none opacity-30")} href={l.patient.phone ? `tel:${l.patient.phone}` : undefined} title="Call patient"><Phone className="h-4 w-4 text-violet-600" /></a>
                          <Menu trigger={<button className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" aria-label="More actions"><MoreHorizontal className="h-4 w-4" /></button>}>
                            <MenuItem icon={Eye} onClick={() => navigate(`/leads/${l.id}`)}>View patient</MenuItem>
                            {can("leads.update") && <MenuItem icon={Edit3} onClick={() => setModal({ type: "edit", lead: l })}>Edit lead</MenuItem>}
                            {can("leads.update") && <MenuItem icon={Building2} onClick={() => setModal({ type: "hospital", lead: l })}>Assign hospital</MenuItem>}
                            {can("leads.assign") && <MenuItem icon={UserPlus} onClick={() => setModal({ type: "assign", lead: l })}>Assign employee</MenuItem>}
                            {can("leads.update") && <MenuItem icon={ArrowDownUp} onClick={() => setModal({ type: "status", lead: l })}>Update status</MenuItem>}
                            <MenuItem icon={StickyNote} onClick={() => setModal({ type: "note", lead: l })}>Add note</MenuItem>
                            {can("followups.manage") && <MenuItem icon={CalendarClock} onClick={() => setModal({ type: "followup", lead: l })}>Schedule follow-up</MenuItem>}
                            <MenuItem icon={Phone} onClick={() => startConversation(l, "PHONE")} disabled={!l.patient.phone}>Log a call</MenuItem>
                            {can("leads.delete") && <MenuItem icon={Trash2} danger onClick={() => setModal({ type: "delete", lead: l })}>Delete lead</MenuItem>}
                          </Menu>
                        </div>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
        <div className="border-t border-slate-100"><Pagination meta={meta} onPage={setPage} pageSize={pageSize} onPageSize={(n) => { setPageSize(n); setPage(1); }} label="leads" /></div>
      </Card>

      <LeadFormModal open={modal?.type === "create" || modal?.type === "edit"} lead={modal?.type === "edit" ? modal.lead : undefined} onClose={() => setModal(null)} onSaved={done} />
      <StatusModal open={modal?.type === "status"} lead={modal?.lead} onClose={() => setModal(null)} onSaved={done} />
      <AssignModal open={modal?.type === "assign"} lead={modal?.lead} onClose={() => setModal(null)} onSaved={done} />
      {modal?.type === "hospital" && <AssignHospitalModal lead={modal.lead} onClose={() => setModal(null)} onSaved={done} />}
      <NoteModal open={modal?.type === "note"} lead={modal?.lead} onClose={() => setModal(null)} onSaved={done} />
      <FollowUpModal open={modal?.type === "followup"} lead={modal?.lead} onClose={() => setModal(null)} onSaved={done} />
      <ConfirmDialog open={modal?.type === "delete"} onClose={() => setModal(null)} onConfirm={remove} danger title="Delete lead?" confirmLabel="Delete lead"
        message={<>This removes <b>{customerDisplayName(modal?.lead?.patient)}</b> ({modal?.lead?.code}) from all lists and cancels its pending follow-ups. The action is recorded in the audit log.</>} />
      <ConfirmDialog open={modal?.type === "bulkDelete"} onClose={() => { if (!bulkBusy) setModal(null); }} loading={bulkBusy} danger
        title={`Delete ${selected.size} lead${selected.size === 1 ? "" : "s"}?`} confirmLabel={`Delete ${selected.size} lead${selected.size === 1 ? "" : "s"}`}
        onConfirm={() => bulk((id) => api.del(`/leads/${id}`), "Deleted")}
        message={<>This removes <b>{selected.size} selected lead{selected.size === 1 ? "" : "s"}</b> from all lists, including any selected on other pages, and cancels their pending follow-ups. Each deletion is recorded in the audit log.</>} />
      <SaveFilterModal open={modal?.type === "saveFilter"} onClose={() => setModal(null)} onSave={saveFilter} />
      <ImportLeadsModal open={modal?.type === "importCsv"} onClose={() => setModal(null)} onDone={() => setRefresh((r) => r + 1)} />
      <BulkAssignModal open={modal?.type === "bulkAssign"} users={users} count={selected.size} onClose={() => setModal(null)} onSave={(ownerId) => bulk((id) => api.post(`/leads/${id}/assign`, { ownerId: ownerId || null }), "Assigned")} />
      <BulkStatusModal open={modal?.type === "bulkStatus"} count={selected.size} onClose={() => setModal(null)} onSave={(status, lostReason) => bulk((id) => api.patch(`/leads/${id}/status`, { status, lostReason: lostReason || undefined, note: "Bulk update" }), "Updated")} />
    </div>
  );
}

function SaveFilterModal({ open, onClose, onSave }) {
  const [name, setName] = useState("");
  useEffect(() => { if (open) setName(""); }, [open]);
  return (
    <Modal open={open} onClose={onClose} size="sm" title="Save current filters" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" disabled={!name.trim()} onClick={() => onSave(name.trim())}>Save</Button></>}>
      <Field label="Filter name"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. My overdue Mozambique leads" /></Field>
    </Modal>
  );
}
function BulkAssignModal({ open, onClose, onSave, users, count }) {
  const [ownerId, setOwnerId] = useState("");
  return (
    <Modal open={open} onClose={onClose} size="sm" title={`Assign ${count} leads`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" onClick={() => onSave(ownerId)}>Assign</Button></>}>
      <Field label="Lead owner"><Select value={ownerId} onChange={(e) => setOwnerId(e.target.value)}><option value="">Unassigned</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
    </Modal>
  );
}
function BulkStatusModal({ open, onClose, onSave, count }) {
  const [status, setStatus] = useState("CONTACTED");
  const [reason, setReason] = useState("");
  return (
    <Modal open={open} onClose={onClose} size="sm" title={`Change status of ${count} leads`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" disabled={status === "DROPPED" && !reason} onClick={() => onSave(status, reason)}>Update</Button></>}>
      <div className="space-y-3">
        <Field label="New status"><Select value={status} onChange={(e) => setStatus(e.target.value)}>{LEAD_STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</Select></Field>
        {status === "DROPPED" && <Field label="Reason" required><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
        <Badge tone="amber">Each change is recorded in the lead's history</Badge>
      </div>
    </Modal>
  );
}
