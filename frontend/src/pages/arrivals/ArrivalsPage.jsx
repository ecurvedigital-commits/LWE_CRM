import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { BedDouble, CalendarClock, CheckCircle2, Edit3, Hotel, Megaphone, Plane, PlaneLanding, PlaneTakeoff, Plus, Search, Stethoscope } from "lucide-react";
import { Button, Card, Checkbox, cx, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Pagination, Select, Skeleton, StatCard, Textarea } from "../../components/ui";
import { ArrivalStatusBadge } from "../../components/StatusBadge";
import { ARRIVAL_STATUSES } from "../../constants/crm";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi, useDebounce } from "../../hooks/useApi";
import { useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";
import { fmtDate, isoDate } from "../../utils/format";
import { LeadPickerModal } from "../followups/FollowUpsPage";
import BroadcastModal from "../automations/BroadcastModal";

/** Date → value for <input type="datetime-local"> in the browser's time zone. */
const localDateTime = (d) => {
  if (!d) return "";
  const x = new Date(d);
  return new Date(x.getTime() - x.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

function ArrivalModal({ open, onClose, arrival, lead, onSaved }) {
  const toast = useToast();
  const { hospitals = [], users = [] } = useLookups("hospitals", "users");
  const [f, setF] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    const a = arrival ?? {};
    setF({
      status: a.status ?? "EXPECTED", expectedArrivalDate: a.expectedArrivalDate ? isoDate(a.expectedArrivalDate) : isoDate(new Date(Date.now() + 14 * 86400000)),
      hospitalId: a.hospitalId ?? "", coordinatorId: a.coordinatorId ?? "", flightDetails: a.flightDetails ?? "", pickupArranged: !!a.pickupArranged,
      accommodation: a.accommodation ?? "", attendants: a.attendants ?? 0, admissionDate: a.admissionDate ? isoDate(a.admissionDate) : "",
      treatmentProgress: a.treatmentProgress ?? 0, departureDate: a.departureDate ? isoDate(a.departureDate) : "", notes: a.notes ?? "",
      flightNumber: a.flightNumber ?? "", pickupDriverName: a.pickupDriverName ?? "", pickupDriverPhone: a.pickupDriverPhone ?? "",
      pickupVehicleNumber: a.pickupVehicleNumber ?? "", pickupPoint: a.pickupPoint ?? "", pickupTime: localDateTime(a.pickupTime),
    });
  }, [open, arrival]);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const save = async () => {
    if (!f.expectedArrivalDate) return toast.error("Expected arrival date is required");
    setSaving(true);
    const body = { ...f, hospitalId: f.hospitalId || null, coordinatorId: f.coordinatorId || null, admissionDate: f.admissionDate || null, departureDate: f.departureDate || null, attendants: Number(f.attendants), treatmentProgress: Number(f.treatmentProgress), pickupTime: f.pickupTime ? new Date(f.pickupTime).toISOString() : null };
    try {
      arrival ? await api.put(`/arrivals/${arrival.id}`, body) : await api.post("/arrivals", { ...body, leadId: lead.id });
      toast.success(arrival ? "Arrival updated." : "Arrival planned.");
      onSaved();
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };
  const name = arrival?.patient?.fullName ?? lead?.patient?.fullName;
  return (
    <Modal open={open} onClose={onClose} size="lg" title={arrival ? "Update arrival" : "Plan arrival"} subtitle={name}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Save</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Status"><Select value={f.status ?? ""} onChange={set("status")}>{ARRIVAL_STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</Select></Field>
        <Field label="Expected arrival" required><Input type="date" value={f.expectedArrivalDate ?? ""} onChange={set("expectedArrivalDate")} /></Field>
        <Field label="Flight details"><Input value={f.flightDetails ?? ""} onChange={set("flightDetails")} placeholder="ET 688 · 14:20 DEL" /></Field>
        <Field label="Hospital"><Select value={f.hospitalId ?? ""} onChange={set("hospitalId")}><option value="">Select</option>{hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</Select></Field>
        <Field label="Coordinator"><Select value={f.coordinatorId ?? ""} onChange={set("coordinatorId")}><option value="">Unassigned</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
        <Field label="Attendants"><Input type="number" min="0" max="10" value={f.attendants ?? 0} onChange={set("attendants")} /></Field>
        <Field label="Accommodation" className="sm:col-span-2"><Input value={f.accommodation ?? ""} onChange={set("accommodation")} placeholder="Hotel / guest house, address" /></Field>
        <div className="flex items-end pb-2"><Checkbox label="Airport pickup arranged" checked={!!f.pickupArranged} onChange={set("pickupArranged")} /></div>
        <Field label="Hospital admission"><Input type="date" value={f.admissionDate ?? ""} onChange={set("admissionDate")} /></Field>
        <Field label={`Treatment progress (${f.treatmentProgress ?? 0}%)`}><input type="range" min="0" max="100" step="5" value={f.treatmentProgress ?? 0} onChange={set("treatmentProgress")} className="mt-3 w-full accent-indigo-600" /></Field>
        <Field label="Departure date"><Input type="date" value={f.departureDate ?? ""} onChange={set("departureDate")} /></Field>
        <div className="sm:col-span-3 mt-1 border-t border-slate-100 pt-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Pickup</p>
          <p className="text-xs text-slate-400">Sent to the patient the day before the visit only when all five pickup details are filled in.</p>
        </div>
        <Field label="Flight number"><Input value={f.flightNumber ?? ""} onChange={set("flightNumber")} placeholder="ET 688" /></Field>
        <Field label="Pickup time"><Input type="datetime-local" value={f.pickupTime ?? ""} onChange={set("pickupTime")} /></Field>
        <Field label="Pickup point"><Input value={f.pickupPoint ?? ""} onChange={set("pickupPoint")} placeholder="Terminal 3, gate 4" /></Field>
        <Field label="Driver name"><Input value={f.pickupDriverName ?? ""} onChange={set("pickupDriverName")} /></Field>
        <Field label="Driver phone"><Input value={f.pickupDriverPhone ?? ""} onChange={set("pickupDriverPhone")} placeholder="+91 98…" /></Field>
        <Field label="Vehicle number"><Input value={f.pickupVehicleNumber ?? ""} onChange={set("pickupVehicleNumber")} placeholder="DL 1C 1234" /></Field>
        <Field label="Notes" className="sm:col-span-3"><Textarea value={f.notes ?? ""} onChange={set("notes")} placeholder="Dietary needs, interpreter, visa expiry…" /></Field>
      </div>
      <p className="mt-3 text-xs text-slate-400">Marking a patient Arrived, In Treatment or Discharged also advances the lead in the pipeline.</p>
    </Modal>
  );
}

export default function ArrivalsPage() {
  const { can } = useAuth();
  const [status, setStatus] = useState("");
  const [range, setRange] = useState({ from: "", to: "" });
  const [coordinatorId, setCoordinatorId] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [modal, setModal] = useState(null);
  const search = useDebounce(q, 300);
  const { users = [] } = useLookups("users");
  const { data, meta, loading, error, reload } = useApi("/arrivals", { status, ...range, coordinatorId, search, page, pageSize: 25, _r: refresh });
  const c = meta?.counts ?? {};
  const done = () => { setModal(null); setRefresh((r) => r + 1); };
  const pick = (s) => { setStatus(status === s ? "" : s); setPage(1); };

  return (
    <div>
      <PageHeader title="Patient Arrivals" subtitle="Track travel, airport pickup, admission, treatment progress and safe departure."
        actions={<>
          {can("automation.broadcast") && <Button icon={Megaphone} onClick={() => setModal({ type: "broadcast" })}>Patient advisory</Button>}
          {can("arrivals.write") && <Button variant="primary" icon={Plus} onClick={() => setModal({ type: "pick" })}>Plan arrival</Button>}
        </>} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatCard icon={CalendarClock} tone="slate" label="Expected" value={c.EXPECTED ?? 0} onClick={() => pick("EXPECTED")} active={status === "EXPECTED"} />
        <StatCard icon={CheckCircle2} tone="blue" label="Confirmed" value={c.CONFIRMED ?? 0} onClick={() => pick("CONFIRMED")} active={status === "CONFIRMED"} />
        <StatCard icon={PlaneLanding} tone="lime" label="Arrived" value={c.ARRIVED ?? 0} onClick={() => pick("ARRIVED")} active={status === "ARRIVED"} />
        <StatCard icon={BedDouble} tone="violet" label="Admitted" value={c.ADMITTED ?? 0} onClick={() => pick("ADMITTED")} active={status === "ADMITTED"} />
        <StatCard icon={Stethoscope} tone="emerald" label="In treatment" value={c.IN_TREATMENT ?? 0} onClick={() => pick("IN_TREATMENT")} active={status === "IN_TREATMENT"} />
        <StatCard icon={PlaneTakeoff} tone="sky" label="Discharged / departed" value={(c.DISCHARGED ?? 0) + (c.DEPARTED ?? 0)} onClick={() => pick("DISCHARGED,DEPARTED")} active={status === "DISCHARGED,DEPARTED"} />
      </div>

      <Card className="mt-4">
        <div className="grid grid-cols-1 gap-3 border-b border-slate-100 p-4 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Status"><Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option><option value="EXPECTED,CONFIRMED">Upcoming (expected + confirmed)</option><option value="ARRIVED,ADMITTED,IN_TREATMENT">In India now</option>{ARRIVAL_STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</Select></Field>
          <Field label="Arrival from"><Input type="date" value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} /></Field>
          <Field label="Arrival to"><Input type="date" value={range.to} min={range.from} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} /></Field>
          <Field label="Coordinator"><Select value={coordinatorId} onChange={(e) => setCoordinatorId(e.target.value)}><option value="">All</option><option value="me">Me</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
          <Field label="Search"><Input icon={Search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Patient, lead ID, flight" /></Field>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
              <tr>{["Patient", "Hospital", "Arrival", "Travel", "Stay", "Coordinator", "Treatment", "Departure", "Status", ""].map((h) => <th key={h} className="px-4 py-3">{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && !data ? <tr><td colSpan={10} className="p-4"><Skeleton className="h-40" /></td></tr>
                : error ? <tr><td colSpan={10}><ErrorState error={error} onRetry={reload} /></td></tr>
                : !data?.length ? <tr><td colSpan={10}><EmptyState icon={Plane} title="No arrivals found" message="Arrivals are created when a lead reaches the Arrival stage or when you plan one." /></td></tr>
                : data.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3"><Link to={`/leads/${a.lead.id}`} className="font-bold text-indigo-700 hover:underline">{a.patient.fullName}</Link><div className="text-xs text-slate-400">{a.lead.code} · {a.patient.country ?? "—"}</div></td>
                    <td className="px-4 py-3 text-slate-700">{a.hospital?.name ?? "—"}<div className="text-xs text-slate-400">{a.hospital?.city}</div></td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-700">{fmtDate(a.expectedArrivalDate)}{a.arrivedAt && <div className="text-xs text-emerald-600">arrived {fmtDate(a.arrivedAt)}</div>}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">{a.flightDetails ?? "—"}<div className={a.pickupArranged ? "text-emerald-600" : "text-amber-600"}>{a.pickupArranged ? "Pickup arranged" : "No pickup yet"}</div></td>
                    <td className="max-w-[180px] px-4 py-3 text-xs text-slate-600"><span className="flex items-center gap-1"><Hotel className="h-3.5 w-3.5 shrink-0 text-slate-400" /><span className="truncate">{a.accommodation ?? "—"}</span></span><span className="text-slate-400">{a.attendants} attendant(s)</span></td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-700">{a.coordinator?.name ?? <span className="text-slate-400">Unassigned</span>}</td>
                    <td className="w-36 px-4 py-3">
                      <div className="h-1.5 rounded-full bg-slate-100"><div className={cx("h-full rounded-full", a.treatmentProgress >= 100 ? "bg-emerald-500" : "bg-indigo-500")} style={{ width: `${a.treatmentProgress}%` }} /></div>
                      <p className="mt-1 text-xs text-slate-500">{a.treatmentProgress}% · {a.admissionDate ? `admitted ${fmtDate(a.admissionDate)}` : a.lead.treatment?.name ?? ""}</p>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-700">{a.departureDate ? fmtDate(a.departureDate) : "—"}</td>
                    <td className="px-4 py-3"><ArrivalStatusBadge status={a.status} /></td>
                    <td className="px-4 py-3">{can("arrivals.write") && <Button size="sm" variant="ghost" icon={Edit3} onClick={() => setModal({ type: "edit", arrival: a })}>Update</Button>}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        <div className="border-t border-slate-100"><Pagination meta={meta} onPage={setPage} label="arrivals" /></div>
      </Card>
      <LeadPickerModal open={modal?.type === "pick"} title="Plan arrival for…" onClose={() => setModal(null)} onPick={(lead) => setModal({ type: "create", lead })} />
      {modal?.type === "broadcast" && <BroadcastModal open onClose={() => setModal(null)} />}
      <ArrivalModal open={modal?.type === "create" || modal?.type === "edit"} arrival={modal?.arrival} lead={modal?.lead} onClose={() => setModal(null)} onSaved={done} />
    </div>
  );
}
