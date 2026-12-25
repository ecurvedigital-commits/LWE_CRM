import { handoffText } from "./handoff";
import { useState } from "react";
import { Bot, PauseCircle, PlayCircle, ShieldAlert, Sparkles } from "lucide-react";
import { Badge, Button, Card, CardHeader, Field, Input, Modal, Select, Skeleton, Textarea } from "../../components/ui";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { api } from "../../services/api";
import { timeAgo } from "../../utils/format";

const MODES = { AUTO: "Auto – the AI answers every message itself", OFF: "Off – the AI ignores this lead" };
const CONSENT = { UNKNOWN: ["slate", "No recorded opt-in (replies only)"], OPTED_IN: ["emerald", "Opted in"], OPTED_OUT: ["rose", "Opted out – nothing automated is sent"] };

/** AI controls and the AI timeline for one lead (lead detail page). */
export default function LeadAiPanel({ leadId, patientId }) {
  const { can } = useAuth();
  const toast = useToast();
  const [tick, setTick] = useState(0);
  const { data, loading } = useApi(`/ai/leads/${leadId}`, { _r: tick });
  const [consentOpen, setConsentOpen] = useState(false);
  const [consent, setConsent] = useState({ consent: "OPTED_IN", source: "" });
  const [asking, setAsking] = useState(false);
  const [instruction, setInstruction] = useState("");
  if (loading && !data) return <Card><Skeleton className="m-5 h-24" /></Card>;
  if (!data) return null;
  const patch = async (body, msg) => { try { await api.patch(`/ai/leads/${leadId}`, body); toast.success(msg); setTick((t) => t + 1); } catch (e) { toast.error(e); } };
  const saveConsent = async () => { try { await api.patch(`/patients/${patientId}/consent`, consent); toast.success("Consent recorded."); setConsentOpen(false); setTick((t) => t + 1); } catch (e) { toast.error(e); } };
  const askDraft = async () => { try { await api.post(`/ai/leads/${leadId}/draft`, instruction.trim() ? { instruction: instruction.trim() } : {}); toast.success("The AI is writing the message and will send it now."); setAsking(false); setInstruction(""); } catch (e) { toast.error(e); } };
  const [tone, consentLabel] = CONSENT[data.patient.messagingConsent];

  return (
    <Card>
      <CardHeader title="AI assistant" subtitle={`Stage: ${data.stage.label}`} actions={can("ai.review") && <Button size="sm" icon={Sparkles} onClick={() => setAsking(true)}>Write with AI</Button>} />
      <div className="space-y-3 p-5">
        {data.handoffReason && (
          <div className="flex items-start gap-2 rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" /><span className="flex-1"><b>Needs a person:</b> {handoffText(data.handoffReason)}</span>
            {can("ai.review") && <Button size="sm" variant="ghost" onClick={() => patch({ clearHandoff: true }, "Handoff cleared.")}>Clear</Button>}
          </div>
        )}
        <Field label="Reply mode">
          <Select value={data.aiMode} disabled={!can("ai.review")} onChange={(e) => patch({ aiMode: e.target.value }, "Reply mode changed.")}>{Object.entries(MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          {data.aiPausedAt ? <Badge tone="rose">Paused {timeAgo(data.aiPausedAt)}</Badge> : <Badge tone="emerald">Active</Badge>}
          {can("ai.review") && (data.aiPausedAt
            ? <Button size="sm" icon={PlayCircle} onClick={() => patch({ paused: false }, "AI resumed for this lead.")}>Resume</Button>
            : <Button size="sm" icon={PauseCircle} onClick={() => patch({ paused: true }, "AI paused for this lead.")}>Pause for this lead</Button>)}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={tone}>{consentLabel}</Badge>
          {data.patient.consentSource && <span className="text-xs text-slate-500">{data.patient.consentSource}</span>}
          {can("patients.write") && <Button size="sm" variant="ghost" onClick={() => setConsentOpen(true)}>Record consent</Button>}
        </div>
        <div className="max-h-80 space-y-2 overflow-y-auto border-t border-slate-100 pt-3">
          {!data.timeline.length && <p className="text-sm text-slate-500">The AI has not worked on this lead yet.</p>}
          {data.timeline.map((e) => (
            <div key={`${e.kind}-${e.id}`} className="rounded-lg border border-slate-100 p-2 text-xs">
              <p className="flex items-center gap-1 font-semibold text-slate-600"><Bot className="h-3.5 w-3.5 text-violet-500" />
                {e.kind === "analysis" ? `Read: ${e.intent.toLowerCase().replace(/_/g, " ")} · ${e.language} · urgency ${e.urgency.toLowerCase()}${e.interested ? " · interested" : ""}` : e.kind === "draft" ? `Reply (${e.draftKind}) – ${e.status.toLowerCase()}${e.dryRun ? " (dry-run)" : ""}${e.autoSent ? " · auto" : ""}` : e.description}
                <span className="ml-auto font-normal text-slate-400">{timeAgo(e.at)}</span>
              </p>
              {e.kind === "analysis" && <p className="mt-0.5 text-slate-500">{e.summary}</p>}
              {e.kind === "draft" && <p className="mt-0.5 whitespace-pre-wrap text-slate-600">{e.body}</p>}
            </div>
          ))}
        </div>
      </div>
      <Modal open={consentOpen} onClose={() => setConsentOpen(false)} title="Record messaging consent" footer={<><Button onClick={() => setConsentOpen(false)}>Cancel</Button><Button variant="solid" onClick={saveConsent}>Save</Button></>}>
        <div className="space-y-3">
          <Field label="Consent"><Select value={consent.consent} onChange={(e) => setConsent((s) => ({ ...s, consent: e.target.value }))}><option value="OPTED_IN">Opted in to follow-up messages</option><option value="OPTED_OUT">Opted out</option><option value="UNKNOWN">Unknown</option></Select></Field>
          <Field label="How was it given?" hint="Recorded in the audit log."><Input value={consent.source} onChange={(e) => setConsent((s) => ({ ...s, source: e.target.value }))} placeholder="e.g. Asked on WhatsApp on 22 Dec, patient said yes" /></Field>
          <p className="text-xs text-slate-500">A patient who sent STOP can only be opted in again by an admin.</p>
        </div>
      </Modal>
      <Modal open={asking} onClose={() => setAsking(false)} title="Let the AI write to the patient" footer={<><Button onClick={() => setAsking(false)}>Cancel</Button><Button variant="solid" icon={Sparkles} onClick={askDraft}>Write and send</Button></>}>
        <Field label="Instruction (optional)"><Textarea rows={3} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="e.g. ask for the latest MRI report" /></Field>
        <p className="mt-2 text-xs text-slate-500">The AI writes the message and sends it to the patient straight away.</p>
      </Modal>
    </Card>
  );
}
