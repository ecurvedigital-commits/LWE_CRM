import { useState } from "react";
import { FlaskConical, Lock, Pencil, Plus, Trash2, X } from "lucide-react";
import { Badge, Button, Card, Checkbox, ConfirmDialog, EmptyState, ErrorState, Field, Input, Modal, Select, Skeleton, Textarea } from "../../components/ui";
import { useAuth } from "../../contexts/AuthContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { useLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";
import { CONDITION_LABELS, humanize, OPERATORS, PRIORITIES, TASK_CATEGORIES, triggerLabel } from "./labels";

const blankAction = (type) => ({
  SEND_TEMPLATE: { type, templateKey: "", delayMinutes: 0 },
  CREATE_TASK: { type, title: "", category: "OTHER", dueInHours: 24, priority: "MEDIUM", assignTo: "owner" },
  SET_PRIORITY: { type, priority: "HIGH" },
  NOTIFY_STAFF: { type, title: "", body: "", to: "owner" },
  ASSIGN_OWNER: { type, userId: "" },
}[type]);

/** Turns the text box value into what the API expects for the operator. */
function parseValue(op, raw) {
  if (op === "exists") return undefined;
  if (op === "in" || op === "nin") return String(raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (op === "gte" || op === "lte") return Number(raw);
  if (raw === "true") return true;
  if (raw === "false") return false;
  return raw;
}
const valueText = (v) => (Array.isArray(v) ? v.join(", ") : v === undefined || v === null ? "" : String(v));

function RuleEditor({ rule, meta, onClose, onSaved }) {
  const toast = useToast();
  const { users = [] } = useLookups("users");
  const system = rule?.isSystem;
  const [form, setForm] = useState(() => ({
    name: rule?.name ?? "", description: rule?.description ?? "", trigger: rule?.trigger ?? meta.customTriggers[0], isActive: rule?.isActive ?? true,
    priority: rule?.priority ?? 100, delayMinutes: rule?.delayMinutes ?? 0, requireApproval: rule?.requireApproval ?? false,
    match: rule?.conditions?.any?.length ? "any" : "all",
    conditions: (rule?.conditions?.any?.length ? rule.conditions.any : rule?.conditions?.all ?? []).map((c) => ({ ...c, raw: valueText(c.value) })),
    actions: rule?.actions?.length ? rule.actions : [blankAction("CREATE_TASK")],
  }));
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setCond = (i, patch) => set("conditions", form.conditions.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const setAction = (i, patch) => set("actions", form.actions.map((a, j) => (j === i ? { ...a, ...patch } : a)));

  const save = async () => {
    setSaving(true);
    const conditions = { [form.match]: form.conditions.map((c) => ({ field: c.field, op: c.op, ...(c.op === "exists" ? {} : { value: parseValue(c.op, c.raw) }) })) };
    const body = system
      ? { name: form.name, description: form.description || null, isActive: form.isActive, priority: Number(form.priority), conditions }
      : { name: form.name, description: form.description || null, trigger: form.trigger, isActive: form.isActive, priority: Number(form.priority), delayMinutes: Number(form.delayMinutes), requireApproval: form.requireApproval, conditions, actions: form.actions };
    try {
      if (rule) await api.patch(`/automations/rules/${rule.id}`, body);
      else await api.post("/automations/rules", body);
      toast.success(rule ? "Rule saved." : "Rule created.");
      onSaved();
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };

  return (
    <Modal open onClose={onClose} size="lg" title={rule ? `Edit rule: ${rule.name}` : "New custom rule"}
      subtitle={system ? "Built-in rule: you can switch it on or off and narrow when it runs. What it does is fixed." : "Runs safe actions when something happens to a lead. Consent, office hours and rate limits still apply."}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={saving} onClick={save} disabled={form.name.trim().length < 2}>Save</Button></>}>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" required><Input value={form.name} onChange={(e) => set("name", e.target.value)} /></Field>
          <Field label="When">
            <Select value={form.trigger} disabled={system || !!rule} onChange={(e) => set("trigger", e.target.value)}>
              {(system ? [rule.trigger] : meta.customTriggers).map((t) => <option key={t} value={t}>{triggerLabel(t)}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Description"><Textarea rows={2} value={form.description} onChange={(e) => set("description", e.target.value)} /></Field>

        <div>
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-700">
            Only if
            <Select className="h-8 w-auto text-xs" value={form.match} onChange={(e) => set("match", e.target.value)}><option value="all">all of these match</option><option value="any">any of these match</option></Select>
          </div>
          <div className="space-y-2">
            {form.conditions.map((c, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <Select className="h-9 w-48 text-sm" value={c.field} onChange={(e) => setCond(i, { field: e.target.value })}>{meta.conditionFields.map((f) => <option key={f} value={f}>{CONDITION_LABELS[f] ?? f}</option>)}</Select>
                <Select className="h-9 w-36 text-sm" value={c.op} onChange={(e) => setCond(i, { op: e.target.value })}>{OPERATORS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</Select>
                {c.op !== "exists" && <Input className="h-9 flex-1 text-sm" placeholder={c.op === "in" || c.op === "nin" ? "Comma separated, e.g. WHATSAPP, GMAIL" : "Value"} value={c.raw ?? ""} onChange={(e) => setCond(i, { raw: e.target.value })} />}
                <button type="button" aria-label="Remove condition" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-rose-600" onClick={() => set("conditions", form.conditions.filter((_, j) => j !== i))}><X className="h-4 w-4" /></button>
              </div>
            ))}
            <Button size="sm" icon={Plus} onClick={() => set("conditions", [...form.conditions, { field: meta.conditionFields[0], op: "eq", raw: "" }])}>Add condition</Button>
            {!form.conditions.length && <p className="text-xs text-slate-500">No conditions: the rule runs every time.</p>}
          </div>
        </div>

        {!system && (
          <div>
            <p className="mb-2 text-sm font-semibold text-slate-700">Then</p>
            <div className="space-y-2">
              {form.actions.map((a, i) => (
                <Card key={i} className="space-y-2 p-3">
                  <div className="flex items-center gap-2">
                    <Select className="h-9 w-56 text-sm" value={a.type} onChange={(e) => setAction(i, blankAction(e.target.value))}>
                      <option value="CREATE_TASK">Create a task</option><option value="SEND_TEMPLATE">Send a message</option><option value="SET_PRIORITY">Set priority</option><option value="NOTIFY_STAFF">Notify staff</option><option value="ASSIGN_OWNER">Assign an owner</option>
                    </Select>
                    {form.actions.length > 1 && <button type="button" aria-label="Remove action" className="ml-auto rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-rose-600" onClick={() => set("actions", form.actions.filter((_, j) => j !== i))}><X className="h-4 w-4" /></button>}
                  </div>
                  {a.type === "CREATE_TASK" && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Input placeholder="Task title" value={a.title} onChange={(e) => setAction(i, { title: e.target.value })} />
                      <Select value={a.category} onChange={(e) => setAction(i, { category: e.target.value })}>{TASK_CATEGORIES.map((c) => <option key={c} value={c}>{humanize(c)}</option>)}</Select>
                      <Field label="Due in (hours)"><Input type="number" min={0} value={a.dueInHours} onChange={(e) => setAction(i, { dueInHours: Number(e.target.value) })} /></Field>
                      <Field label="Priority"><Select value={a.priority} onChange={(e) => setAction(i, { priority: e.target.value })}>{PRIORITIES.map((p) => <option key={p} value={p}>{humanize(p)}</option>)}</Select></Field>
                      <Field label="Assign to"><Select value={a.assignTo} onChange={(e) => setAction(i, { assignTo: e.target.value })}><option value="owner">Lead owner</option><option value="coordinator">A patient coordinator</option></Select></Field>
                    </div>
                  )}
                  {a.type === "SEND_TEMPLATE" && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Select value={a.templateKey} onChange={(e) => setAction(i, { templateKey: e.target.value })}><option value="">Choose a message…</option>{meta.touchpoints.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</Select>
                      <Field label="Wait (minutes)"><Input type="number" min={0} value={a.delayMinutes} onChange={(e) => setAction(i, { delayMinutes: Number(e.target.value) })} /></Field>
                    </div>
                  )}
                  {a.type === "SET_PRIORITY" && <Select value={a.priority} onChange={(e) => setAction(i, { priority: e.target.value })}>{PRIORITIES.map((p) => <option key={p} value={p}>{humanize(p)}</option>)}</Select>}
                  {a.type === "NOTIFY_STAFF" && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Input placeholder="Title" value={a.title} onChange={(e) => setAction(i, { title: e.target.value })} />
                      <Select value={a.to} onChange={(e) => setAction(i, { to: e.target.value })}><option value="owner">Lead owner</option><option value="managers">Sales managers</option><option value="coordinator">Patient coordinators</option></Select>
                      <Input className="sm:col-span-2" placeholder="Message" value={a.body} onChange={(e) => setAction(i, { body: e.target.value })} />
                    </div>
                  )}
                  {a.type === "ASSIGN_OWNER" && <Select value={a.userId} onChange={(e) => setAction(i, { userId: e.target.value })}><option value="">Choose a team member…</option>{users.filter((u) => u.isActive !== false).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}
                </Card>
              ))}
              {form.actions.length < 10 && <Button size="sm" icon={Plus} onClick={() => set("actions", [...form.actions, blankAction("CREATE_TASK")])}>Add action</Button>}
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="Wait before running (minutes)"><Input type="number" min={0} value={form.delayMinutes} onChange={(e) => set("delayMinutes", e.target.value)} /></Field>
              <Field label="Order (lower runs first)"><Input type="number" min={0} value={form.priority} onChange={(e) => set("priority", e.target.value)} /></Field>
            </div>
            <Checkbox className="mt-2" label="A manager must approve each run before it happens" checked={form.requireApproval} onChange={(e) => set("requireApproval", e.target.checked)} />
          </div>
        )}
        <Checkbox label="Rule is on" checked={form.isActive} onChange={(e) => set("isActive", e.target.checked)} />
      </div>
    </Modal>
  );
}

function TestRule({ rule, onClose }) {
  const toast = useToast();
  const [code, setCode] = useState("");
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const leads = await api.get("/leads", { search: code.trim(), pageSize: 1 });
      const lead = (leads.data ?? leads)[0];
      if (!lead) { toast.error("No lead found for that code or name."); return; }
      setResult({ lead, ...(await api.post(`/automations/rules/${rule.id}/test`, { leadId: lead.id })) });
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Test: ${rule.name}`} subtitle="Checks whether the rule would run for a lead. Nothing is sent or changed." footer={<Button onClick={onClose}>Close</Button>}>
      <div className="flex gap-2"><Input placeholder="Lead code (LD-…) or patient name" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === "Enter" && run()} /><Button variant="primary" loading={busy} onClick={run} disabled={!code.trim()}>Test</Button></div>
      {result && (
        <div className="mt-4 space-y-2 text-sm">
          <p><b>{result.lead.patient?.fullName}</b> ({result.lead.code}): {result.matches ? <Badge tone="emerald">Would run</Badge> : <Badge tone="slate">Would not run</Badge>}{!result.isActive && <span className="ml-2 text-xs text-slate-500">(the rule is off)</span>}</p>
          {result.trace.map((t, i) => (
            <p key={i} className="flex items-center gap-2 text-xs"><Badge tone={t.passed ? "emerald" : "rose"}>{t.passed ? "yes" : "no"}</Badge>{CONDITION_LABELS[t.field] ?? t.field} {OPERATORS.find((o) => o.key === t.op)?.label} {valueText(t.value)} <span className="text-slate-500">(actual: {valueText(t.actual) || "empty"})</span></p>
          ))}
          {result.actions && <p className="text-xs text-slate-600">Does: {result.actions}</p>}
        </div>
      )}
    </Modal>
  );
}

export default function RulesTab() {
  const { can } = useAuth();
  const toast = useToast();
  const rules = useApi("/automations/rules");
  const meta = useApi("/automations/meta");
  const [editing, setEditing] = useState(null);
  const [testing, setTesting] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const manage = can("automation.manage");

  const toggle = async (r) => {
    rules.setData((rows) => rows.map((x) => (x.id === r.id ? { ...x, isActive: !r.isActive } : x)));
    try { await api.patch(`/automations/rules/${r.id}`, { isActive: !r.isActive }); toast.success(`${r.name} turned ${r.isActive ? "off" : "on"}.`); } catch (e) { toast.error(e); rules.reload(); }
  };
  const remove = async () => {
    try { await api.del(`/automations/rules/${deleting.id}`); toast.success("Rule deleted. Its queued actions were cancelled."); setDeleting(null); rules.reload(); } catch (e) { toast.error(e); }
  };

  if ((rules.loading && !rules.data) || (meta.loading && !meta.data)) return <Skeleton className="h-96" />;
  if (rules.error || meta.error) return <Card><ErrorState error={rules.error || meta.error} onRetry={() => { rules.reload(); meta.reload(); }} /></Card>;
  const system = rules.data.filter((r) => r.isSystem);
  const custom = rules.data.filter((r) => !r.isSystem);

  const Row = ({ r }) => {
    const week = r.last7Days ?? {};
    const done = (week.SUCCESS ?? 0) + (week.DRY_RUN ?? 0);
    return (
      <div className="flex flex-wrap items-start gap-3 border-b border-slate-100 px-5 py-3 last:border-0">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-800">{r.isSystem && <Lock className="h-3.5 w-3.5 text-slate-400" />}{r.name}<Badge tone="slate">{triggerLabel(r.trigger)}</Badge>{r.requireApproval && <Badge tone="violet">Approval</Badge>}</p>
          <p className="mt-0.5 text-xs text-slate-500">{r.actionsText}</p>
          {r.conditionsText && <p className="mt-0.5 text-xs text-indigo-700">Only if {r.conditionsText}</p>}
          <p className="mt-1 text-[11px] text-slate-400">Last 7 days: {done} done · {week.SKIPPED ?? 0} skipped · {week.FAILED ?? 0} failed</p>
        </div>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" icon={FlaskConical} onClick={() => setTesting(r)}>Test</Button>
          {manage && <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEditing(r)}>Edit</Button>}
          {manage && !r.isSystem && <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setDeleting(r)} aria-label="Delete rule" />}
          {manage ? (
            <button type="button" role="switch" aria-checked={r.isActive} aria-label={`${r.name} on/off`} onClick={() => toggle(r)} className={`relative h-6 w-11 rounded-full transition ${r.isActive ? "bg-emerald-500" : "bg-slate-300"}`}>
              <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition ${r.isActive ? "left-[22px]" : "left-0.5"}`} />
            </button>
          ) : <Badge tone={r.isActive ? "emerald" : "slate"}>{r.isActive ? "On" : "Off"}</Badge>}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex items-center justify-between px-5 pt-4"><p className="text-sm font-bold text-slate-800">Custom rules</p>{manage && <Button size="sm" variant="primary" icon={Plus} onClick={() => setEditing("new")}>New rule</Button>}</div>
        {custom.length ? <div className="mt-2">{custom.map((r) => <Row key={r.id} r={r} />)}</div> : <EmptyState title="No custom rules yet" message="Example: when a new lead's estimated value is at least ₹5,00,000, create an urgent call task for the owner." />}
      </Card>
      <Card>
        <p className="px-5 pt-4 text-sm font-bold text-slate-800">Built-in automations</p>
        <div className="mt-2">{system.map((r) => <Row key={r.id} r={r} />)}</div>
      </Card>
      {editing && <RuleEditor rule={editing === "new" ? null : editing} meta={meta.data} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); rules.reload(); }} />}
      {testing && <TestRule rule={testing} onClose={() => setTesting(null)} />}
      <ConfirmDialog open={!!deleting} onClose={() => setDeleting(null)} onConfirm={remove} danger title="Delete this rule?" message={`"${deleting?.name}" will stop running and its queued actions will be cancelled. The activity log is kept.`} confirmLabel="Delete" />
    </div>
  );
}
