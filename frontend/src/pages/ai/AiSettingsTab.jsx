import { useEffect, useState } from "react";
import { BookOpen, CheckCircle2, Clock, KeyRound, PauseCircle, Plus, RotateCw, Save, ShieldCheck, Sparkles, Trash2, XCircle } from "lucide-react";
import { Badge, Button, Card, CardHeader, Checkbox, ConfirmDialog, EmptyState, ErrorState, Field, Input, Modal, Select, Skeleton, Textarea } from "../../components/ui";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { fmtDateTime } from "../../utils/format";

const RULE_KINDS = {
  NO_REPLY: { label: "Follow-up message", hint: "days without a reply" },
  MARK_DORMANT: { label: "Mark Dormant", hint: "days without a reply" },
  MARK_DEAD: { label: "Mark Dead", hint: "days without a reply" },
  RE_ENGAGE: { label: "Re-engagement message", hint: "days after the lead became Dead" },
};
const KB_CATEGORIES = ["TREATMENT", "HOSPITAL", "PRICE", "VISA", "TRAVEL", "POLICY", "FAQ"];
const label = (s) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ");

/** Claude API key: typed here, sent once to the backend, stored encrypted. The browser never gets it back. */
function ApiKeyCard({ settings, onChange }) {
  const toast = useToast();
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { data: status, loading, reload } = useApi("/ai/status");

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await api.put("/ai/api-key", { apiKey: key.trim() });
      setKey("");
      onChange(r);
      await reload();
      if (r.connection?.connected) toast.success("Claude API key saved and verified.");
      else toast.error(`Key saved, but the check failed: ${r.connection?.error ?? "unknown error"}`);
    } catch (err) { toast.error(err); } finally { setSaving(false); }
  };
  const remove = async () => {
    try { onChange(await api.del("/ai/api-key")); await reload(); toast.success("Claude API key removed."); } catch (err) { toast.error(err); } finally { setConfirmRemove(false); }
  };
  const check = async () => { setChecking(true); try { await reload(); } finally { setChecking(false); } };

  return (
    <Card>
      <CardHeader title="Claude API connection" subtitle="The key is stored encrypted on the server. It is never shown again, sent to browsers or written to logs." />
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3 text-sm">
          {loading ? <Skeleton className="h-5 w-48" /> : status?.connected
            ? <><CheckCircle2 className="h-5 w-5 text-emerald-500" /><span className="font-semibold text-emerald-700">Connected</span><span className="text-slate-500">· {status.keySource === "env" ? "key from the server's .env" : `key ending ${settings.apiKeyLast4 ?? "••••"}`}</span></>
            : <><XCircle className="h-5 w-5 text-rose-500" /><span className="font-semibold text-rose-700">Not connected</span><span className="text-slate-600">· {status?.error}</span></>}
          <Button size="sm" variant="ghost" icon={RotateCw} loading={checking} onClick={check} className="ml-auto">Check again</Button>
        </div>
        {settings.apiKeySaved && <p className="text-xs text-slate-500">Saved key ending <span className="font-mono font-semibold">{settings.apiKeyLast4}</span>, updated {fmtDateTime(settings.apiKeyUpdatedAt)}. Saving a new key replaces it.</p>}
        {!settings.apiKeySaved && settings.envKeyPresent && <p className="text-xs text-slate-500">Using ANTHROPIC_API_KEY from the server environment. A key saved here takes priority.</p>}
        <form onSubmit={save} className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field label={settings.apiKeySaved ? "Replace API key" : "Claude API key"} hint="Create one at console.anthropic.com › API keys. It starts with sk-ant-." className="flex-1">
            <Input type="password" autoComplete="off" spellCheck={false} placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} icon={KeyRound} />
          </Field>
          <Button type="submit" variant="solid" icon={ShieldCheck} loading={saving} disabled={key.trim().length < 20}>Save & verify</Button>
        </form>
        {settings.apiKeySaved && <Button size="sm" variant="danger-ghost" icon={Trash2} onClick={() => setConfirmRemove(true)}>Remove saved key</Button>}
      </div>
      <ConfirmDialog open={confirmRemove} danger title="Remove the Claude API key?" confirmLabel="Remove" onClose={() => setConfirmRemove(false)} onConfirm={remove}
        message="The AI assistant stops reading messages and drafting replies until a key is added again (or ANTHROPIC_API_KEY is set on the server)." />
    </Card>
  );
}

const LEAD_MODES = {
  DRAFT: { label: "Draft", hint: "The AI writes a reply and a person approves it before it is sent." },
  AUTO: { label: "Auto", hint: "Every message is answered at once, without approval. Medical, complaint and payment-dispute messages get an acknowledgement, and a person writes the full answer. Emails from company addresses are only drafted." },
  OFF: { label: "Off", hint: "The AI does not reply to new leads." },
};

/** Which AI reply mode new leads start with, plus a one-off switch for leads that are already open. */
function LeadModeRow({ settings, saving, patch }) {
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const [applying, setApplying] = useState(false);
  const mode = settings.defaultLeadAiMode ?? "DRAFT";
  const apply = async () => {
    setApplying(true);
    try {
      const r = await api.post("/ai/settings/apply-lead-mode", { mode });
      toast.success(r.updated ? `${r.updated} open lead${r.updated === 1 ? "" : "s"} switched to ${LEAD_MODES[mode].label}.` : "All open leads already use this mode.");
    } catch (err) { toast.error(err); } finally { setApplying(false); setConfirm(false); }
  };
  return (
    <div className="space-y-2 rounded-xl border border-slate-200 p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-slate-800">AI replies for new leads</p>
          <p className="text-xs text-slate-500">{LEAD_MODES[mode].hint} You can still change it on each lead.</p>
        </div>
        <div className="flex gap-1" role="group" aria-label="AI replies for new leads">
          {Object.entries(LEAD_MODES).map(([k, m]) => (
            <Button key={k} size="sm" variant={mode === k ? "solid" : "secondary"} aria-pressed={mode === k} disabled={saving || mode === k}
              onClick={() => patch({ defaultLeadAiMode: k }, `New leads now start in ${m.label} mode.`)}>{m.label}</Button>
          ))}
        </div>
      </div>
      {mode === "AUTO" && settings.dryRun && <p className="text-xs font-semibold text-amber-700">Dry-run is on, so automatic replies are only recorded, not sent.</p>}
      <Button size="sm" variant="ghost" loading={applying} onClick={() => setConfirm(true)}>Apply to open leads too</Button>
      <ConfirmDialog open={confirm} title={`Switch all open leads to ${LEAD_MODES[mode].label}?`} confirmLabel="Switch" onClose={() => setConfirm(false)} onConfirm={apply}
        message="Every open lead changes to this AI reply mode. Leads someone turned Off stay Off, and closed or opted-out leads are not changed." />
    </div>
  );
}

function AutomationCard({ settings, onChange }) {
  const toast = useToast();
  const [f, setF] = useState(settings);
  const [saving, setSaving] = useState(false);
  useEffect(() => setF(settings), [settings]);
  const patch = async (body, msg) => {
    setSaving(true);
    try { const r = await api.patch("/ai/settings", body); onChange(r); toast.success(msg ?? "AI settings saved."); } catch (err) { toast.error(err); } finally { setSaving(false); }
  };
  const hours = Array.from({ length: 25 }, (_, h) => h);
  return (
    <Card>
      <CardHeader title="Automation" subtitle="Switches that apply to every lead." />
      <div className="space-y-4 p-5">
        <div className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 p-3">
          <div><p className="text-sm font-semibold text-slate-800">Dry-run mode</p><p className="text-xs text-slate-500">The AI reads, drafts and plans follow-ups, but nothing is sent to patients. Sends are recorded on the lead timeline instead.</p>{settings.dryRunForcedByEnv && <p className="mt-1 text-xs font-semibold text-amber-700">Forced on by AI_DRY_RUN=true on the server.</p>}</div>
          <Button size="sm" variant={settings.dryRun ? "solid" : "secondary"} disabled={saving || settings.dryRunForcedByEnv} onClick={() => patch({ dryRun: !settings.dryRun }, settings.dryRun ? "Dry-run off: approved and automatic messages will now be sent." : "Dry-run on: nothing will be sent.")}>{settings.dryRun ? "On" : "Off"}</Button>
        </div>
        <div className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 p-3">
          <div><p className="text-sm font-semibold text-slate-800">Pause everything</p><p className="text-xs text-slate-500">Stops all AI replies, automatic follow-ups and status changes at once. Queued messages wait until you resume.</p></div>
          <Button size="sm" variant={settings.globalPause ? "danger" : "secondary"} icon={PauseCircle} disabled={saving} onClick={() => patch({ globalPause: !settings.globalPause }, settings.globalPause ? "AI resumed." : "AI paused.")}>{settings.globalPause ? "Paused" : "Running"}</Button>
        </div>
        <LeadModeRow settings={settings} saving={saving} patch={patch} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Reply & template model"><Input value={f.replyModel ?? ""} onChange={(e) => setF((s) => ({ ...s, replyModel: e.target.value }))} /></Field>
          <Field label="Classification & summary model"><Input value={f.classifyModel ?? ""} onChange={(e) => setF((s) => ({ ...s, classifyModel: e.target.value }))} /></Field>
          <Field label="Send from (patient's local time)"><Select value={f.sendWindowStart} onChange={(e) => setF((s) => ({ ...s, sendWindowStart: Number(e.target.value) }))}>{hours.slice(0, 24).map((h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}</Select></Field>
          <Field label="Send until"><Select value={f.sendWindowEnd} onChange={(e) => setF((s) => ({ ...s, sendWindowEnd: Number(e.target.value) }))}>{hours.slice(1).map((h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}</Select></Field>
        </div>
        <Button variant="solid" icon={Save} loading={saving} onClick={() => patch({ replyModel: f.replyModel?.trim() || null, classifyModel: f.classifyModel?.trim() || null, sendWindowStart: f.sendWindowStart, sendWindowEnd: f.sendWindowEnd })}>Save</Button>
      </div>
    </Card>
  );
}

function RulesCard() {
  const toast = useToast();
  const { data, loading, error, reload, setData } = useApi("/ai/rules");
  const [saving, setSaving] = useState(false);
  if (loading && !data) return <Card><Skeleton className="m-5 h-40" /></Card>;
  if (error) return <Card><ErrorState error={error} onRetry={reload} /></Card>;
  const rules = data ?? [];
  const update = (i, patch) => setData(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const save = async () => {
    setSaving(true);
    try { setData(await api.put("/ai/rules", { rules: rules.map(({ kind, dayOffset, active, templatePurpose }) => ({ kind, dayOffset: Number(dayOffset), active, templatePurpose: templatePurpose ?? null })) })); toast.success("Follow-up rules saved."); } catch (err) { toast.error(err); } finally { setSaving(false); }
  };
  return (
    <Card>
      <CardHeader title="Follow-up rules" subtitle="Counted from the first unanswered message. Any reply cancels pending follow-ups and reopens Dormant/Dead leads. Messages go only to opted-in patients, as Meta-approved templates on WhatsApp." />
      <div className="space-y-2 p-5">
        {rules.map((r, i) => (
          <div key={`${r.kind}-${i}`} className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 p-2.5">
            <Checkbox checked={r.active} onChange={(e) => update(i, { active: e.target.checked })} />
            <Select className="w-52" value={r.kind} onChange={(e) => update(i, { kind: e.target.value })}>{Object.entries(RULE_KINDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</Select>
            <span className="text-sm text-slate-500">after</span>
            <Input type="number" min={1} max={365} className="w-20" value={r.dayOffset} onChange={(e) => update(i, { dayOffset: e.target.value })} />
            <span className="text-sm text-slate-500">{RULE_KINDS[r.kind].hint}</span>
            <Button size="icon-sm" variant="danger-ghost" icon={Trash2} className="ml-auto" onClick={() => setData(rules.filter((_, j) => j !== i))} aria-label="Remove rule" />
          </div>
        ))}
        <div className="flex flex-wrap gap-2 pt-1">
          <Button size="sm" icon={Plus} onClick={() => setData([...rules, { kind: "NO_REPLY", dayOffset: 21, active: true }])}>Add rule</Button>
          <Button size="sm" variant="solid" icon={Save} loading={saving} onClick={save}>Save rules</Button>
        </div>
        <p className="flex items-center gap-1.5 pt-1 text-xs text-slate-500"><Clock className="h-3.5 w-3.5" />Only messages due within the last 2 days are sent, so old leads are never messaged in bulk.</p>
      </div>
    </Card>
  );
}

function KnowledgeModal({ open, onClose, item, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ category: "TREATMENT", title: "", content: "" });
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open) setF(item ? { category: item.category, title: item.title, content: item.content } : { category: "TREATMENT", title: "", content: "" }); }, [open, item]);
  const save = async () => {
    setSaving(true);
    try { if (item) await api.patch(`/ai/knowledge/${item.id}`, f); else await api.post("/ai/knowledge", f); toast.success(item ? "Saved. Approve it again so the AI can use the new text." : "Added. Approve it so the AI can use it."); onSaved(); } catch (err) { toast.error(err); } finally { setSaving(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title={item ? "Edit knowledge item" : "Add knowledge item"} subtitle="Facts the AI may use in replies. Only approved items are sent to Claude." footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Save</Button></>}>
      <div className="space-y-3">
        <Field label="Category"><Select value={f.category} onChange={(e) => setF((s) => ({ ...s, category: e.target.value }))}>{KB_CATEGORIES.map((c) => <option key={c} value={c}>{label(c)}</option>)}</Select></Field>
        <Field label="Title"><Input value={f.title} onChange={(e) => setF((s) => ({ ...s, title: e.target.value }))} /></Field>
        <Field label="Content" hint="Write exactly what the AI may say. Prices here are the only prices it will quote."><Textarea rows={6} value={f.content} onChange={(e) => setF((s) => ({ ...s, content: e.target.value }))} /></Field>
      </div>
    </Modal>
  );
}

function KnowledgeCard() {
  const toast = useToast();
  const { data, loading, error, reload } = useApi("/ai/knowledge");
  const [modal, setModal] = useState(null);
  const approve = async (it, approved) => { try { await api.post(`/ai/knowledge/${it.id}/approve`, { approved }); reload(); } catch (err) { toast.error(err); } };
  const archive = async (it) => { try { await api.patch(`/ai/knowledge/${it.id}`, { active: false }); reload(); } catch (err) { toast.error(err); } };
  return (
    <Card>
      <CardHeader title="Approved knowledge base" subtitle="Treatments, hospitals, prices, visa and travel facts. The AI says a team member will confirm anything not listed here." actions={<Button size="sm" icon={Plus} onClick={() => setModal({})}>Add item</Button>} />
      <div className="space-y-2 p-5">
        {loading && !data && <Skeleton className="h-24" />}
        {error && <ErrorState error={error} onRetry={reload} />}
        {data && !data.length && <EmptyState icon={BookOpen} title="No knowledge yet" message="Add your treatments, hospitals, package prices and visa steps so the AI can answer from them." />}
        {data?.map((it) => (
          <div key={it.id} className="rounded-xl border border-slate-200 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="sky">{label(it.category)}</Badge><p className="font-semibold text-slate-800">{it.title}</p>
              {it.approved ? <Badge tone="emerald">Approved · v{it.version}</Badge> : <Badge tone="amber">Not approved</Badge>}
              <span className="ml-auto flex gap-1">
                <Button size="sm" variant={it.approved ? "ghost" : "success"} onClick={() => approve(it, !it.approved)}>{it.approved ? "Unapprove" : "Approve"}</Button>
                <Button size="sm" variant="ghost" onClick={() => setModal({ item: it })}>Edit</Button>
                <Button size="icon-sm" variant="danger-ghost" icon={Trash2} onClick={() => archive(it)} aria-label="Archive" />
              </span>
            </div>
            <p className="mt-1 whitespace-pre-wrap text-sm text-slate-600">{it.content}</p>
          </div>
        ))}
      </div>
      <KnowledgeModal open={!!modal} item={modal?.item} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />
    </Card>
  );
}

export default function AiSettingsTab() {
  const { data, loading, error, reload, setData } = useApi("/ai/settings");
  if (loading && !data) return <Skeleton className="h-64" />;
  if (error) return <Card><ErrorState error={error} onRetry={reload} /></Card>;
  const onChange = (s) => setData((prev) => ({ ...prev, ...s }));
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2 text-sm text-slate-500"><Sparkles className="h-4 w-4 text-violet-500" />The AI never diagnoses, gives medical advice or invents prices, hands symptoms, emergencies, complaints and payment disputes to a person, and only messages patients who have not opted out.</div>
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <ApiKeyCard settings={data} onChange={onChange} />
        <AutomationCard settings={data} onChange={onChange} />
        <RulesCard />
        <KnowledgeCard />
      </div>
    </div>
  );
}
