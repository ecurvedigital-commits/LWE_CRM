import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Field, Input, Modal, Select, Textarea } from "../../components/ui";
import { FOLLOWUP_TYPES, LEAD_STATUSES } from "../../constants/crm";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";
import { toLocalInput } from "../../utils/format";

export function StatusModal({ lead, open, onClose, onSaved, initialStatus }) {
  const toast = useToast();
  const [status, setStatus] = useState("");
  const [note, setNote] = useState("");
  const [lostReason, setLostReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (open) { setStatus(initialStatus ?? lead?.status ?? ""); setNote(""); setLostReason(""); setError(""); } }, [open, lead, initialStatus]);
  const save = async () => {
    if (status === "DROPPED" && !lostReason.trim()) return setError("Give a reason for dropping this lead.");
    setSaving(true);
    try {
      const r = await api.patch(`/leads/${lead.id}/status`, { status, note: note || undefined, lostReason: lostReason || undefined });
      toast.success(`Status updated to ${LEAD_STATUSES.find((s) => s.key === status)?.label}.`);
      onSaved?.(r);
    } catch (e) { setError(e.message); } finally { setSaving(false); }
  };
  return (
    <Modal open={open} onClose={onClose} size="sm" title="Update lead status" subtitle={lead ? `${lead.patient?.fullName} · ${lead.code}` : ""}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} disabled={status === lead?.status} onClick={save}>Update status</Button></>}>
      <div className="space-y-4">
        <Field label="New status"><Select value={status} onChange={(e) => setStatus(e.target.value)}>{LEAD_STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</Select></Field>
        {status === "DROPPED" && <Field label="Reason for dropping" required><Select value={lostReason} onChange={(e) => setLostReason(e.target.value)}><option value="">Select reason</option>{["Chose another provider", "Cost too high", "Not reachable", "Treatment available locally", "Visa issues", "Medical condition not suitable", "Other"].map((r) => <option key={r}>{r}</option>)}</Select></Field>}
        <Field label="Note (optional)"><Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why is the status changing?" className="min-h-[70px]" /></Field>
        {error && <p className="text-sm text-rose-600">{error}</p>}
      </div>
    </Modal>
  );
}

export function AssignModal({ lead, open, onClose, onSaved }) {
  const toast = useToast();
  const { users = [] } = useLookups("users");
  const [ownerId, setOwnerId] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open) setOwnerId(lead?.ownerId ?? ""); }, [open, lead]);
  const save = async () => {
    setSaving(true);
    try {
      const r = await api.post(`/leads/${lead.id}/assign`, { ownerId: ownerId || null });
      toast.success(ownerId ? `Assigned to ${r.owner?.name}.` : "Lead unassigned.");
      onSaved?.(r);
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };
  return (
    <Modal open={open} onClose={onClose} size="sm" title="Assign lead" subtitle={lead ? `${lead.patient?.fullName} · ${lead.code}` : ""}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Assign</Button></>}>
      <Field label="Lead owner" hint="Pending follow-ups move to the new owner.">
        <Select value={ownerId} onChange={(e) => setOwnerId(e.target.value)}><option value="">Unassigned</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.role?.name}</option>)}</Select>
      </Field>
    </Modal>
  );
}

export function NoteModal({ lead, open, onClose, onSaved }) {
  const toast = useToast();
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open) setNote(""); }, [open]);
  const save = async () => {
    if (!note.trim()) return;
    setSaving(true);
    try { await api.post(`/leads/${lead.id}/notes`, { note }); toast.success("Note added to the timeline."); onSaved?.(); }
    catch (e) { toast.error(e); } finally { setSaving(false); }
  };
  return (
    <Modal open={open} onClose={onClose} size="sm" title="Add note" subtitle={lead ? `${lead.patient?.fullName} · ${lead.code}` : ""}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} disabled={!note.trim()} onClick={save}>Add note</Button></>}>
      <Textarea autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="Write an internal note…" className="min-h-[120px]" />
    </Modal>
  );
}

/** Create or reschedule a follow-up. Pass `followUp` to edit; `lead` (or leadId) to create. */
export function FollowUpModal({ lead, followUp, open, onClose, onSaved }) {
  const toast = useToast();
  const { can, user } = useAuth();
  const { users = [] } = useLookups("users");
  const [f, setF] = useState({ dueAt: "", type: "CALL", notes: "", assignedToId: "" });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    setError("");
    if (followUp) setF({ dueAt: toLocalInput(followUp.dueAt), type: followUp.type, notes: followUp.notes ?? "", assignedToId: followUp.assignedToId ?? "" });
    else {
      const t = new Date(Date.now() + 24 * 3600000); t.setMinutes(0, 0, 0);
      setF({ dueAt: toLocalInput(t), type: "CALL", notes: "", assignedToId: lead?.ownerId ?? user?.id ?? "" });
    }
  }, [open, followUp, lead, user]);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const save = async () => {
    if (!f.dueAt) return setError("Choose a date and time.");
    setSaving(true);
    try {
      const body = { dueAt: new Date(f.dueAt).toISOString(), type: f.type, notes: f.notes || undefined, assignedToId: f.assignedToId || null };
      const r = followUp ? await api.put(`/followups/${followUp.id}`, body) : await api.post("/followups", { ...body, leadId: lead.id });
      toast.success(followUp ? "Follow-up rescheduled." : "Follow-up scheduled.");
      onSaved?.(r);
    } catch (e) { setError(e.message); } finally { setSaving(false); }
  };
  const patientName = followUp?.lead?.patient?.fullName ?? lead?.patient?.fullName;
  return (
    <Modal open={open} onClose={onClose} size="sm" title={followUp ? "Reschedule follow-up" : "Schedule follow-up"} subtitle={patientName}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>{followUp ? "Save" : "Schedule"}</Button></>}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date & time" required className="col-span-2 sm:col-span-1"><Input type="datetime-local" value={f.dueAt} onChange={set("dueAt")} /></Field>
          <Field label="Type" className="col-span-2 sm:col-span-1"><Select value={f.type} onChange={set("type")}>{FOLLOWUP_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</Select></Field>
        </div>
        <Field label="Assigned to">
          <Select value={f.assignedToId} onChange={set("assignedToId")} disabled={!can("leads.assign")}>
            {users.filter((u) => can("leads.assign") || u.id === f.assignedToId || u.id === user?.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </Select>
        </Field>
        <Field label="Notes"><Textarea value={f.notes} onChange={set("notes")} placeholder="What should happen on this follow-up?" className="min-h-[80px]" /></Field>
        {error && <p className="text-sm text-rose-600">{error}</p>}
      </div>
    </Modal>
  );
}

export function CompleteFollowUpModal({ followUp, open, onClose, onSaved }) {
  const toast = useToast();
  const [outcome, setOutcome] = useState("");
  const [scheduleNext, setScheduleNext] = useState(false);
  const [next, setNext] = useState({ dueAt: "", type: "CALL", notes: "" });
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    setOutcome(""); setScheduleNext(false);
    const t = new Date(Date.now() + 2 * 86400000); t.setMinutes(0, 0, 0);
    setNext({ dueAt: toLocalInput(t), type: followUp?.type ?? "CALL", notes: "" });
  }, [open, followUp]);
  const save = async () => {
    setSaving(true);
    try {
      const r = await api.patch(`/followups/${followUp.id}/complete`, { outcome: outcome || undefined, next: scheduleNext ? { ...next, dueAt: new Date(next.dueAt).toISOString() } : undefined });
      toast.success(scheduleNext ? "Completed and next follow-up scheduled." : "Follow-up completed.");
      onSaved?.(r);
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };
  return (
    <Modal open={open} onClose={onClose} size="sm" title="Complete follow-up" subtitle={followUp?.lead?.patient?.fullName}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="success" loading={saving} onClick={save}>Mark complete</Button></>}>
      <div className="space-y-4">
        <Field label="Outcome"><Textarea autoFocus value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="What happened? e.g. Patient will send MRI by Friday" className="min-h-[80px]" /></Field>
        <label className="flex items-center gap-2 text-sm font-medium text-slate-700"><input type="checkbox" className="accent-indigo-600" checked={scheduleNext} onChange={(e) => setScheduleNext(e.target.checked)} />Schedule the next follow-up</label>
        {scheduleNext && (
          <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3">
            <Field label="Date & time"><Input type="datetime-local" value={next.dueAt} onChange={(e) => setNext((s) => ({ ...s, dueAt: e.target.value }))} /></Field>
            <Field label="Type"><Select value={next.type} onChange={(e) => setNext((s) => ({ ...s, type: e.target.value }))}>{FOLLOWUP_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</Select></Field>
            <Field label="Notes" className="col-span-2"><Input value={next.notes} onChange={(e) => setNext((s) => ({ ...s, notes: e.target.value }))} /></Field>
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Opens (or creates) a WhatsApp / Gmail / Phone conversation with the lead's patient and navigates to it. */
export function useStartConversation() {
  const navigate = useNavigate();
  const toast = useToast();
  return async (lead, channel) => {
    try {
      const conv = await api.post("/conversations", { leadId: lead.id, channel });
      navigate(`/inbox?c=${conv.id}`);
    } catch (e) { toast.error(e); }
  };
}
