import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Paperclip, Plus, Trash2, X } from "lucide-react";
import { Button, Field, Input, Modal, Select, Textarea } from "../../components/ui";
import { AUTO_SEND_CHANNELS, FOLLOWUP_TYPES, LEAD_STATUSES } from "../../constants/crm";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";
import { fileSize, toLocalInput } from "../../utils/format";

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

export function AssignHospitalModal({ lead, onClose, onSaved }) {
  const toast = useToast();
  const { hospitals = [] } = useLookups("hospitals");
  const [hospitalId, setHospitalId] = useState(lead?.hospitalId ?? "");
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const saved = await api.put(`/leads/${lead.id}`, { hospitalId: hospitalId || null });
      toast.success(hospitalId ? `Assigned to ${saved.hospital?.name ?? "hospital"}.` : "Hospital assignment removed.");
      onSaved?.(saved);
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };
  return (
    <Modal open onClose={onClose} size="sm" title="Assign hospital" subtitle={lead ? `${lead.patient?.fullName} · ${lead.code}` : ""}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Save hospital</Button></>}>
      <Field label="Primary hospital" hint="A lead can have one primary hospital. Treatment plans can reference their own hospitals.">
        <Select value={hospitalId} onChange={(e) => setHospitalId(e.target.value)}>
          <option value="">No hospital assigned</option>
          {lead?.hospitalId && !hospitals.some((hospital) => hospital.id === lead.hospitalId) && <option value={lead.hospitalId}>{lead.hospital?.name ?? "Current hospital"} · inactive</option>}
          {hospitals.map((hospital) => <option key={hospital.id} value={hospital.id}>{hospital.name} · {hospital.city}</option>)}
        </Select>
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

const DEFAULT_MESSAGE = "Hello {firstName}, this is LWE following up on your enquiry ({leadCode}). Do you have any questions about {treatment}? We are happy to help.";
const nextHour = (days) => { const t = new Date(Date.now() + days * 86400000); t.setMinutes(0, 0, 0); return t; };
let rowSeq = 0;
const newRow = (dueAt, message = "", type = "CALL", sendChannel = "WHATSAPP", isExisting = false, files = []) => ({ key: ++rowSeq, dueAt, message, type, sendChannel, isExisting, files });
const savedFiles = (followUp) => (followUp.attachments ?? []).map((a) => ({ id: a.assistantFileId, name: a.name ?? "Attached file", size: a.size }));

/** Files sent with one scheduled message. They are uploaded when chosen and saved with the follow-up. */
function RowFiles({ files, onChange, single }) {
  const toast = useToast();
  const input = useRef(null);
  const [uploading, setUploading] = useState(false);
  const pick = async (e) => {
    const chosen = [...e.target.files];
    e.target.value = "";
    if (!chosen.length) return;
    if (chosen.length + files.length > (single ? 1 : 5)) return toast.error(single ? "WhatsApp sends one file per message. Add another date for a second file." : "Attach at most 5 files.");
    const fd = new FormData();
    chosen.forEach((f) => fd.append("files", f));
    setUploading(true);
    try { const saved = await api.post("/followups/files", fd); onChange((current) => [...current, ...saved]); }
    catch (err) { toast.error(err); } finally { setUploading(false); }
  };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <input ref={input} type="file" multiple={!single} className="hidden" onChange={pick} aria-label="Attach files" />
      <Button size="sm" icon={Paperclip} loading={uploading} onClick={() => input.current?.click()}>Attach file</Button>
      {files.map((f) => (
        <span key={f.id} className="inline-flex max-w-full items-center gap-1 rounded-lg bg-slate-100 px-2 py-1 text-xs text-slate-700">
          <span className="truncate">{f.name}</span>{f.size ? <span className="text-slate-400">{fileSize(f.size)}</span> : null}
          <button type="button" aria-label={`Remove ${f.name}`} onClick={() => onChange((current) => current.filter((x) => x.id !== f.id))} className="text-slate-400 hover:text-rose-600"><X className="h-3.5 w-3.5" /></button>
        </span>
      ))}
    </div>
  );
}

/**
 * Create or edit follow-ups. Each date is saved as its own follow-up and can use
 * its own type, channel, and message.
 */
export function FollowUpModal({ lead, followUp, open, onClose, onSaved }) {
  const toast = useToast();
  const { can, user } = useAuth();
  const { users = [] } = useLookups("users");
  const [f, setF] = useState({ notes: "", assignedToId: "", autoSend: false });
  const [rows, setRows] = useState([]);
  const [repeat, setRepeat] = useState({ every: 3, times: 3 });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    setError("");
    if (followUp) {
      setF({ notes: followUp.notes ?? "", assignedToId: followUp.assignedToId ?? "", autoSend: !!followUp.autoSend });
      setRows([newRow(toLocalInput(followUp.dueAt), followUp.message ?? "", followUp.type, followUp.sendChannel ?? "WHATSAPP", true, savedFiles(followUp))]);
    } else {
      setF({ notes: "", assignedToId: lead?.ownerId ?? user?.id ?? "", autoSend: false });
      setRows([newRow(toLocalInput(nextHour(1)), DEFAULT_MESSAGE)]);
    }
  }, [open, followUp, lead, user]);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const setRow = (key, k, v) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, [k]: typeof v === "function" ? v(r[k]) : v } : r)));
  const addRow = () => setRows((rs) => {
    const last = rs.length ? new Date(rs[rs.length - 1].dueAt || Date.now()) : nextHour(1);
    const previous = rs[rs.length - 1];
    return [...rs, newRow(toLocalInput(new Date(last.getTime() + 86400000)), previous?.message ?? DEFAULT_MESSAGE, previous?.type ?? "CALL", previous?.sendChannel ?? "WHATSAPP", false, previous?.files ?? [])];
  });
  const addRepeat = () => {
    const every = Math.max(1, Number(repeat.every) || 1);
    const times = Math.min(30, Math.max(1, Number(repeat.times) || 1));
    const remaining = 30 - rows.length;
    if (times > remaining) {
      setError(`Only ${remaining} more date${remaining === 1 ? "" : "s"} can be added (30 maximum).`);
      return;
    }
    setError("");
    setRows((rs) => {
      const base = rs.length && rs[rs.length - 1].dueAt ? new Date(rs[rs.length - 1].dueAt) : nextHour(0);
      const previous = rs[rs.length - 1];
      const extra = Array.from({ length: times }, (_, i) => newRow(toLocalInput(new Date(base.getTime() + (i + 1) * every * 86400000)), previous?.message ?? DEFAULT_MESSAGE, previous?.type ?? "CALL", previous?.sendChannel ?? "WHATSAPP", false, previous?.files ?? []));
      return [...rs, ...extra];
    });
  };

  const save = async () => {
    const filled = rows.filter((r) => r.dueAt);
    if (!filled.length) return setError("Choose at least one date and time.");
    if (f.autoSend && filled.some((r) => !r.sendChannel || (!r.message.trim() && !r.files.length))) return setError("Choose a message channel and write a message or attach a file for every date.");
    if (f.autoSend && filled.some((r) => new Date(r.dueAt) < new Date(Date.now() - 60000)) && !window.confirm("Some dates are in the past – those messages will be sent right away. Continue?")) return;
    setSaving(true);
    try {
      const common = {
        notes: f.notes || undefined,
        assignedToId: f.assignedToId || null,
        autoSend: f.autoSend,
      };
      const schedule = filled.map((row) => ({
        dueAt: new Date(row.dueAt).toISOString(),
        type: row.type,
        ...(f.autoSend ? { sendChannel: row.sendChannel, message: row.message.trim(), attachments: row.files.map((x) => x.id) } : {}),
      }));
      let r;
      if (followUp) {
        if (filled.length === 1) {
          const row = filled[0];
          r = await api.put(`/followups/${followUp.id}`, {
            ...common,
            dueAt: schedule[0].dueAt,
            type: row.type,
            notes: f.notes || null,
            sendChannel: f.autoSend ? row.sendChannel : null,
            message: f.autoSend ? row.message.trim() : null,
            ...(f.autoSend ? { attachments: row.files.map((x) => x.id) } : {}),
          });
        } else {
          r = await api.put(`/followups/${followUp.id}`, { ...common, notes: f.notes || null, schedule });
        }
        toast.success(filled.length > 1 ? `${filled.length} follow-ups saved.` : "Follow-up saved.");
      } else if (filled.length === 1) {
        const row = filled[0];
        r = await api.post("/followups", { ...common, type: row.type, ...(f.autoSend ? { sendChannel: row.sendChannel, message: row.message.trim(), attachments: row.files.map((x) => x.id) } : {}), leadId: lead.id, dueAt: schedule[0].dueAt });
        toast.success(f.autoSend ? "Automatic message scheduled." : "Follow-up scheduled.");
      } else {
        r = await api.post("/followups", { ...common, leadId: lead.id, schedule });
        toast.success(`${filled.length} ${f.autoSend ? "automatic messages" : "follow-ups"} scheduled.`);
      }
      onSaved?.(r);
    } catch (e) { setError(e.message); } finally { setSaving(false); }
  };
  const patientName = followUp?.lead?.patient?.fullName ?? lead?.patient?.fullName;
  return (
    <Modal open={open} onClose={onClose} size="md" title={followUp ? "Edit follow-up" : "Schedule follow-ups"} subtitle={patientName}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>{followUp ? rows.length > 1 ? `Save ${rows.length} dates` : "Save" : rows.length > 1 ? `Schedule ${rows.filter((r) => r.dueAt).length}` : "Schedule"}</Button></>}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Assigned to" className="col-span-2 sm:col-span-1">
            <Select value={f.assignedToId} onChange={set("assignedToId")} disabled={!can("leads.assign")}>
              {users.filter((u) => can("leads.assign") || u.id === f.assignedToId || u.id === user?.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </Select>
          </Field>
        </div>

        <div className="rounded-xl border border-indigo-100 bg-indigo-50/50 p-3">
          <label className="flex items-start gap-2 text-sm font-semibold text-slate-800">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-indigo-600" checked={f.autoSend} onChange={set("autoSend")} />
            <span>Send the patient a message automatically at each date<span className="block text-xs font-normal text-slate-500">The follow-up is marked complete when the message is sent. If sending fails it is retried, then you are notified.</span></span>
          </label>
          {f.autoSend && (
            <div className="mt-3">
              <p className="text-xs text-slate-600">Choose a channel and write a message for each date below. Each one is sent at its scheduled time.</p>
            </div>
          )}
        </div>

        <div>
          <p className="mb-1.5 text-xs font-semibold text-slate-700">{`Dates & follow-ups (${rows.length})`}</p>
          <div className="space-y-2">
            {rows.map((r, idx) => (
              <div key={r.key} className="rounded-lg border border-slate-200 p-2">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Field label={followUp && r.isExisting ? "Current follow-up date" : `Date ${idx + 1}`} className="sm:col-span-2">
                    <div className="flex items-center gap-2">
                      <Input type="datetime-local" value={r.dueAt} onChange={(e) => setRow(r.key, "dueAt", e.target.value)} className="flex-1" aria-label={`Date ${idx + 1}`} />
                      {rows.length > 1 && (!followUp || !r.isExisting) && <Button size="sm" variant="danger-ghost" icon={Trash2} aria-label={`Remove date ${idx + 1}`} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} />}
                    </div>
                  </Field>
                  <Field label="Follow-up type">
                    <Select value={r.type} onChange={(e) => setRow(r.key, "type", e.target.value)}>{FOLLOWUP_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</Select>
                  </Field>
                  {f.autoSend && <Field label="Send through">
                    <Select value={r.sendChannel} onChange={(e) => setRow(r.key, "sendChannel", e.target.value)}>{AUTO_SEND_CHANNELS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</Select>
                  </Field>}
                </div>
                {f.autoSend && (
                  <>
                    {r.sendChannel === "WHATSAPP" && <p className="mt-2 text-xs text-amber-700">WhatsApp only delivers this if the patient has messaged you in the 24 hours before it is sent. Otherwise it is not sent and you are notified. For later dates, email is safer.</p>}
                    <Field label="Message for this date" hint="Placeholders: {name}, {firstName}, {leadCode}, {treatment}." className="mt-2">
                      <Textarea value={r.message} onChange={(e) => setRow(r.key, "message", e.target.value)} placeholder="Write the message to send on this date" className="min-h-[80px]" maxLength={4000} />
                    </Field>
                    <RowFiles files={r.files} single={r.sendChannel === "WHATSAPP"} onChange={(update) => setRow(r.key, "files", update)} />
                  </>
                )}
              </div>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <Button size="sm" icon={Plus} onClick={addRow} disabled={rows.length >= 30}>Add date</Button>
            <span className="text-slate-500">Repeat every</span>
            <Input type="number" min={1} max={60} value={repeat.every} onChange={(e) => setRepeat((s) => ({ ...s, every: e.target.value }))} className="w-16" aria-label="Days between follow-ups" />
            <span className="text-slate-500">days; add</span>
            <Input type="number" min={1} max={Math.max(1, 30 - rows.length)} value={repeat.times} onChange={(e) => setRepeat((s) => ({ ...s, times: e.target.value }))} className="w-16" aria-label="Number of additional dates" />
            <span className="text-slate-500">dates</span>
            <Button size="sm" onClick={addRepeat} disabled={rows.length >= 30}>Add repeating dates</Button>
          </div>
        </div>

        <Field label="Internal notes"><Textarea value={f.notes} onChange={set("notes")} placeholder="For your team – not sent to the patient" className="min-h-[60px]" /></Field>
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
