import { useMemo, useState } from "react";
import { Eye, Save, Send } from "lucide-react";
import { Button, Card, CardHeader, Checkbox, ErrorState, Field, Input, Modal, Select, Skeleton, Textarea } from "../../components/ui";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WELCOME_CHANNELS = ["WHATSAPP", "INSTAGRAM", "FACEBOOK", "GMAIL", "WEBSITE"];

/**
 * Each section edits one top-level key of the automation settings. Field types:
 * toggle · number · text · time · select · days (weekdays) · numbers (comma list) · dates (comma list) · multi · users · json.
 */
const SECTIONS = [
  { key: "general", title: "General", subtitle: "Pause and dry run live in Settings › AI Assistant and stop all automated sending.", fields: [
    { path: "enabled", type: "toggle", label: "Automations are on" },
  ] },
  { key: "leadAlert", title: "Owner updates", subtitle: "The owner gets every new lead at once, and the daily report below, on these emails and WhatsApp numbers. Save before sending a test.", fields: [
    { path: "leadAlert.enabled", type: "toggle", label: "Send every new lead at once" },
    { path: "leadAlert.emails", type: "dates", label: "Owner email", hint: "Separate several with commas. Sent from your connected Gmail." },
    { path: "leadAlert.whatsappNumbers", type: "dates", label: "Owner WhatsApp number", hint: "Separate several with commas. Sent from your connected business number, so it must be a different number." },
    { path: "leadAlert.whatsappTemplate", type: "text", label: "Approved template for new leads", hint: "Five values: name, phone, source, message, lead number. Without it, WhatsApp only delivers within 24 hours of the owner's last message to the business number." },
    { path: "leadAlert.whatsappTemplateLanguage", type: "text", label: "Template language code", hint: "As shown in Meta, for example en or en_US" },
  ] },
  { key: "officeHours", title: "Office hours", subtitle: "Used for off-hours tasks, escalation timing and when tasks are due.", fields: [
    { path: "officeHours.timezone", type: "text", label: "Time zone", hint: "For example Asia/Kolkata" },
    { path: "officeHours.days", type: "days", label: "Working days" },
    { path: "officeHours.start", type: "time", label: "Opens" },
    { path: "officeHours.end", type: "time", label: "Closes" },
    { path: "officeHours.holidays", type: "dates", label: "Holidays", hint: "Comma separated, YYYY-MM-DD" },
  ] },
  { key: "rateLimits", title: "Sending limits", subtitle: "Urgent messages (welcome, receipts, visit-day reminders) are not limited.", fields: [
    { path: "rateLimits.maxAutomatedPerPatientPer24h", type: "number", label: "Automated messages per patient per 24 hours", min: 1, max: 20 },
    { path: "rateLimits.maxGlobalWhatsAppPerHour", type: "number", label: "Automated WhatsApp messages per hour (all patients)", min: 1, max: 5000 },
  ] },
  { key: "welcome", title: "New enquiries", fields: [
    { path: "welcome.enabled", type: "toggle", label: "Send a welcome message to new enquiries" },
    { path: "welcome.channels", type: "multi", label: "Channels", options: WELCOME_CHANNELS },
    { path: "welcome.delaySeconds", type: "number", label: "Wait before sending (seconds)", min: 0, max: 3600, hint: "Skipped when a team member replies first" },
    { path: "offHours.createMorningTask", type: "toggle", label: "Create a task for the next office morning when a message arrives outside office hours" },
    { path: "escalation.enabled", type: "toggle", label: "Escalate new leads nobody answered" },
    { path: "escalation.untouchedOfficeHours", type: "number", label: "Escalate after (office hours)", min: 0.5, max: 72, step: 0.5 },
    { path: "escalation.autoReassign", type: "toggle", label: "Reassign to another executive after twice that time" },
    { path: "statusTasks.enabled", type: "toggle", label: "Create the next task when a lead's status changes" },
    { path: "statusTasks.map", type: "json", label: "Tasks per status (advanced)", hint: "Status → task categories" },
  ] },
  { key: "planFollowUp", title: "Treatment plans", fields: [
    { path: "planFollowUp.enabled", type: "toggle", label: "Follow up after a plan is shared" },
    { path: "planFollowUp.days", type: "numbers", label: "Follow-up days after sharing", hint: "Comma separated, e.g. 1, 3, 7" },
    { path: "planFollowUp.defaultValidityDays", type: "number", label: "Plan valid for (days) when no date is set", min: 1, max: 365 },
    { path: "planFollowUp.expiryReminderHours", type: "number", label: "Expiry reminder (hours before)", min: 1, max: 240 },
    { path: "planFollowUp.publicLinkEnabled", type: "toggle", label: "Allow a read-only patient link to the plan" },
    { path: "planFollowUp.viewedPromptEnabled", type: "toggle", label: "Message the patient 2 hours after they open the plan" },
  ] },
  { key: "ai", title: "AI", subtitle: "Claude reads messages to fill lead details, score leads and suggest replies. Staff review everything it changes.", fields: [
    { path: "ai.autoExtract", type: "toggle", label: "Fill lead details from patient messages" },
    { path: "ai.autoScore", type: "toggle", label: "Score leads Hot / Warm / Cold" },
    { path: "ai.suggestionsEnabled", type: "toggle", label: "Suggest replies in the inbox" },
    { path: "ai.contactAskEnabled", type: "toggle", label: "Ask Instagram, Facebook, email and website leads for a WhatsApp number" },
    { path: "ai.planDraftEnabled", type: "toggle", label: "Draft treatment plans with AI" },
    { path: "ai.documentParsing", type: "toggle", label: "Read uploaded documents with AI", hint: "Sends the file, which may contain health data, to Claude when staff click Read with AI" },
    { path: "pricing.tierMultipliers.STANDARD", type: "number", label: "Price multiplier: standard hospitals", min: 0.1, max: 10, step: 0.05 },
    { path: "pricing.tierMultipliers.PREMIUM", type: "number", label: "Price multiplier: premium hospitals", min: 0.1, max: 10, step: 0.05 },
    { path: "pricing.tierMultipliers.SUPER_SPECIALTY", type: "number", label: "Price multiplier: super-specialty hospitals", min: 0.1, max: 10, step: 0.05 },
  ] },
  { key: "arrivals", title: "Visits and care", fields: [
    { path: "arrivals.checklistEnabled", type: "toggle", label: "Create the visit checklist when a visit is confirmed" },
    { path: "arrivals.checklistByCategory", type: "json", label: "Extra checklist items by treatment category (advanced)" },
    { path: "arrivals.t7", type: "toggle", label: "Reminder 7 days before the visit" },
    { path: "arrivals.t3", type: "toggle", label: "Reminder 3 days before" },
    { path: "arrivals.t1", type: "toggle", label: "Reminder the day before (with pickup details)" },
    { path: "arrivals.inTreatmentCheckinDay", type: "number", label: "Care check-in on hospital day (0 = off)", min: 0, max: 30 },
    { path: "arrivals.postDischargeDays", type: "numbers", label: "Check-ins after discharge (days)" },
    { path: "hospitalRequests.enabled", type: "toggle", label: "Prepare requests to hospitals" },
    { path: "hospitalRequests.requireApproval", type: "toggle", label: "A person approves each hospital request before it is sent" },
  ] },
  { key: "brand", title: "Email design", subtitle: "Shown with the logo in every email to patients and hospitals. Empty lines are left out.", fields: [
    { path: "brand.name", type: "text", label: "Company name in emails", hint: "Empty: the company legal name under Payments" },
    { path: "brand.phone", type: "text", label: "Phone" },
    { path: "brand.whatsapp", type: "text", label: "WhatsApp number", hint: "With country code, for example +91 98765 43210" },
    { path: "brand.email", type: "text", label: "Support email", hint: "Empty: the connected Gmail address" },
    { path: "brand.website", type: "text", label: "Website" },
    { path: "brand.supportHours", type: "text", label: "Support hours", hint: "For example Mon–Sat, 9:30 am – 7 pm (IST)" },
    { path: "brand.address", type: "textarea", label: "Address", hint: "Empty: the company address under Payments" },
  ] },
  { key: "accounts", title: "Payments", subtitle: "Tax details come from your accounts team. Nothing is assumed.", fields: [
    { path: "accounts.reminderDaysBefore", type: "numbers", label: "Payment reminders (days before due)" },
    { path: "accounts.autoReceipt", type: "toggle", label: "Send a receipt when a payment is recorded" },
    { path: "accounts.invoiceMode", type: "select", label: "Invoices", options: [["OFF", "Off"], ["APPROVAL", "Prepare, a person approves"], ["AUTO", "Issue automatically"]] },
    { path: "accounts.companyLegalName", type: "text", label: "Company legal name" },
    { path: "accounts.companyAddress", type: "textarea", label: "Company address" },
    { path: "accounts.taxLabel", type: "text", label: "Tax label (e.g. GST)" },
    { path: "accounts.taxRatePercent", type: "number", label: "Tax rate %", min: 0, max: 50, step: 0.01 },
    { path: "accounts.taxRegistrationNo", type: "text", label: "Tax registration number" },
    { path: "accounts.partnerAlertDaysBefore", type: "number", label: "Alert before a partner payment is due (days)", min: 0, max: 60 },
    { path: "accounts.autoRefundNotification", type: "toggle", label: "Tell the patient when a refund is processed" },
  ] },
  { key: "feedback", title: "Feedback and referrals", fields: [
    { path: "feedback.enabled", type: "toggle", label: "Ask for feedback after discharge" },
    { path: "feedback.sendDaysAfterDischarge", type: "number", label: "Days after discharge", min: 0, max: 60 },
    { path: "feedback.googleReviewUrl", type: "text", label: "Google review link" },
    { path: "feedback.trustpilotUrl", type: "text", label: "Trustpilot link" },
    { path: "feedback.otherReviewUrl", type: "text", label: "Other review link" },
    { path: "feedback.lowRatingApology", type: "toggle", label: "Apologise and alert a manager on a low rating" },
    { path: "referral.enabled", type: "toggle", label: "Send a referral code to happy patients" },
    { path: "referral.delayDays", type: "number", label: "Days after positive feedback", min: 0, max: 120 },
    { path: "referral.codePrefix", type: "text", label: "Code prefix" },
    { path: "referral.offerText", type: "textarea", label: "Offer text", hint: "Only what your team has approved" },
  ] },
  { key: "wishes", title: "Greetings", subtitle: "Only sent to patients who opted in, and never to sensitive cases.", fields: [
    { path: "wishes.treatmentAnniversary", type: "toggle", label: "Treatment anniversary check-in" },
    { path: "wishes.festivals", type: "toggle", label: "Festival greetings" },
    { path: "wishes.festivalCalendar", type: "json", label: "Festival calendar (advanced)", hint: '[{"date":"2027-01-14","name":"Makar Sankranti","countries":["India"]}]' },
  ] },
  { key: "digest", title: "Daily report", subtitle: "New leads, messages, deals and follow-ups. The morning report covers yesterday, the evening one today. Goes to the owner email and WhatsApp number in Owner updates.", fields: [
    { path: "digest.morningEnabled", type: "toggle", label: "Morning report" },
    { path: "digest.morningTime", type: "time", label: "Morning time" },
    { path: "digest.eveningEnabled", type: "toggle", label: "Evening report" },
    { path: "digest.eveningTime", type: "time", label: "Evening time" },
    { path: "digest.channels", type: "multi", label: "Send by", options: ["EMAIL", "IN_APP"] },
    { path: "digest.recipientUserIds", type: "users", label: "Staff who receive it", hint: "Leave empty for all managers. Logins that are not real mailboxes only see it in the CRM." },
    { path: "digest.extraEmails", type: "dates", label: "Also email the report to", hint: "Other addresses, separated by commas. No CRM login needed." },
    { path: "digest.ownerWhatsapp", type: "toggle", label: "Send the report to the owner's WhatsApp too" },
    { path: "digest.whatsappTemplate", type: "text", label: "Approved template for the report", hint: "Five values: day, new leads, messages, deals, follow-ups. Without it, WhatsApp only delivers within 24 hours of the owner's last message to the business number." },
    { path: "digest.whatsappTemplateLanguage", type: "text", label: "Report template language code", hint: "As shown in Meta, for example en or en_US" },
  ] },
  { key: "monthlyReport", title: "Monthly full CRM report (email)", subtitle: "Emailed on the 1st of every month for the whole month before: enquiries, bookings, money, team, sources and destinations. Sent even while automations are paused or in dry run.", fields: [
    { path: "monthlyReport.enabled", type: "toggle", label: "Send the report on the 1st of every month" },
    { path: "monthlyReport.time", type: "time", label: "Send time", hint: "In the time zone under Office hours" },
    { path: "monthlyReport.emails", type: "dates", label: "Send to", hint: "Up to 10 addresses, separated by commas. Empty: the owner email and the daily report's other addresses." },
  ] },
];

const get = (obj, path) => path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
function set(obj, path, value) {
  const keys = path.split(".");
  const copy = structuredClone(obj);
  let o = copy;
  keys.slice(0, -1).forEach((k) => { o[k] = o[k] ?? {}; o = o[k]; });
  o[keys[keys.length - 1]] = value;
  return copy;
}
const label = (s) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ");

/** Comma-separated values. Keeps what is typed, so a comma can be entered before the next value. */
function ListInput({ value, onChange, disabled }) {
  const [text, setText] = useState((value ?? []).join(", "));
  return <Input value={text} disabled={disabled} onChange={(e) => { setText(e.target.value); onChange(e.target.value.split(",").map((s) => s.trim()).filter(Boolean)); }} />;
}

function FieldInput({ field, value, onChange, disabled, users, jsonDraft, setJsonDraft }) {
  const common = { disabled };
  switch (field.type) {
    case "toggle":
      return <Checkbox label={field.label} checked={!!value} onChange={(e) => onChange(e.target.checked)} {...common} />;
    case "number":
      return <Input type="number" min={field.min} max={field.max} step={field.step ?? 1} value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))} {...common} />;
    case "time":
      return <Input type="time" value={value ?? ""} onChange={(e) => onChange(e.target.value)} {...common} />;
    case "select":
      return <Select value={value} onChange={(e) => onChange(e.target.value)} {...common}>{field.options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>;
    case "textarea":
      return <Textarea rows={2} value={value ?? ""} onChange={(e) => onChange(e.target.value)} {...common} />;
    case "days":
      return (
        <div className="flex flex-wrap gap-1">
          {DAYS.map((d, i) => {
            const on = (value ?? []).includes(i);
            return <button key={d} type="button" disabled={disabled} aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== i) : [...(value ?? []), i].sort())} className={`rounded-lg border px-2.5 py-1 text-xs font-semibold ${on ? "border-indigo-300 bg-indigo-50 text-indigo-700" : "border-slate-200 text-slate-500"}`}>{d}</button>;
          })}
        </div>
      );
    case "numbers":
      return <Input value={(value ?? []).join(", ")} onChange={(e) => onChange(e.target.value.split(",").map((s) => s.trim()).filter(Boolean).map(Number).filter((n) => Number.isFinite(n)))} {...common} />;
    case "dates":
      return <ListInput value={value} onChange={onChange} {...common} />;
    case "multi":
      return <div className="flex flex-wrap gap-3">{field.options.map((o) => <Checkbox key={o} label={o === "IN_APP" ? "In the CRM" : label(o)} checked={(value ?? []).includes(o)} onChange={(e) => onChange(e.target.checked ? [...(value ?? []), o] : (value ?? []).filter((x) => x !== o))} {...common} />)}</div>;
    case "users":
      return <div className="flex max-h-40 flex-wrap gap-3 overflow-auto">{users.map((u) => <Checkbox key={u.id} label={u.name} checked={(value ?? []).includes(u.id)} onChange={(e) => onChange(e.target.checked ? [...(value ?? []), u.id] : (value ?? []).filter((x) => x !== u.id))} {...common} />)}</div>;
    case "json":
      return <Textarea rows={4} className="font-mono text-xs" value={jsonDraft[field.path] ?? JSON.stringify(value ?? {}, null, 2)} onChange={(e) => setJsonDraft((d) => ({ ...d, [field.path]: e.target.value }))} {...common} />;
    default:
      return <Input value={value ?? ""} onChange={(e) => onChange(e.target.value)} {...common} />;
  }
}

/** Preview and "Send now" of last month's report. Both use the saved settings, so they wait until changes are saved. */
function MonthlyReportActions({ disabled }) {
  const toast = useToast();
  const [busy, setBusy] = useState(null); // "preview" | "send"
  const [shown, setShown] = useState(null);
  const run = async (kind) => {
    setBusy(kind);
    try { setShown(await api.post("/automations/monthly-report/send-now", { preview: kind === "preview" })); }
    catch (e) { toast.error(e); } finally { setBusy(null); }
  };
  const failed = shown?.results?.filter((r) => !r.ok).length ?? 0;
  return (
    <>
      <Button size="sm" icon={Eye} loading={busy === "preview"} disabled={disabled || !!busy} onClick={() => run("preview")}>Preview last month's report</Button>
      <Button size="sm" icon={Send} loading={busy === "send"} disabled={disabled || !!busy} onClick={() => run("send")}>Send now</Button>
      <Modal open={!!shown} onClose={() => setShown(null)} size={shown?.preview ? "lg" : "sm"} title={shown?.preview ? shown.subject : failed ? `${failed} of ${shown.results.length} emails not sent` : "Report sent"} subtitle={shown?.label} footer={<Button onClick={() => setShown(null)}>Close</Button>}>
        {shown?.preview ? (
          <div className="space-y-3 text-sm">
            <p className="text-slate-700"><b>Goes to:</b> {shown.recipients.join(", ") || "nobody yet. Add an email address and save."}</p>
            <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-slate-200 bg-slate-50 p-3 font-sans text-xs text-slate-700">{shown.text}</pre>
          </div>
        ) : (
          <ul className="space-y-2 text-sm">{shown?.results?.map((r) => <li key={r.to} className={r.ok ? "text-emerald-700" : "text-rose-700"}><b>{r.to}</b>: {r.ok ? "sent" : r.error}</li>)}</ul>
        )}
      </Modal>
    </>
  );
}

function Section({ section, config, onSaved, canEdit, users }) {
  const toast = useToast();
  const [draft, setDraft] = useState(config);
  const [jsonDraft, setJsonDraft] = useState({});
  const [saving, setSaving] = useState(false);
  const roots = useMemo(() => [...new Set(section.fields.map((f) => f.path.split(".")[0]))], [section]);
  const dirty = roots.some((r) => JSON.stringify(draft[r]) !== JSON.stringify(config[r])) || Object.keys(jsonDraft).length > 0;

  const save = async () => {
    let next = draft;
    for (const [path, text] of Object.entries(jsonDraft)) {
      try { next = set(next, path, JSON.parse(text)); } catch { toast.error(`"${section.fields.find((f) => f.path === path)?.label}" is not valid JSON.`); return; }
    }
    setSaving(true);
    try {
      const saved = await api.patch("/automations/settings", Object.fromEntries(roots.map((r) => [r, next[r]])));
      toast.success(`${section.title} saved.`);
      onSaved(saved);
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };

  const [sendingDigest, setSendingDigest] = useState(false);
  const digestNow = async () => {
    setSendingDigest(true);
    try {
      const r = await api.post("/automations/digest/send-now", { kind: "evening" });
      toast.success(`Report sent: ${r.emails} by email, ${r.whatsapp} on WhatsApp, ${r.inApp} in the CRM.${r.notes?.length ? ` ${r.notes.join("; ")}.` : ""}`);
    } catch (e) { toast.error(e); } finally { setSendingDigest(false); }
  };

  const [testing, setTesting] = useState(false);
  const testAlert = async () => {
    setTesting(true);
    try {
      const results = await api.post("/automations/lead-alert/test");
      if (!results.length) toast.error("Add an email address or WhatsApp number and save first.");
      for (const r of results) r.ok ? toast.success(`Test sent to ${r.to}.`) : toast.error(`${r.to}: ${r.error}`);
    } catch (e) { toast.error(e); } finally { setTesting(false); }
  };

  return (
    <Card>
      <CardHeader title={section.title} subtitle={section.subtitle} actions={canEdit && <div className="flex flex-wrap justify-end gap-2">
        {section.key === "monthlyReport" && <MonthlyReportActions disabled={dirty} />}
        {section.key === "leadAlert" && <Button size="sm" icon={Send} loading={testing} disabled={dirty} onClick={testAlert}>Send test</Button>}
        {section.key === "digest" && <Button size="sm" icon={Send} loading={sendingDigest} disabled={dirty} onClick={digestNow}>Send today's report</Button>}
        <Button size="sm" variant="primary" icon={Save} loading={saving} disabled={!dirty} onClick={save}>Save</Button>
      </div>} />
      <div className="grid gap-4 px-5 pb-5 sm:grid-cols-2">
        {section.fields.map((f) => (
          f.type === "toggle"
            ? <div key={f.path} className="sm:col-span-2"><FieldInput field={f} value={get(draft, f.path)} onChange={(v) => setDraft((d) => set(d, f.path, v))} disabled={!canEdit} />{f.hint && <p className="ml-6 text-xs text-slate-500">{f.hint}</p>}</div>
            : <Field key={f.path} label={f.label} hint={f.hint} className={["json", "users", "textarea", "multi"].includes(f.type) ? "sm:col-span-2" : ""}>
                <FieldInput field={f} value={get(draft, f.path)} onChange={(v) => setDraft((d) => set(d, f.path, v))} disabled={!canEdit} users={users} jsonDraft={jsonDraft} setJsonDraft={setJsonDraft} />
              </Field>
        ))}
      </div>
    </Card>
  );
}

export default function SettingsTab() {
  const { can } = useAuth();
  const { data, loading, error, reload, setData } = useApi("/automations/settings");
  const { users = [] } = useLookups("users");
  const [version, setVersion] = useState(0);
  const saved = (cfg) => { setData(cfg); setVersion((v) => v + 1); };
  if (loading && !data) return <Skeleton className="h-96" />;
  if (error) return <Card><ErrorState error={error} onRetry={reload} /></Card>;
  return (
    <div className="space-y-4">
      {SECTIONS.map((s) => <Section key={`${s.key}:${version}`} section={s} config={data} onSaved={saved} canEdit={can("automation.manage")} users={users.filter((u) => u.isActive !== false)} />)}
    </div>
  );
}
