import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, UserCheck } from "lucide-react";
import { Button, Field, Input, Modal, Select, Textarea } from "../../components/ui";
import { PRIORITIES } from "../../constants/crm";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";
import { isoDate, toLocalInput } from "../../utils/format";

const EMPTY = {
  fullName: "", phone: "", email: "", country: "", city: "", gender: "", dateOfBirth: "", passportNumber: "", preferredLanguage: "",
  sourceId: "", treatmentId: "", hospitalId: "", campaignId: "", ownerId: "", priority: "MEDIUM", estimatedValueInr: "", enquiry: "", notes: "", nextFollowUpAt: "",
};

function validate(f, isEdit) {
  const e = {};
  if (!f.fullName.trim() || f.fullName.trim().length < 2) e.fullName = "Patient name is required";
  if (!f.phone.trim() && !f.email.trim()) e.phone = "Enter a phone number or an email";
  if (f.phone && !/^\+?[\d\s\-()]{7,20}$/.test(f.phone.trim())) e.phone = "Use international format, e.g. +258 84 123 4567";
  if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) e.email = "Invalid email address";
  if (!isEdit && !f.sourceId) e.sourceId = "Lead source is required";
  if (f.estimatedValueInr && Number(f.estimatedValueInr) < 0) e.estimatedValueInr = "Must be positive";
  return e;
}

/** Create (lead = undefined) or edit a lead + its patient details. */
export default function LeadFormModal({ open, onClose, onSaved, lead, defaultChannel }) {
  const isEdit = !!lead;
  const { can, user } = useAuth();
  const toast = useToast();
  const { sources = [], treatments = [], hospitals = [], campaigns = [], users = [] } = useLookups("sources", "treatments", "hospitals", "campaigns", "users");
  const [f, setF] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [dupe, setDupe] = useState(null);
  const [conflict, setConflict] = useState(null);

  useEffect(() => {
    if (!open) return;
    setErrors({}); setDupe(null); setConflict(null);
    if (lead) {
      const p = lead.patient;
      setF({
        ...EMPTY, fullName: p.fullName ?? "", phone: p.phone ?? "", email: p.email ?? "", country: p.country ?? "", city: p.city ?? "", gender: p.gender ?? "",
        dateOfBirth: p.dateOfBirth ? isoDate(p.dateOfBirth) : "", passportNumber: p.passportNumber ?? "", preferredLanguage: p.preferredLanguage ?? "",
        sourceId: lead.sourceId ?? "", treatmentId: lead.treatmentId ?? "", hospitalId: lead.hospitalId ?? "", campaignId: lead.campaignId ?? "", ownerId: lead.ownerId ?? "",
        priority: lead.priority, estimatedValueInr: lead.estimatedValueInr ?? "", enquiry: lead.enquiry ?? "", notes: lead.notes ?? "",
      });
    } else setF({ ...EMPTY, ownerId: can("leads.assign") ? "" : user?.id ?? "", sourceId: defaultChannel ? sources.find((s) => s.channel === defaultChannel)?.id ?? "" : "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, lead, can, user, defaultChannel, sources.length]);

  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));

  const checkDuplicate = async () => {
    if (isEdit || (!f.phone.trim() && !f.email.trim())) return;
    try {
      const r = await api.get("/patients/check-duplicate", { phone: f.phone.trim() || undefined, email: f.email.trim() || undefined });
      setDupe(r.duplicate ? r : null);
    } catch { /* non-blocking */ }
  };

  const submit = async (allowDuplicate = false) => {
    const e = validate(f, isEdit);
    setErrors(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    const patient = {
      fullName: f.fullName.trim(), phone: f.phone.trim() || null, email: f.email.trim() || null, country: f.country.trim() || null, city: f.city.trim() || null,
      gender: f.gender || null, dateOfBirth: f.dateOfBirth || null, passportNumber: f.passportNumber.trim() || null, preferredLanguage: f.preferredLanguage.trim() || null,
    };
    const leadData = {
      sourceId: f.sourceId || undefined, treatmentId: f.treatmentId || null, hospitalId: f.hospitalId || null, campaignId: f.campaignId || null, priority: f.priority,
      estimatedValueInr: f.estimatedValueInr === "" ? null : Number(f.estimatedValueInr), enquiry: f.enquiry || null, notes: f.notes || null,
    };
    try {
      let saved;
      if (isEdit) saved = await api.put(`/leads/${lead.id}`, { ...leadData, patient });
      else saved = await api.post("/leads", { ...leadData, patient, ownerId: f.ownerId || null, nextFollowUpAt: f.nextFollowUpAt ? new Date(f.nextFollowUpAt).toISOString() : null, allowDuplicate });
      toast.success(isEdit ? "Lead updated." : `Lead ${saved.code} created for ${saved.patient.fullName}.`);
      onSaved?.(saved);
    } catch (err) {
      if (err.status === 409 && err.details?.leadId) setConflict(err);
      else if (err.details) setErrors(Object.fromEntries(err.details.map((d) => [d.field.split(".").pop(), d.message])));
      else toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} size="lg" title={isEdit ? `Edit lead ${lead.code}` : "Add new patient lead"} subtitle={isEdit ? "Update patient and enquiry details" : "Existing patients are matched by phone or email, so no duplicate records are created."}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={saving} onClick={() => submit(false)}>{isEdit ? "Save changes" : "Create lead"}</Button></>}>
      <form onSubmit={(e) => { e.preventDefault(); submit(false); }} className="space-y-6">
        {conflict && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-800">
            <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="h-4 w-4" />{conflict.message}</p>
            <div className="mt-2 flex gap-2">
              <Link to={`/leads/${conflict.details.leadId}`} onClick={onClose}><Button size="sm">Open {conflict.details.code}</Button></Link>
              <Button size="sm" variant="solid" onClick={() => submit(true)}>Create another lead anyway</Button>
            </div>
          </div>
        )}
        <section>
          <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-400">Patient</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Full name" required error={errors.fullName} className="sm:col-span-2"><Input value={f.fullName} onChange={set("fullName")} invalid={!!errors.fullName} placeholder="e.g. Maria Mabunda" autoFocus /></Field>
            <Field label="Phone / WhatsApp" error={errors.phone} hint="Include country code"><Input value={f.phone} onChange={set("phone")} onBlur={checkDuplicate} invalid={!!errors.phone} placeholder="+258 84 123 4567" /></Field>
            <Field label="Email" error={errors.email}><Input type="email" value={f.email} onChange={set("email")} onBlur={checkDuplicate} invalid={!!errors.email} placeholder="patient@example.com" /></Field>
            {dupe && (
              <div className="flex items-start gap-2 rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-sm text-indigo-800 sm:col-span-2">
                <UserCheck className="mt-0.5 h-4 w-4 shrink-0" />
                <span>Existing patient found: <b>{dupe.patient.fullName}</b> ({dupe.patient.code}). The new lead will be linked to this patient{dupe.openLead ? <> — they already have an open lead <b>{dupe.openLead.code}</b>{dupe.openLead.owner ? ` owned by ${dupe.openLead.owner.name}` : ""}.</> : "."}</span>
              </div>
            )}
            <Field label="Country"><Input value={f.country} onChange={set("country")} placeholder="Mozambique" list="lwe-countries" /></Field>
            <Field label="City"><Input value={f.city} onChange={set("city")} /></Field>
            <Field label="Gender"><Select value={f.gender} onChange={set("gender")}><option value="">Not specified</option><option value="FEMALE">Female</option><option value="MALE">Male</option><option value="OTHER">Other</option></Select></Field>
            <Field label="Date of birth"><Input type="date" value={f.dateOfBirth} onChange={set("dateOfBirth")} /></Field>
            <Field label="Passport number" hint="Stored securely, masked in lists"><Input value={f.passportNumber} onChange={set("passportNumber")} autoComplete="off" /></Field>
            <Field label="Preferred language"><Input value={f.preferredLanguage} onChange={set("preferredLanguage")} placeholder="Portuguese" /></Field>
          </div>
        </section>
        <section>
          <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-400">Enquiry</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Lead source" required={!isEdit} error={errors.sourceId}>
              <Select value={f.sourceId} onChange={set("sourceId")} invalid={!!errors.sourceId}><option value="">Select source</option>{sources.filter((s) => s.isActive || s.id === f.sourceId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
            </Field>
            <Field label="Treatment">
              <Select value={f.treatmentId} onChange={set("treatmentId")}><option value="">Not decided</option>{treatments.map((t) => <option key={t.id} value={t.id}>{t.name} · {t.category}</option>)}</Select>
            </Field>
            <Field label="Primary hospital">
              <Select value={f.hospitalId} onChange={set("hospitalId")}><option value="">Not assigned</option>
                {lead?.hospitalId && !hospitals.some((hospital) => hospital.id === lead.hospitalId) && <option value={lead.hospitalId}>{lead.hospital?.name ?? "Current hospital"} · inactive</option>}
                {hospitals.map((hospital) => <option key={hospital.id} value={hospital.id}>{hospital.name} · {hospital.city}</option>)}
              </Select>
            </Field>
            <Field label="Campaign"><Select value={f.campaignId} onChange={set("campaignId")}><option value="">None</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label="Priority"><Select value={f.priority} onChange={set("priority")}>{PRIORITIES.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</Select></Field>
            <Field label="Estimated value (₹)" error={errors.estimatedValueInr}><Input type="number" min="0" step="1000" value={f.estimatedValueInr} onChange={set("estimatedValueInr")} placeholder="450000" /></Field>
            {!isEdit && (
              <Field label="Lead owner">
                <Select value={f.ownerId} onChange={set("ownerId")} disabled={!can("leads.assign")}>
                  {can("leads.assign") && <option value="">Unassigned</option>}
                  {users.filter((u) => can("leads.assign") || u.id === user?.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </Select>
              </Field>
            )}
            {!isEdit && <Field label="First follow-up"><Input type="datetime-local" value={f.nextFollowUpAt} min={toLocalInput(new Date())} onChange={set("nextFollowUpAt")} /></Field>}
            <Field label="Enquiry details" className="sm:col-span-2"><Textarea value={f.enquiry} onChange={set("enquiry")} placeholder="What is the patient asking for? Diagnosis, budget, travel dates…" /></Field>
            <Field label="Internal notes" className="sm:col-span-2"><Textarea value={f.notes} onChange={set("notes")} className="min-h-[64px]" /></Field>
          </div>
        </section>
        <button type="submit" className="hidden" />
      </form>
    </Modal>
  );
}
