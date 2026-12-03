import { useEffect, useState } from "react";
import { Award, Building2, Edit3, Globe, Mail, MapPin, Phone, Plus, Search, Stethoscope, Users } from "lucide-react";
import { Avatar, Badge, Button, Card, Drawer, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Pagination, Select, Skeleton, Tabs, Textarea } from "../../components/ui";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi, useDebounce } from "../../hooks/useApi";
import { invalidateLookups, useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";

const list = (s) => s.split(",").map((x) => x.trim()).filter(Boolean);

function HospitalModal({ open, onClose, hospital, onSaved }) {
  const toast = useToast();
  const { treatments = [] } = useLookups("treatments");
  const [f, setF] = useState({});
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    const h = hospital ?? {};
    setErrors({});
    setF({ name: h.name ?? "", city: h.city ?? "", state: h.state ?? "", country: h.country ?? "India", address: h.address ?? "", phone: h.phone ?? "", email: h.email ?? "", website: h.website ?? "", contactPerson: h.contactPerson ?? "", departments: (h.departments ?? []).join(", "), accreditations: (h.accreditations ?? []).join(", "), status: h.status ?? "ACTIVE", treatmentIds: (h.treatments ?? []).map((t) => t.id) });
  }, [open, hospital]);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const save = async () => {
    const e = {};
    if (!f.name?.trim()) e.name = "Hospital name is required";
    if (!f.city?.trim()) e.city = "City is required";
    if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) e.email = "Invalid email";
    setErrors(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    const body = { ...f, departments: list(f.departments), accreditations: list(f.accreditations) };
    try {
      hospital ? await api.put(`/hospitals/${hospital.id}`, body) : await api.post("/hospitals", body);
      invalidateLookups("hospitals");
      toast.success(hospital ? "Hospital updated." : "Hospital added.");
      onSaved();
    } catch (err) { toast.error(err); } finally { setSaving(false); }
  };
  return (
    <Modal open={open} onClose={onClose} size="lg" title={hospital ? `Edit ${hospital.name}` : "Add hospital"} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Save hospital</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Hospital name" required error={errors.name} className="sm:col-span-2"><Input value={f.name ?? ""} onChange={set("name")} invalid={!!errors.name} /></Field>
        <Field label="City" required error={errors.city}><Input value={f.city ?? ""} onChange={set("city")} invalid={!!errors.city} /></Field>
        <Field label="State"><Input value={f.state ?? ""} onChange={set("state")} /></Field>
        <Field label="Country"><Input value={f.country ?? ""} onChange={set("country")} /></Field>
        <Field label="Status"><Select value={f.status ?? "ACTIVE"} onChange={set("status")}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></Select></Field>
        <Field label="Address" className="sm:col-span-2"><Textarea value={f.address ?? ""} onChange={set("address")} className="min-h-[60px]" /></Field>
        <Field label="Phone"><Input value={f.phone ?? ""} onChange={set("phone")} /></Field>
        <Field label="Email" error={errors.email}><Input value={f.email ?? ""} onChange={set("email")} /></Field>
        <Field label="Website"><Input value={f.website ?? ""} onChange={set("website")} placeholder="https://" /></Field>
        <Field label="International desk contact"><Input value={f.contactPerson ?? ""} onChange={set("contactPerson")} /></Field>
        <Field label="Departments" hint="Comma separated" className="sm:col-span-2"><Input value={f.departments ?? ""} onChange={set("departments")} placeholder="Orthopaedics, Cardiac, Oncology" /></Field>
        <Field label="Accreditations" hint="Comma separated"><Input value={f.accreditations ?? ""} onChange={set("accreditations")} placeholder="JCI, NABH" /></Field>
        <Field label="Available treatments" className="sm:col-span-2">
          <div className="grid max-h-44 grid-cols-1 gap-1 overflow-y-auto rounded-lg border border-slate-200 p-2 sm:grid-cols-2">
            {treatments.map((t) => (
              <label key={t.id} className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" className="accent-indigo-600" checked={f.treatmentIds?.includes(t.id) ?? false} onChange={(e) => setF((s) => ({ ...s, treatmentIds: e.target.checked ? [...s.treatmentIds, t.id] : s.treatmentIds.filter((x) => x !== t.id) }))} />
                {t.name} <span className="text-xs text-slate-400">{t.category}</span>
              </label>
            ))}
          </div>
        </Field>
      </div>
    </Modal>
  );
}

function DoctorModal({ open, onClose, doctor, onSaved, defaultHospitalId }) {
  const toast = useToast();
  const { hospitals = [] } = useLookups("hospitals");
  const [f, setF] = useState({});
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    const d = doctor ?? {};
    setErrors({});
    setF({ name: d.name ?? "", specialization: d.specialization ?? "", qualifications: d.qualifications ?? "", hospitalId: d.hospitalId ?? defaultHospitalId ?? "", experienceYears: d.experienceYears ?? "", imageUrl: d.imageUrl ?? "", phone: d.phone ?? "", email: d.email ?? "", availability: d.availability ?? "", status: d.status ?? "ACTIVE" });
  }, [open, doctor, defaultHospitalId]);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const save = async () => {
    const e = {};
    if (!f.name.trim()) e.name = "Name is required";
    if (!f.specialization.trim()) e.specialization = "Specialization is required";
    if (!f.hospitalId) e.hospitalId = "Choose a hospital";
    if (f.imageUrl && !/^https?:\/\//.test(f.imageUrl)) e.imageUrl = "Must be an http(s) URL";
    setErrors(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    try {
      doctor ? await api.put(`/doctors/${doctor.id}`, f) : await api.post("/doctors", f);
      toast.success(doctor ? "Doctor updated." : "Doctor added.");
      onSaved();
    } catch (err) { toast.error(err); } finally { setSaving(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title={doctor ? `Edit ${doctor.name}` : "Add doctor"} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Save doctor</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Name" required error={errors.name}><Input value={f.name ?? ""} onChange={set("name")} placeholder="Dr. A. Kapoor" /></Field>
        <Field label="Specialization" required error={errors.specialization}><Input value={f.specialization ?? ""} onChange={set("specialization")} /></Field>
        <Field label="Hospital" required error={errors.hospitalId}><Select value={f.hospitalId ?? ""} onChange={set("hospitalId")}><option value="">Select hospital</option>{hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</Select></Field>
        <Field label="Experience (years)"><Input type="number" min="0" value={f.experienceYears ?? ""} onChange={set("experienceYears")} /></Field>
        <Field label="Qualifications"><Input value={f.qualifications ?? ""} onChange={set("qualifications")} placeholder="MBBS, MS (Ortho)" /></Field>
        <Field label="Availability"><Input value={f.availability ?? ""} onChange={set("availability")} placeholder="Mon–Sat, 10:00–16:00" /></Field>
        <Field label="Phone"><Input value={f.phone ?? ""} onChange={set("phone")} /></Field>
        <Field label="Email"><Input value={f.email ?? ""} onChange={set("email")} /></Field>
        <Field label="Profile image URL" error={errors.imageUrl}><Input value={f.imageUrl ?? ""} onChange={set("imageUrl")} placeholder="https://…" /></Field>
        <Field label="Status"><Select value={f.status ?? "ACTIVE"} onChange={set("status")}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></Select></Field>
      </div>
    </Modal>
  );
}

const DoctorPhoto = ({ d, className = "h-11 w-11" }) => d.imageUrl ? <img src={d.imageUrl} alt="" className={`${className} rounded-full object-cover`} referrerPolicy="no-referrer" /> : <Avatar name={d.name} className={className} tone="sky" />;

function HospitalDrawer({ id, onClose, onEdit }) {
  const { can } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [docModal, setDocModal] = useState(null);
  const { data: h, loading } = useApi(id ? `/hospitals/${id}` : null, { _r: refresh }, { enabled: !!id });
  return (
    <Drawer open={!!id} onClose={onClose} title={<div><p className="font-bold text-slate-900">{h?.name ?? "Hospital"}</p><p className="text-xs text-slate-500">{h ? `${h.city}${h.state ? `, ${h.state}` : ""}` : ""}</p></div>}>
      {loading || !h ? <Skeleton className="m-5 h-64" /> : (
        <div className="space-y-5 p-5">
          <div className="flex flex-wrap gap-2">{h.accreditations.map((a) => <Badge key={a} tone="emerald">{a}</Badge>)}<Badge tone={h.status === "ACTIVE" ? "indigo" : "gray"}>{h.status.toLowerCase()}</Badge></div>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div className="col-span-2 flex gap-2 text-slate-700"><MapPin className="h-4 w-4 shrink-0 text-slate-400" />{h.address ?? "—"}</div>
            <div className="flex gap-2 text-slate-700"><Phone className="h-4 w-4 text-slate-400" />{h.phone ?? "—"}</div>
            <div className="flex gap-2 truncate text-slate-700"><Mail className="h-4 w-4 text-slate-400" />{h.email ?? "—"}</div>
            {h.website && <a href={h.website} target="_blank" rel="noreferrer" className="flex gap-2 text-indigo-600"><Globe className="h-4 w-4" />Website</a>}
            <div className="flex gap-2 text-slate-700"><Users className="h-4 w-4 text-slate-400" />{h.contactPerson ?? "No contact"}</div>
          </dl>
          <div><p className="mb-2 text-xs font-bold uppercase text-slate-400">Departments</p><div className="flex flex-wrap gap-1.5">{h.departments.map((d) => <Badge key={d}>{d}</Badge>)}</div></div>
          <div><p className="mb-2 text-xs font-bold uppercase text-slate-400">Available treatments</p><div className="flex flex-wrap gap-1.5">{h.treatments.length ? h.treatments.map((t) => <Badge key={t.id} tone="sky">{t.name}</Badge>) : <span className="text-sm text-slate-500">None linked</span>}</div></div>
          <div>
            <div className="mb-2 flex items-center justify-between"><p className="text-xs font-bold uppercase text-slate-400">Doctors ({h.doctors.length})</p>{can("hospitals.write") && <Button size="sm" icon={Plus} onClick={() => setDocModal({})}>Add doctor</Button>}</div>
            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {!h.doctors.length && <p className="p-4 text-sm text-slate-500">No doctors yet.</p>}
              {h.doctors.map((d) => (
                <div key={d.id} className="flex items-center gap-3 p-3">
                  <DoctorPhoto d={d} />
                  <div className="min-w-0 flex-1"><p className="font-semibold text-slate-800">{d.name}</p><p className="text-xs text-slate-500">{d.specialization}{d.experienceYears ? ` · ${d.experienceYears} yrs` : ""}{d.availability ? ` · ${d.availability}` : ""}</p></div>
                  {can("hospitals.write") && <Button size="icon-sm" variant="ghost" icon={Edit3} aria-label="Edit doctor" onClick={() => setDocModal({ doctor: d })} />}
                </div>
              ))}
            </div>
          </div>
          <p className="text-xs text-slate-400">{h._count.arrivals} patient arrivals · {h._count.treatmentPlans} treatment plans</p>
          {can("hospitals.write") && <Button icon={Edit3} onClick={() => onEdit(h)}>Edit hospital</Button>}
        </div>
      )}
      <DoctorModal open={!!docModal} doctor={docModal?.doctor} defaultHospitalId={id} onClose={() => setDocModal(null)} onSaved={() => { setDocModal(null); setRefresh((r) => r + 1); }} />
    </Drawer>
  );
}

export default function HospitalsPage() {
  const { can } = useAuth();
  const [tab, setTab] = useState("hospitals");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [hospitalId, setHospitalId] = useState("");
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [modal, setModal] = useState(null);
  const [drawer, setDrawer] = useState(null);
  const search = useDebounce(q, 300);
  const { hospitals: allHospitals = [] } = useLookups("hospitals");
  const hosp = useApi("/hospitals", { search, status, page, pageSize: 24, _r: refresh }, { enabled: tab === "hospitals" });
  const docs = useApi("/doctors", { search, status, hospitalId, page, pageSize: 25, _r: refresh }, { enabled: tab === "doctors" });
  const done = () => { setModal(null); setRefresh((r) => r + 1); };
  useEffect(() => setPage(1), [tab, search, status, hospitalId]);
  const cur = tab === "hospitals" ? hosp : docs;

  return (
    <div>
      <PageHeader title="Hospitals & Doctors" subtitle="Partner hospitals, departments, treatments and specialists available to your patients."
        actions={can("hospitals.write") && <><Button icon={Plus} onClick={() => setModal({ type: "doctor" })}>Add doctor</Button><Button variant="primary" icon={Plus} onClick={() => setModal({ type: "hospital" })}>Add hospital</Button></>} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Tabs value={tab} onChange={setTab} tabs={[{ key: "hospitals", label: "Hospitals", icon: Building2 }, { key: "doctors", label: "Doctors", icon: Stethoscope }]} />
        <div className="w-64"><Input icon={Search} value={q} onChange={(e) => setQ(e.target.value)} placeholder={tab === "hospitals" ? "Search hospital or city" : "Search doctor or specialization"} /></div>
        <Select className="w-36" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option></Select>
        {tab === "doctors" && <Select className="w-56" value={hospitalId} onChange={(e) => setHospitalId(e.target.value)}><option value="">All hospitals</option>{allHospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</Select>}
      </div>

      {cur.error ? <Card><ErrorState error={cur.error} onRetry={cur.reload} /></Card> : cur.loading && !cur.data ? <Skeleton className="h-64" /> : !cur.data?.length ? (
        <Card><EmptyState icon={tab === "hospitals" ? Building2 : Stethoscope} title={`No ${tab} found`} action={can("hospitals.write") && <Button variant="solid" onClick={() => setModal({ type: tab === "hospitals" ? "hospital" : "doctor" })}>Add {tab === "hospitals" ? "hospital" : "doctor"}</Button>} /></Card>
      ) : tab === "hospitals" ? (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {hosp.data.map((h) => (
              <Card key={h.id} className="flex cursor-pointer flex-col p-5 transition hover:border-indigo-200 hover:shadow-md" onClick={() => setDrawer(h.id)}>
                <div className="flex items-start gap-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600"><Building2 className="h-5 w-5" /></span>
                  <div className="min-w-0 flex-1"><p className="truncate font-bold text-slate-900">{h.name}</p><p className="flex items-center gap-1 text-xs text-slate-500"><MapPin className="h-3 w-3" />{h.city}{h.state ? `, ${h.state}` : ""}</p></div>
                  <Badge tone={h.status === "ACTIVE" ? "emerald" : "gray"} dot>{h.status === "ACTIVE" ? "Active" : "Inactive"}</Badge>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">{h.departments.slice(0, 4).map((d) => <Badge key={d}>{d}</Badge>)}{h.departments.length > 4 && <Badge>+{h.departments.length - 4}</Badge>}</div>
                <div className="mt-auto flex items-center justify-between pt-4 text-xs text-slate-500">
                  <span className="flex items-center gap-1"><Stethoscope className="h-3.5 w-3.5" />{h._count.doctors} doctors · {h.treatments.length} treatments</span>
                  {h.accreditations.length > 0 && <span className="flex items-center gap-1 font-semibold text-emerald-600"><Award className="h-3.5 w-3.5" />{h.accreditations.join(" · ")}</span>}
                </div>
              </Card>
            ))}
          </div>
          <Pagination meta={hosp.meta} onPage={setPage} label="hospitals" />
        </>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600"><tr>{["Doctor", "Specialization", "Hospital", "Experience", "Contact", "Availability", "Status", ""].map((h) => <th key={h} className="px-4 py-3">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">
                {docs.data.map((d) => (
                  <tr key={d.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3"><span className="flex items-center gap-3"><DoctorPhoto d={d} className="h-9 w-9" /><span><b className="block text-slate-800">{d.name}</b><span className="text-xs text-slate-400">{d.qualifications}</span></span></span></td>
                    <td className="px-4 py-3 text-slate-700">{d.specialization}</td>
                    <td className="px-4 py-3"><button className="text-indigo-600 hover:underline" onClick={() => setDrawer(d.hospital.id)}>{d.hospital.name}</button><div className="text-xs text-slate-400">{d.hospital.city}</div></td>
                    <td className="px-4 py-3 text-slate-700">{d.experienceYears ? `${d.experienceYears} yrs` : "—"}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">{d.phone ?? "—"}<div className="text-slate-400">{d.email}</div></td>
                    <td className="px-4 py-3 text-xs text-slate-600">{d.availability ?? "—"}</td>
                    <td className="px-4 py-3"><Badge tone={d.status === "ACTIVE" ? "emerald" : "gray"}>{d.status.toLowerCase()}</Badge></td>
                    <td className="px-4 py-3">{can("hospitals.write") && <Button size="sm" variant="ghost" icon={Edit3} onClick={() => setModal({ type: "doctor", doctor: d })}>Edit</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="border-t border-slate-100"><Pagination meta={docs.meta} onPage={setPage} label="doctors" /></div>
        </Card>
      )}

      <HospitalModal open={modal?.type === "hospital"} hospital={modal?.hospital} onClose={() => setModal(null)} onSaved={done} />
      <DoctorModal open={modal?.type === "doctor"} doctor={modal?.doctor} onClose={() => setModal(null)} onSaved={done} />
      <HospitalDrawer id={drawer} onClose={() => setDrawer(null)} onEdit={(h) => { setDrawer(null); setModal({ type: "hospital", hospital: h }); }} />
    </div>
  );
}
