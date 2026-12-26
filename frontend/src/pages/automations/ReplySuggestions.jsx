import { useState } from "react";
import { Sparkles, X } from "lucide-react";
import { Button, Select } from "../../components/ui";
import { useToast } from "../../contexts/ToastContext";
import { api } from "../../services/api";

/** Inbox: 2–3 AI reply ideas. Clicking one only fills the composer; a person always sends it. */
export default function ReplySuggestions({ conversationId, onPick }) {
  const toast = useToast();
  const [language, setLanguage] = useState("patient");
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState(null);
  const load = async () => {
    setBusy(true);
    try { const r = await api.post(`/conversations/${conversationId}/ai-suggestions`, { language }); setItems(r.suggestions); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" icon={Sparkles} loading={busy} onClick={load}>Suggest replies</Button>
        <Select className="h-8 w-40 text-xs" value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="Suggestion language">
          <option value="patient">Patient's language</option><option value="en">English</option>
        </Select>
        {items && <button type="button" onClick={() => setItems(null)} className="rounded p-1 text-slate-400 hover:text-slate-700" aria-label="Hide suggestions"><X className="h-3.5 w-3.5" /></button>}
      </div>
      {items?.length > 0 && (
        <div className="order-first grid max-h-48 basis-full gap-2 overflow-y-auto sm:grid-cols-3">
          {items.map((s, i) => (
            <button key={i} type="button" onClick={() => { onPick(s.text); setItems(null); }} className="rounded-xl border border-violet-200 bg-violet-50/50 p-2.5 text-left text-xs text-slate-700 hover:border-violet-400">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-violet-600">{s.tone}</span>{s.text}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
