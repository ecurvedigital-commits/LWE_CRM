import { useEffect, useState } from "react";
import { Copy, FileText, History, Plus, Sparkles } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Skeleton, Textarea } from "../../components/ui";
import { ChannelIcon } from "../../components/ChannelIcon";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { fmtDateTime } from "../../utils/format";

const PURPOSES = ["WELCOME", "REPORT_REQUEST", "QUOTE", "FOLLOW_UP", "TRAVEL", "POST_TREATMENT", "RE_ENGAGEMENT"];
const META_TONE = { NOT_SUBMITTED: "slate", PENDING: "amber", APPROVED: "emerald", REJECTED: "rose" };
const label = (s) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ");

function TemplateModal({ open, onClose, template, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({});
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [instructions, setInstructions] = useState("");
  useEffect(() => {
    if (!open) return;
    setInstructions("");
    setF(template
      ? { body: template.body, note: "", metaTemplateName: template.metaTemplateName ?? "", metaLanguage: template.metaLanguage ?? "", metaStatus: template.metaStatus, active: template.active }
      : { name: "", purpose: "FOLLOW_UP", channel: "WHATSAPP", language: "en", body: "", metaTemplateName: "", metaLanguage: "" });
  }, [open, template]);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const generate = async () => {
    setGenerating(true);
    try {
      const r = await api.post("/ai/templates/generate", { purpose: template?.purpose ?? f.purpose, channel: template?.channel ?? f.channel, language: template?.language ?? f.language, ...(instructions.trim() ? { instructions: instructions.trim() } : {}) });
      setF((s) => ({ ...s, body: r.body }));
      toast.success(`Draft written (${r.notes}). Review it before saving.`);
    } catch (e) { toast.error(e); } finally { setGenerating(false); }
  };
  const save = async () => {
    setSaving(true);
    const meta = { metaTemplateName: f.metaTemplateName?.trim() || null, metaLanguage: f.metaLanguage?.trim() || null };
    try {
      if (template) await api.patch(`/ai/templates/${template.id}`, { ...(f.body !== template.body ? { body: f.body, note: f.note || undefined } : {}), ...meta, metaStatus: f.metaStatus, active: f.active });
      else await api.post("/ai/templates", { name: f.name, purpose: f.purpose, channel: f.channel, language: f.language, body: f.body, ...meta });
      toast.success(template && f.body !== template.body ? "Saved as a new version." : "Template saved.");
      onSaved();
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };
  const channel = template?.channel ?? f.channel;
  return (
    <Modal open={open} onClose={onClose} size="lg" title={template ? `Edit ${template.name}` : "New template"} subtitle="Placeholders: {firstName}, {name}, {treatment}, {leadCode}. Editing the text creates a new version."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Save</Button></>}>
      <div className="space-y-3">
        {!template && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field label="Name" className="col-span-2"><Input value={f.name ?? ""} onChange={set("name")} /></Field>
            <Field label="Purpose"><Select value={f.purpose} onChange={set("purpose")}>{PURPOSES.map((p) => <option key={p} value={p}>{label(p)}</option>)}</Select></Field>
            <Field label="Channel"><Select value={f.channel} onChange={set("channel")}><option value="WHATSAPP">WhatsApp</option><option value="GMAIL">Email</option></Select></Field>
            <Field label="Language"><Input value={f.language ?? ""} onChange={set("language")} placeholder="en" /></Field>
          </div>
        )}
        <div className="flex flex-col gap-2 rounded-xl border border-violet-100 bg-violet-50/50 p-3 sm:flex-row sm:items-end">
          <Field label="Ask the AI to write it (optional instructions)" className="flex-1"><Input value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="e.g. mention we can arrange a video consultation" /></Field>
          <Button icon={Sparkles} loading={generating} onClick={generate}>Generate</Button>
        </div>
        <Field label="Text"><Textarea rows={7} value={f.body ?? ""} onChange={set("body")} /></Field>
        {template && f.body !== template.body && <Field label="Version note"><Input value={f.note ?? ""} onChange={set("note")} placeholder="What changed?" /></Field>}
        {channel === "WHATSAPP" && (
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 p-3 sm:grid-cols-3">
            <p className="text-xs text-slate-500 sm:col-span-3">Outside WhatsApp's 24-hour window only Meta-approved templates can be sent. Create the template in WhatsApp Manager with the text below (placeholders become {"{{1}}"}, {"{{2}}"}…), then enter its name here and mark it approved once Meta approves it.</p>
            <Field label="Meta template name"><Input value={f.metaTemplateName ?? ""} onChange={set("metaTemplateName")} placeholder="followup_day1_en" /></Field>
            <Field label="Meta language code"><Input value={f.metaLanguage ?? ""} onChange={set("metaLanguage")} placeholder="en_US" /></Field>
            {template && <Field label="Meta approval"><Select value={f.metaStatus} onChange={set("metaStatus")}>{Object.keys(META_TONE).map((s) => <option key={s} value={s}>{label(s)}</option>)}</Select></Field>}
          </div>
        )}
        {template && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!f.active} onChange={(e) => setF((s) => ({ ...s, active: e.target.checked }))} />Active (used for automatic follow-ups)</label>}
      </div>
    </Modal>
  );
}

export default function AiTemplatesPage() {
  const { can } = useAuth();
  const toast = useToast();
  const { data, loading, error, reload } = useApi("/ai/templates");
  const [modal, setModal] = useState(null);
  const [history, setHistory] = useState(null);
  return (
    <div>
      <PageHeader title="Message templates" subtitle="Welcome, report request, quote, follow-up, travel, post-treatment and re-engagement messages. Automatic follow-ups use the active template in the patient's language." actions={can("ai.manage") && <Button variant="primary" icon={Plus} onClick={() => setModal({})}>New template</Button>} />
      {loading && !data && <Skeleton className="h-48" />}
      {error && <Card><ErrorState error={error} onRetry={reload} /></Card>}
      {data && !data.length && <Card><EmptyState icon={FileText} title="No templates yet" message="Create a follow-up and a re-engagement template so automatic follow-ups can be sent." /></Card>}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {data?.map((t) => (
          <Card key={t.id} className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              <ChannelIcon channel={t.channel} /><p className="font-bold text-slate-900">{t.name}</p>
              <Badge tone="sky">{label(t.purpose)}</Badge><Badge>{t.language}</Badge><Badge tone="violet">v{t.currentVersion}</Badge>
              {t.channel === "WHATSAPP" && <Badge tone={META_TONE[t.metaStatus]}>Meta: {label(t.metaStatus)}</Badge>}
              {!t.active && <Badge tone="gray">Inactive</Badge>}
            </div>
            <p className="mt-2 whitespace-pre-wrap rounded-xl bg-slate-50 p-3 text-sm text-slate-700">{t.body}</p>
            <div className="mt-2 flex flex-wrap gap-1">
              {can("ai.manage") && <Button size="sm" variant="ghost" onClick={() => setModal({ template: t })}>Edit</Button>}
              <Button size="sm" variant="ghost" icon={History} onClick={() => setHistory(t)}>Versions ({t.versions.length})</Button>
              {t.channel === "WHATSAPP" && <Button size="sm" variant="ghost" icon={Copy} onClick={() => { navigator.clipboard?.writeText(t.metaBody); toast.success("Meta-format text copied."); }}>Copy for Meta</Button>}
            </div>
          </Card>
        ))}
      </div>
      <TemplateModal open={!!modal} template={modal?.template} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />
      <Modal open={!!history} onClose={() => setHistory(null)} title={`${history?.name ?? ""} – versions`} size="lg">
        <div className="space-y-2">{history?.versions.map((v) => (
          <div key={v.id} className="rounded-xl border border-slate-200 p-3">
            <p className="text-xs font-semibold text-slate-500">v{v.version} · {fmtDateTime(v.createdAt)}{v.note ? ` · ${v.note}` : ""}{v.version === history.currentVersion ? " · current" : ""}</p>
            <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">{v.body}</p>
          </div>
        ))}</div>
      </Modal>
    </div>
  );
}
