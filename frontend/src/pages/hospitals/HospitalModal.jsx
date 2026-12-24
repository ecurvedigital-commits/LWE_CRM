import { useEffect, useState } from "react";
import { Button, Field, Input, Modal, Select, Textarea } from "../../components/ui";
import { useToast } from "../../contexts/ToastContext";
import { invalidateLookups, useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";

const list = (s) => s.split(",").map((x) => x.trim()).filter(Boolean);

export function HospitalModal({ open, onClose, hospital, onSaved }) {
  const toast = useToast();
  const { treatments = [] } = useLookups("treatments");
  const [f, setF] = useState({});
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    const h = hospital ?? {};
    setErrors({});
    setF({ name: h.name ?? "", city: h.city ?? "", state: h.state ?? "", country: h.country ?? "India", address: h.address ?? "", phone: h.phone ?? "", email: h.email ?? "", website: h.website ?? "", contactPerson: h.contactPerson ?? "", departments: (h.departments ?? []).join(", "), accreditations: (h.accreditations ?? []).join(", "), status: h.status ?? "ACTIVE", tier: h.tier ?? "", treatmentIds: (h.treatments ?? []).map((t) => t.id) });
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
        <Field label="Tier" hint="Used for AI plan drafts and their price multipliers"><Select value={f.tier ?? ""} onChange={set("tier")}><option value="">Not set</option><option value="STANDARD">Standard</option><option value="PREMIUM">Premium</option><option value="SUPER_SPECIALTY">Super-specialty</option></Select></Field>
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
