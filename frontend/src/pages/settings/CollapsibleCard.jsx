import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Card } from "../../components/ui";
import { ChannelIcon } from "../../components/ChannelIcon";
import { ConnectionBadge } from "../../components/StatusBadge";

/** A channel's settings: closed once the channel is connected, open while it still needs setup. Click the header to toggle. */
export function CollapsibleCard({ conn, title, subtitle, keepOpen = false, children }) {
  const [choice, setChoice] = useState(null); // null until the user opens or closes it
  const id = useId();
  const open = choice ?? (keepOpen || conn.status !== "CONNECTED");
  const warnings = conn.warnings?.length ?? 0;
  return (
    <Card>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setChoice(!open)} className="flex w-full items-center justify-between gap-3 rounded-2xl p-5 text-left hover:bg-slate-50">
        <span className="min-w-0">
          <span className="flex items-center gap-2 text-[15px] font-bold text-slate-900"><ChannelIcon channel={conn.channel} className="h-5 w-5" />{title}</span>
          {subtitle && <span className="mt-0.5 block text-xs text-slate-500">{subtitle}</span>}
          {!open && warnings > 0 && <span className="mt-1 block text-xs font-semibold text-amber-700">{warnings} setup {warnings === 1 ? "note" : "notes"} inside</span>}
        </span>
        <span className="flex shrink-0 items-center gap-2"><ConnectionBadge status={conn.status} /><ChevronDown className={`h-4 w-4 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} /></span>
      </button>
      <div id={id} hidden={!open} className="border-t border-slate-100">{children}</div>
    </Card>
  );
}
