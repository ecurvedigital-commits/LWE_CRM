import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { ChannelIcon } from "../../components/ChannelIcon";
import { LeadStatusBadge } from "../../components/StatusBadge";
import { Input } from "../../components/ui";
import { useApi, useDebounce } from "../../hooks/useApi";
import { customerDisplayName } from "../../utils/format";

const FILTER_MS = 1000;
const SUGGEST_MS = 250;

/**
 * Search for the leads list: suggestions appear while typing, and the list itself is filtered a second after the last
 * key, or at once with Enter or the clear button. `value` is the search the list uses now.
 */
export default function LeadSearchInput({ value, onSearch, onOpen, label = "Search" }) {
  const [text, setText] = useState(value);
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);
  const inputRef = useRef(null);
  const typed = text.trim();
  const asked = useDebounce(typed, SUGGEST_MS);
  const suggesting = open && typed.length >= 2 && asked.length >= 2;
  const { data: rows, error } = useApi("/leads", { search: asked, page: 1, pageSize: 6 }, { enabled: suggesting, keepPrevious: false });

  // The search was changed from outside (a link, a saved filter): show it.
  useEffect(() => { setText((t) => (t.trim() === value ? t : value)); }, [value]);
  useEffect(() => {
    if (typed === value) return undefined;
    const t = setTimeout(() => onSearch(typed), FILTER_MS);
    return () => clearTimeout(t);
  }, [typed, value]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const outside = (e) => { if (!boxRef.current?.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, []);

  const onKeyDown = (e) => {
    if (e.key === "Escape") setOpen(false);
    if (e.key === "Enter" && e.target === inputRef.current) { e.preventDefault(); setOpen(false); if (typed !== value) onSearch(typed); }
  };
  const clear = () => { setText(""); setOpen(false); if (value) onSearch(""); inputRef.current?.focus(); };

  return (
    <div className="relative sm:col-span-2" ref={boxRef} onKeyDown={onKeyDown}>
      <span className="mb-1.5 block text-xs font-semibold text-slate-700">{label}</span>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <Input ref={inputRef} className="h-10 pl-9 pr-9" value={text} onChange={(e) => { setText(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
          placeholder="Name, phone, email, lead ID…" aria-label={label} autoComplete="off" />
        {text && <button type="button" onClick={clear} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Clear search"><X className="h-4 w-4" /></button>}
      </div>
      {suggesting && (
        <div className="absolute inset-x-0 z-10 mt-1 max-h-80 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl" role="group" aria-label="Matching leads">
          {error ? <p className="px-2.5 py-2 text-sm text-rose-600">{error.message}</p>
            : !rows ? <p className="px-2.5 py-2 text-sm text-slate-500">Searching…</p>
            : !rows.length ? <p className="px-2.5 py-2 text-sm text-slate-500">No leads match “{asked}”.</p>
            : rows.map((l) => (
              <button key={l.id} type="button" onClick={() => { setOpen(false); onOpen(l); }} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-slate-50 focus-visible:bg-slate-50">
                <ChannelIcon channel={l.channel} className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-slate-800">{customerDisplayName(l.patient)}</span><span className="block truncate text-xs text-slate-500">{[l.code, l.patient.phone, l.patient.country].filter(Boolean).join(" · ")}</span></span>
                <LeadStatusBadge status={l.status} />
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
