import { useState } from "react";
import { Sparkles } from "lucide-react";
import { Badge, Button, Card, CardHeader } from "../../components/ui";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { api } from "../../services/api";
import { timeAgo } from "../../utils/format";
import { TIER_TONES } from "./labels";

const DETAIL_LABELS = {
  treatmentSought: "Asks about", patientAge: "Age", preferredDoctor: "Preferred doctor", preferredCity: "Preferred city", budget: "Budget",
  treatmentTiming: "When", attendants: "Attendants", reportsAvailable: "Reports available", needsInvitationLetter: "Needs invitation letter",
  hasPassport: "Has passport", urgency: "Urgency",
};
const FIELD_LABELS = { treatmentId: "Treatment", hospitalId: "Preferred hospital", country: "Country", city: "City", gender: "Gender", preferredLanguage: "Language", priority: "Priority" };

const show = (v) => (v === true ? "Yes" : v === false ? "No" : typeof v === "object" && v ? `${v.amount?.toLocaleString?.() ?? v.amount} ${v.currency ?? ""}`.trim() : String(v));

export function TierBadge({ tier, score }) {
  if (!tier) return null;
  return <Badge tone={TIER_TONES[tier]} dot>{tier.charAt(0) + tier.slice(1).toLowerCase()}{score != null ? ` · ${score}` : ""}</Badge>;
}

/** Lead page: AI score and the details Claude read from the conversation, with where each value came from. */
export default function LeadInsightCard({ lead, onChanged }) {
  const { can } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const extracted = lead.aiExtracted ?? {};
  const details = Object.entries(extracted.details ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== "");
  const fields = Object.entries(extracted.fields ?? {});

  const analyse = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/leads/${lead.id}/ai-analyze`);
      const filled = r.result?.filled ?? [];
      toast.success(r.result?.aiUsed === false ? "Scored with rules only: Claude is not connected." : filled.length ? `Filled: ${filled.join(", ")}.` : "Analysed. No new details found.");
      onChanged?.();
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };

  return (
    <Card>
      <CardHeader title="AI insight" actions={can("ai.review") && <Button size="sm" icon={Sparkles} loading={busy} onClick={analyse}>Analyse with AI</Button>} />
      <div className="space-y-3 px-5 pb-5 text-sm">
        {lead.leadTier ? (
          <div>
            <p className="flex items-center gap-2"><TierBadge tier={lead.leadTier} score={lead.leadScore} /><span className="text-xs text-slate-400">{lead.leadScoredAt ? timeAgo(lead.leadScoredAt) : ""}</span></p>
            {lead.leadScoreReason && <p className="mt-1 text-xs text-slate-600">{lead.leadScoreReason}</p>}
          </div>
        ) : <p className="text-xs text-slate-500">Not scored yet. Leads are scored automatically after the patient writes.</p>}
        {details.length > 0 && (
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
            {details.map(([k, v]) => <div key={k} className="contents"><dt className="text-slate-500">{DETAIL_LABELS[k] ?? k}</dt><dd className="text-slate-800">{show(v)}</dd></div>)}
          </dl>
        )}
        {fields.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {fields.map(([k, p]) => <Badge key={k} tone={p.source === "AI" ? "violet" : "slate"}>{FIELD_LABELS[k] ?? k}: {p.source === "AI" ? "filled by AI" : "set by staff"}</Badge>)}
          </div>
        )}
        <p className="text-[11px] text-slate-400">The AI fills only empty fields and never changes what the team entered. It does not read symptoms or reports.</p>
      </div>
    </Card>
  );
}
