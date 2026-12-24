import { useState } from "react";
import { AlertTriangle, Eye, Send } from "lucide-react";
import { Badge, Button, Checkbox, Field, Input, Modal, Select, Textarea } from "../../components/ui";
import { ARRIVAL_STATUSES } from "../../constants/crm";
import { useToast } from "../../contexts/ToastContext";
import { useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";

const DEFAULT_STATUSES = ["EXPECTED", "CONFIRMED", "ARRIVED", "ADMITTED", "IN_TREATMENT"];
const SKIP_LABELS = { OPTED_OUT: "opted out of messages", NO_CHANNEL: "no phone or email" };
const EMPTY = { text: "", urgent: false, hospitalId: "", city: "", country: "", from: "", to: "", statuses: DEFAULT_STATUSES };

/**
 * Patient advisory (OPD closure, doctor unavailable, visiting hours…) to upcoming and current visits.
 * Always previewed first: the preview shows who will get it, who is skipped and why, and three sample messages.
 * More than 50 recipients waits for a second person's approval. Mount it only while open, so each opening starts empty.
 */
export default function BroadcastModal({ open, onClose }) {
  const toast = useToast();
  const { hospitals = [] } = useLookups("hospitals");
  const [f, setF] = useState(EMPTY);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);

  const set = (k) => (e) => { setPreview(null); setF((s) => ({ ...s, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value })); };
  const toggleStatus = (key) => { setPreview(null); setF((s) => ({ ...s, statuses: s.statuses.includes(key) ? s.statuses.filter((x) => x !== key) : [...s.statuses, key] })); };

  const body = (dryRun) => ({
    text: f.text.trim(), urgent: f.urgent, dryRun,
    filters: { hospitalId: f.hospitalId || undefined, city: f.city || undefined, country: f.country || undefined, statuses: f.statuses, from: f.from || undefined, to: f.to || undefined },
  });

  const run = async (dryRun) => {
    if (f.text.trim().length < 10) return toast.error("Write the advisory (at least 10 characters)");
    if (!f.statuses.length) return toast.error("Choose at least one visit status");
    setBusy(true);
    try {
      const r = await api.post("/automations/broadcast", body(dryRun));
      if (dryRun) setPreview(r);
      else {
        setDone(r);
        toast.success(r.status === "PENDING_APPROVAL" ? "Sent for approval by a second person." : `Queued for ${r.queued} patients.`);
      }
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };

  const footer = done
    ? <Button variant="solid" onClick={onClose}>Close</Button>
    : <>
        <Button onClick={onClose}>Cancel</Button>
        <Button icon={Eye} loading={busy && !preview} onClick={() => run(true)}>Preview</Button>
        <Button variant="solid" icon={Send} loading={busy && !!preview} disabled={!preview?.recipients} onClick={() => run(false)}>
          {preview?.recipients > 50 ? "Send for approval" : `Send to ${preview?.recipients ?? 0}`}
        </Button>
      </>;

  return (
    <Modal open={open} onClose={onClose} size="lg" title="Patient advisory" subtitle="Message patients with upcoming and current visits" footer={footer}>
      {done ? (
        <div className="space-y-2 text-sm text-slate-700">
          {done.status === "PENDING_APPROVAL"
            ? <p>The advisory to <b>{done.recipients}</b> patients is waiting for approval by another person in <b>Automations › Approvals</b>.</p>
            : <p>Queued for <b>{done.queued}</b> patients. Messages go out a couple of seconds apart and appear in <b>Automations › Activity log</b>.</p>}
        </div>
      ) : (
        <div className="space-y-4">
          <Field label="Advisory" required hint="Facts only: no medical advice, no prices. It is added to the message “An important update about your visit: …”.">
            <Textarea rows={3} maxLength={1000} value={f.text} onChange={set("text")} placeholder="The OPD at Fortis Gurgaon is closed on Monday 29 December. Your coordinator will share a new appointment time." />
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Hospital"><Select value={f.hospitalId} onChange={set("hospitalId")}><option value="">All hospitals</option>{hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</Select></Field>
            <Field label="Hospital city"><Input value={f.city} onChange={set("city")} placeholder="Any" /></Field>
            <Field label="Patient country"><Input value={f.country} onChange={set("country")} placeholder="Any" /></Field>
            <Field label="Visit from"><Input type="date" value={f.from} onChange={set("from")} /></Field>
            <Field label="Visit to"><Input type="date" value={f.to} min={f.from} onChange={set("to")} /></Field>
            <div className="flex items-end pb-2"><Checkbox label="Urgent (send outside the send window)" checked={f.urgent} onChange={set("urgent")} /></div>
          </div>
          <Field label="Visit status">
            <div className="flex flex-wrap gap-x-4 gap-y-2 pt-1">
              {ARRIVAL_STATUSES.filter((s) => s.key !== "CANCELLED").map((s) => (
                <Checkbox key={s.key} label={s.label} checked={f.statuses.includes(s.key)} onChange={() => toggleStatus(s.key)} />
              ))}
            </div>
          </Field>

          {preview && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="indigo">{preview.recipients} will receive it</Badge>
                <Badge tone="slate">{preview.matched} visits match</Badge>
                {Object.entries(preview.skipped ?? {}).map(([k, n]) => <Badge key={k} tone="amber">{n} skipped: {SKIP_LABELS[k] ?? k}</Badge>)}
              </div>
              {preview.recipients > 50 && (
                <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-700"><AlertTriangle className="h-3.5 w-3.5" />More than 50 recipients: another person must approve before anything is sent.</p>
              )}
              {preview.samples?.length > 0 && (
                <div className="mt-3 space-y-2">
                  <p className="text-xs font-semibold text-slate-500">Sample messages</p>
                  {preview.samples.map((s, i) => <div key={i} className="rounded-lg bg-white p-2.5 text-xs text-slate-700 ring-1 ring-slate-200"><b>{s.patient}:</b> {s.text}</div>)}
                </div>
              )}
              <p className="mt-2 text-xs text-slate-400">Consent, the WhatsApp 24-hour rule and rate limits are checked again for each patient when the message is sent.</p>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
