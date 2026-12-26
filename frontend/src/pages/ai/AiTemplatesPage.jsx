import { useEffect, useMemo, useState } from "react";
import { Copy, FileText, History, Languages, Plus, Search, Send, Sparkles } from "lucide-react";
import { cx, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Select, Skeleton, Textarea } from "../../components/ui";
import { ChannelIcon } from "../../components/ChannelIcon";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { fmtDateTime } from "../../utils/format";

const PURPOSES = ["WELCOME", "REPORT_REQUEST", "QUOTE", "FOLLOW_UP", "TRAVEL", "POST_TREATMENT", "RE_ENGAGEMENT"];
const META_TONE = { NOT_SUBMITTED: "slate", PENDING: "amber", APPROVED: "emerald", REJECTED: "rose" };
const CHANNELS = [["WHATSAPP", "WhatsApp"], ["INSTAGRAM", "Instagram"], ["FACEBOOK", "Facebook"], ["GMAIL", "Email"]];
const CHANNEL_NAME = Object.fromEntries(CHANNELS);
const LANGUAGES = [["en", "English"], ["hi", "Hindi"], ["hi-latn", "Hinglish"], ["bn", "Bengali"], ["mr", "Marathi"], ["gu", "Gujarati"], ["ta", "Tamil"], ["te", "Telugu"], ["kn", "Kannada"], ["ml", "Malayalam"], ["pa", "Punjabi"], ["ur", "Urdu"], ["ne", "Nepali"], ["ar", "Arabic"], ["fa", "Persian"], ["ru", "Russian"], ["uz", "Uzbek"], ["sw", "Swahili"], ["am", "Amharic"], ["so", "Somali"], ["fr", "French"], ["es", "Spanish"], ["pt", "Portuguese"], ["my", "Burmese"], ["id", "Indonesian"]];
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
    <Modal open={open} onClose={onClose} size="lg" title={template ? `Edit: ${template.title} (${CHANNEL_NAME[template.channel]}, ${template.languageLabel})` : "New template"} subtitle={template?.automationKey ? `Used: ${template.usedWhen}. Keep the words in {curly braces}: the CRM fills them in.` : "Placeholders: {firstName}, {name}, {treatment}, {leadCode}. Editing the text creates a new version."}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Save</Button></>}>
      <div className="space-y-3">
        {!template && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field label="Name" className="col-span-2"><Input value={f.name ?? ""} onChange={set("name")} /></Field>
            <Field label="Purpose"><Select value={f.purpose} onChange={set("purpose")}>{PURPOSES.map((p) => <option key={p} value={p}>{label(p)}</option>)}</Select></Field>
            <Field label="Channel"><Select value={f.channel} onChange={set("channel")}>{CHANNELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
            <Field label="Language"><Select value={f.language} onChange={set("language")}>{LANGUAGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
          </div>
        )}
        {!template?.automationKey && <div className="flex flex-col gap-2 rounded-xl border border-violet-100 bg-violet-50/50 p-3 sm:flex-row sm:items-end">
          <Field label="Ask the AI to write it (optional instructions)" className="flex-1"><Input value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="e.g. mention we can arrange a video consultation" /></Field>
          <Button icon={Sparkles} loading={generating} onClick={generate}>Generate</Button>
        </div>}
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
        {template && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!f.active} onChange={(e) => setF((s) => ({ ...s, active: e.target.checked }))} />Active (may be sent)</label>}
      </div>
    </Modal>
  );
}

/** One message with its copies: a tab per channel, and a language list when there are translations. */
function TemplateCard({ group, channel: wanted, language: wantedLanguage, canManage, onEdit, onHistory, onChanged }) {
  const toast = useToast();
  const [channel, setChannel] = useState(null);
  const [language, setLanguage] = useState(null);
  const [translating, setTranslating] = useState(false);
  const channels = CHANNELS.map(([c]) => c).filter((c) => group.items.some((t) => t.channel === c));
  const ch = [wanted, channel].find((c) => c && channels.includes(c)) ?? channels[0];
  const copies = group.items.filter((t) => t.channel === ch).sort((a, b) => (a.translatedFromId ? 1 : 0) - (b.translatedFromId ? 1 : 0) || a.languageLabel.localeCompare(b.languageLabel));
  const t = copies.find((x) => x.language === (language ?? wantedLanguage)) ?? copies[0];
  const missing = LANGUAGES.filter(([code]) => !copies.some((x) => x.language === code));
  const translate = async (code) => {
    if (!code) return;
    setTranslating(true);
    try {
      await api.post(`/ai/templates/${copies[0].id}/translate`, { language: code });
      await onChanged();
      setLanguage(code);
      toast.success("Translated. Please check the text.");
    } catch (e) { toast.error(e); } finally { setTranslating(false); }
  };
  return (
    <Card className="flex flex-col p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="min-w-0 font-bold text-slate-900 [overflow-wrap:anywhere]">{group.title}</h2>
        <div className="flex flex-wrap gap-1.5">
          <Badge tone="sky">{label(t.purpose)}</Badge>
          <Badge tone={t.automationKey ? "emerald" : "slate"}>{t.automationKey ? "Automatic" : "Made by your team"}</Badge>
          {!t.active && <Badge tone="gray">Inactive</Badge>}
        </div>
      </div>
      <p className="mt-1 flex items-start gap-1.5 text-sm text-slate-600"><Send className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span><span className="font-semibold">When:</span> {group.usedWhen}</span></p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Channel" className="flex flex-wrap gap-1">
          {channels.map((c) => (
            <button key={c} type="button" aria-pressed={c === ch} disabled={!!wanted && c !== ch} onClick={() => setChannel(c)}
              className={cx("inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold disabled:opacity-40", c === ch ? "border-indigo-300 bg-indigo-50 text-indigo-700" : "border-slate-200 text-slate-600 hover:bg-slate-50")}>
              <ChannelIcon channel={c} />{CHANNEL_NAME[c]}
            </button>
          ))}
        </div>
        {copies.length > 1
          ? <Select aria-label="Language" className="h-9 w-auto" value={t.language} onChange={(e) => setLanguage(e.target.value)}>{copies.map((x) => <option key={x.id} value={x.language}>{x.languageLabel}</option>)}</Select>
          : <Badge>{t.languageLabel}</Badge>}
        {t.translatedFromId && <Badge tone="violet">AI translation</Badge>}
        {ch === "WHATSAPP" && <Badge tone={META_TONE[t.metaStatus]}>Meta: {label(t.metaStatus)}</Badge>}
      </div>
      <p dir="auto" className="mt-3 flex-1 whitespace-pre-wrap rounded-xl bg-slate-50 p-3 text-sm text-slate-700 [overflow-wrap:anywhere]">{t.body}</p>
      <div className="mt-2 flex flex-wrap items-center gap-1">
        {canManage && <Button size="sm" variant="ghost" onClick={() => onEdit(t)}>Edit</Button>}
        <Button size="sm" variant="ghost" icon={History} onClick={() => onHistory(t)}>Versions ({t.versions.length})</Button>
        {ch === "WHATSAPP" && <Button size="sm" variant="ghost" icon={Copy} onClick={() => { navigator.clipboard?.writeText(t.metaBody); toast.success("Meta-format text copied."); }}>Copy for Meta</Button>}
        {canManage && missing.length > 0 && (
          <label className="ml-auto inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600">
            <Languages className="h-4 w-4" /><span className="sr-only">Add a language</span>
            <Select className="h-9 w-auto text-xs" value="" disabled={translating} onChange={(e) => translate(e.target.value)}>
              <option value="">{translating ? "Translating…" : "Add language"}</option>
              {missing.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          </label>
        )}
      </div>
    </Card>
  );
}

/** Copies of one message (channels, translations) belong on one card. */
function groupTemplates(rows) {
  const groups = new Map();
  for (const t of rows) {
    const key = t.automationKey ?? t.translatedFromId ?? t.id;
    if (!groups.has(key)) groups.set(key, { key, title: t.title, usedWhen: t.usedWhen, purpose: t.purpose, automatic: !!t.automationKey, items: [] });
    const g = groups.get(key);
    g.items.push(t);
    if (t.id === key) g.title = t.title;
  }
  return [...groups.values()].sort((a, b) => PURPOSES.indexOf(a.purpose) - PURPOSES.indexOf(b.purpose) || a.title.localeCompare(b.title));
}

export default function AiTemplatesPage() {
  const { can } = useAuth();
  const { data, loading, error, reload } = useApi("/ai/templates");
  const [modal, setModal] = useState(null);
  const [history, setHistory] = useState(null);
  const [filter, setFilter] = useState({ q: "", channel: "", purpose: "", language: "" });
  const setF = (k) => (e) => setFilter((s) => ({ ...s, [k]: e.target.value }));
  const languages = useMemo(() => [...new Map((data ?? []).map((t) => [t.language, t.languageLabel])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [data]);
  const groups = useMemo(() => {
    const q = filter.q.trim().toLowerCase();
    return groupTemplates(data ?? []).filter((g) =>
      (!filter.purpose || g.purpose === filter.purpose)
      && g.items.some((t) => (!filter.channel || t.channel === filter.channel) && (!filter.language || t.language === filter.language))
      && (!q || `${g.title} ${g.usedWhen} ${g.items.map((t) => t.body).join(" ")}`.toLowerCase().includes(q)));
  }, [data, filter]);
  return (
    <div>
      <PageHeader title="Message templates" subtitle="Each card is one message, with a copy for every channel. Patients get it in the language they write in: the AI translates it the first time and saves the translation here." actions={can("templates.manage") && <Button variant="primary" icon={Plus} onClick={() => setModal({})}>New template</Button>} />
      <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <Input icon={Search} aria-label="Search templates" placeholder="Search templates" value={filter.q} onChange={setF("q")} />
        <Select aria-label="Channel" value={filter.channel} onChange={setF("channel")}><option value="">All channels</option>{CHANNELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
        <Select aria-label="Purpose" value={filter.purpose} onChange={setF("purpose")}><option value="">All purposes</option>{PURPOSES.map((p) => <option key={p} value={p}>{label(p)}</option>)}</Select>
        <Select aria-label="Language" value={filter.language} onChange={setF("language")}><option value="">All languages</option>{languages.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
      </div>
      {loading && !data && <Skeleton className="h-48" />}
      {error && <Card><ErrorState error={error} onRetry={reload} /></Card>}
      {data && !groups.length && <Card><EmptyState icon={FileText} title={data.length ? "No template matches" : "No templates yet"} message={data.length ? "Change the search or the filters." : "Create a template, or ask the CRM Assistant to write one."} /></Card>}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {groups.map((g) => (
          <TemplateCard key={g.key} group={g} channel={filter.channel} language={filter.language} canManage={can("templates.manage")} onEdit={(template) => setModal({ template })} onHistory={setHistory} onChanged={reload} />
        ))}
      </div>
      <TemplateModal open={!!modal} template={modal?.template} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />
      <Modal open={!!history} onClose={() => setHistory(null)} title={`${history?.title ?? ""} – versions`} size="lg">
        <div className="space-y-2">{history?.versions.map((v) => (
          <div key={v.id} className="rounded-xl border border-slate-200 p-3">
            <p className="text-xs font-semibold text-slate-500">v{v.version} · {fmtDateTime(v.createdAt)}{v.note ? ` · ${v.note}` : ""}{v.version === history.currentVersion ? " · current" : ""}</p>
            <p dir="auto" className="mt-1 whitespace-pre-wrap text-sm text-slate-700">{v.body}</p>
          </div>
        ))}</div>
      </Modal>
    </div>
  );
}
