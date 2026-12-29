import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Bot, Building2, Copy, Edit3, History, KeyRound, Link2, Plug, Plus, QrCode, RotateCw, ScrollText, Shield, Tags, Trash2, UserCog, Users } from "lucide-react";
import { Avatar, Badge, Button, Card, CardHeader, Checkbox, ConfirmDialog, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Pagination, Select, Skeleton, Tabs } from "../../components/ui";
import { ChannelIcon } from "../../components/ChannelIcon";
import { CHANNELS } from "../../constants/crm";
import { useAuth } from "../../contexts/AuthContext";
import { useRealtime } from "../../contexts/RealtimeContext";
import { useToast } from "../../contexts/ToastContext";
import { useApi } from "../../hooks/useApi";
import { invalidateLookups } from "../../hooks/useLookups";
import { api } from "../../services/api";
import { fmtDateTime, fmtInr, timeAgo } from "../../utils/format";
import { HospitalModal } from "../hospitals/HospitalModal";
import AiSettingsTab from "../ai/AiSettingsTab";
import { CollapsibleCard } from "./CollapsibleCard";
import { WebsiteLeadsCard } from "./WebsiteLeadsCard";
import { launchWhatsAppSignup, prepareWhatsAppSignup, SignupCancelled } from "../../utils/whatsappSignup";

function ProfileTab() {
  const { user } = useAuth();
  const toast = useToast();
  const [f, setF] = useState({ currentPassword: "", newPassword: "", confirm: "" });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setError("");
    if (f.newPassword.length < 8 || !/\d/.test(f.newPassword) || !/[A-Za-z]/.test(f.newPassword)) return setError("New password needs at least 8 characters, including a letter and a number.");
    if (f.newPassword !== f.confirm) return setError("Passwords do not match.");
    setSaving(true);
    try {
      await api.put("/auth/password", { currentPassword: f.currentPassword, newPassword: f.newPassword });
      toast.success("Password changed. Other sessions were signed out.");
      setF({ currentPassword: "", newPassword: "", confirm: "" });
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  };
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader title="Your profile" />
        <div className="flex items-center gap-4 p-5">
          <Avatar name={user?.name} className="h-16 w-16 text-lg" />
          <div><p className="text-lg font-bold text-slate-900">{user?.name}</p><p className="text-sm text-slate-500">{user?.email}</p><Badge tone="indigo" className="mt-1">{user?.role?.name}</Badge></div>
        </div>
        <div className="border-t border-slate-100 p-5">
          <p className="mb-2 text-xs font-bold uppercase text-slate-400">Your permissions</p>
          <div className="flex flex-wrap gap-1.5">{user?.permissions?.map((p) => <Badge key={p}>{p}</Badge>)}</div>
        </div>
      </Card>
      <Card>
        <CardHeader title="Change password" />
        <form onSubmit={save} className="space-y-3 p-5">
          <Field label="Current password"><Input type="password" autoComplete="current-password" value={f.currentPassword} onChange={(e) => setF((s) => ({ ...s, currentPassword: e.target.value }))} /></Field>
          <Field label="New password"><Input type="password" autoComplete="new-password" value={f.newPassword} onChange={(e) => setF((s) => ({ ...s, newPassword: e.target.value }))} /></Field>
          <Field label="Confirm new password"><Input type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF((s) => ({ ...s, confirm: e.target.value }))} /></Field>
          {error && <p className="text-sm text-rose-600">{error}</p>}
          <Button type="submit" variant="solid" loading={saving} icon={KeyRound}>Update password</Button>
        </form>
      </Card>
    </div>
  );
}

function UserModal({ open, onClose, user, roles, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open) setF({ name: user?.name ?? "", email: user?.email ?? "", phone: user?.phone ?? "", roleKey: user?.role?.key ?? "SALES_EXECUTIVE", password: "", isActive: user?.isActive ?? true }); }, [open, user]);
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const save = async () => {
    setSaving(true);
    try {
      if (user) await api.put(`/users/${user.id}`, { name: f.name, phone: f.phone || null, roleKey: f.roleKey, isActive: f.isActive, ...(f.password ? { password: f.password } : {}) });
      else await api.post("/users", { ...f, phone: f.phone || null });
      invalidateLookups("users");
      toast.success(user ? "User updated." : "User created.");
      onSaved();
    } catch (e) { toast.error(e); } finally { setSaving(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title={user ? `Edit ${user.name}` : "Add team member"} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="solid" loading={saving} onClick={save}>Save</Button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Full name" required><Input value={f.name ?? ""} onChange={set("name")} /></Field>
        <Field label="Email" required><Input type="email" value={f.email ?? ""} onChange={set("email")} disabled={!!user} /></Field>
        <Field label="Phone"><Input value={f.phone ?? ""} onChange={set("phone")} /></Field>
        <Field label="Role"><Select value={f.roleKey ?? ""} onChange={set("roleKey")}>{roles.map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}</Select></Field>
        <Field label={user ? "Reset password (optional)" : "Initial password"} required={!user} hint="Min 8 characters with a letter and a number"><Input type="password" autoComplete="new-password" value={f.password ?? ""} onChange={set("password")} /></Field>
        <div className="flex items-end pb-2"><Checkbox label="Active (can sign in)" checked={!!f.isActive} onChange={set("isActive")} /></div>
      </div>
    </Modal>
  );
}

function TeamTab() {
  const [refresh, setRefresh] = useState(0);
  const [modal, setModal] = useState(null);
  const { data: users, loading, error, reload } = useApi("/users", { all: 1, _r: refresh });
  const { data: roles } = useApi("/roles");
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title="Team members" subtitle="Who can sign in and what they can do" actions={<Button variant="primary" icon={Plus} onClick={() => setModal({})}>Add member</Button>} />
        <div className="overflow-x-auto p-2">
          {loading && !users ? <Skeleton className="m-3 h-40" /> : error ? <ErrorState error={error} onRetry={reload} /> : (
            <table className="w-full min-w-[640px] text-sm">
              <thead className="text-left text-xs text-slate-500"><tr>{["Name", "Role", "Status", "Last sign-in", ""].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">
                {(users ?? []).map((u) => (
                  <tr key={u.id}>
                    <td className="px-3 py-2.5"><span className="flex items-center gap-2.5"><Avatar name={u.name} className="h-8 w-8" /><span><b className="block text-slate-800">{u.name}</b><span className="text-xs text-slate-400">{u.email}</span></span></span></td>
                    <td className="px-3 py-2.5"><Badge tone="indigo">{u.role?.name ?? "—"}</Badge></td>
                    <td className="px-3 py-2.5"><Badge tone={u.isActive ? "emerald" : "gray"} dot>{u.isActive ? "Active" : "Disabled"}</Badge></td>
                    <td className="px-3 py-2.5 text-xs text-slate-500">{u.lastLoginAt ? timeAgo(u.lastLoginAt) : "Never"}</td>
                    <td className="px-3 py-2.5 text-right"><Button size="sm" variant="ghost" icon={Edit3} onClick={() => setModal({ user: u })}>Edit</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>
      <Card>
        <CardHeader title="Roles & permissions" subtitle="Enforced by the API on every request" />
        <div className="grid grid-cols-1 gap-3 p-5 md:grid-cols-2 xl:grid-cols-3">
          {(roles ?? []).map((r) => (
            <div key={r.id} className="rounded-xl border border-slate-200 p-4">
              <div className="flex items-center justify-between"><p className="flex items-center gap-2 font-bold text-slate-900"><Shield className="h-4 w-4 text-indigo-500" />{r.name}</p><span className="text-xs text-slate-400">{r._count?.users ?? 0} users</span></div>
              <p className="mt-1 text-xs text-slate-500">{r.description}</p>
              <p className="mt-2 text-xs text-slate-600">{(r.permissions ?? []).length} permissions: {(r.permissions ?? []).map((p) => p.permission?.key).filter(Boolean).slice(0, 6).join(", ")}{(r.permissions ?? []).length > 6 ? "…" : ""}</p>
            </div>
          ))}
        </div>
      </Card>
      <UserModal open={!!modal} user={modal?.user} roles={roles ?? []} onClose={() => setModal(null)} onSaved={() => { setModal(null); setRefresh((x) => x + 1); }} />
    </div>
  );
}

function CredentialInput({ conn, f, value, onChange, onRemove }) {
  const sharedFrom = f.source?.startsWith("shared:") ? ({ FACEBOOK: "Facebook", INSTAGRAM: "Instagram", WHATSAPP: "WhatsApp" })[f.source.slice(7)] ?? f.source.slice(7) : null;
  const saved = f.hasValue
    ? `Saved${f.secret && f.preview ? `: ${f.preview}` : ""}${f.source === "env" ? ` (from ${f.envVar} in .env)` : ""}${sharedFrom ? ` (same Meta app – using the value saved in ${sharedFrom})` : ""}${f.secret ? " – leave blank to keep it" : ""}`
    : `${f.optional ? "Optional. " : ""}Not set – enter it here, or set ${f.envVar} on the server`;
  return (
    <Field label={f.label} hint={
      <span className="flex flex-wrap items-center gap-x-2">
        <span className={f.hasValue ? "text-emerald-700" : ""}>{saved}</span>
        {f.help && <span>{f.help}</span>}
        {f.hasValue && f.source === "db" && <button type="button" className="font-semibold text-rose-600 hover:underline" onClick={onRemove}>Remove</button>}
      </span>
    }>
      {f.type === "boolean" ? (
        <Checkbox label={f.label} checked={(value ?? f.value ?? f.defaultValue) === "true"} onChange={(e) => onChange(e.target.checked ? "true" : "false")} />
      ) : <Input
        type={f.secret ? "password" : "text"}
        // Stop the browser from autofilling the CRM login email/password into provider credentials.
        name={`${conn.channel.toLowerCase()}-${f.key}`}
        autoComplete={f.secret ? "new-password" : "off"}
        data-lpignore="true"
        data-1p-ignore="true"
        spellCheck={false}
        placeholder={f.secret ? (f.hasValue ? "Enter a new value to replace the saved one" : "Paste the value") : ""}
        value={value ?? (f.secret ? "" : f.value ?? "")}
        onChange={(e) => onChange(e.target.value)}
      />}
    </Field>
  );
}

/** Connect with Meta (Embedded Signup, coexistence): keeps the WhatsApp Business app working on the phone. */
function WhatsAppConnectBox({ conn, onChanged }) {
  const toast = useToast();
  const ready = ["appId", "embeddedSignupConfigId", "appSecret"].every((key) => conn.fields?.find((f) => f.key === key)?.hasValue);
  const [config, setConfig] = useState(null);
  const [busy, setBusy] = useState("");
  const [link, setLink] = useState(null);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const connectedNumber = conn.fields?.find((f) => f.key === "phoneNumberId")?.hasValue ? conn.displayName || "the current WhatsApp number" : "";
  useEffect(() => {
    if (!ready) return undefined;
    let active = true;
    api.get("/channels/whatsapp/embedded-signup/config")
      .then((c) => { if (!active) return; setConfig(c); return prepareWhatsAppSignup(c); })
      .catch((e) => { if (active) toast.error(e); });
    return () => { active = false; };
  }, [ready, toast]);
  const connect = () => {
    setBusy("connect");
    launchWhatsAppSignup(config, "coexistence")
      .then((result) => api.post("/channels/whatsapp/embedded-signup/complete", { ...result, replaceExisting }))
      .then((r) => {
        toast.success(`Connected: ${r.displayName}${r.historySync === "requested" ? ". Old chats will appear over the next few minutes." : ""}`);
        (r.warnings ?? []).forEach((w) => toast.error(w, "Connected with a warning"));
        onChanged();
      })
      .catch((e) => { if (!(e instanceof SignupCancelled)) toast.error(e); })
      .finally(() => setBusy(""));
  };
  const createLink = async () => {
    setBusy("link");
    try {
      const r = await api.post("/channels/whatsapp/signup-links", { replaceExisting });
      setLink({ url: `${window.location.origin}/connect/whatsapp?token=${encodeURIComponent(r.token)}`, expiresAt: r.expiresAt });
    } catch (e) { toast.error(e); } finally { setBusy(""); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(link.url); toast.success("Link copied. Send it to your client."); } catch { toast.error("Copy failed. Select the link and copy it manually."); }
  };
  return (
    <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
      <p className="text-sm font-semibold text-emerald-900">Connect with Meta (recommended)</p>
      <p className="text-xs text-emerald-900/80">For numbers already on the WhatsApp Business app. The phone stays logged in, no chats are deleted, and replies can be sent from both the phone and the CRM. The number owner scans a QR code from their phone, so if they are not with you, send them a client link.</p>
      {ready && connectedNumber && (
        <label className="flex items-start gap-2 text-xs text-amber-900">
          <input type="checkbox" className="mt-0.5" checked={replaceExisting} onChange={(e) => { setReplaceExisting(e.target.checked); setLink(null); }} />
          <span>Allow a different number to replace {connectedNumber}. The CRM uses one WhatsApp number at a time. Leave this off to reconnect the same number.</span>
        </label>
      )}
      {!ready ? (
        <p className="text-xs text-amber-800">First save the Meta App ID, Embedded Signup configuration ID and Meta App Secret below.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="solid" icon={QrCode} loading={busy === "connect"} disabled={!config || busy !== ""} onClick={connect}>Connect WhatsApp Business app</Button>
          <Button icon={Link2} loading={busy === "link"} disabled={busy !== ""} onClick={createLink}>Create link for client</Button>
        </div>
      )}
      {link && (
        <div className="space-y-1.5 rounded-lg bg-white p-3">
          <div className="flex gap-2">
            <Input readOnly value={link.url} onFocus={(e) => e.target.select()} className="font-mono text-xs" aria-label="Client connection link" />
            <Button icon={Copy} onClick={copy}>Copy</Button>
          </div>
          <p className="text-xs text-slate-500">Works once, until {fmtDateTime(link.expiresAt)}. Creating a new link cancels this one. Anyone with the link can connect a WhatsApp number to this CRM, so send it only to the number owner.</p>
        </div>
      )}
    </div>
  );
}

// Phone (Twilio Voice) is hidden for now: phone leads are entered manually from the Phone Leads page.
const HIDDEN_CHANNELS = ["PHONE"];

/** One line describing an import run, from its saved result. */
function importSummary(channel, kind, p = {}) {
  if (kind === "leads") {
    return `Found ${p.leads ?? 0} leads in ${p.forms ?? 0} lead forms and added ${p.imported ?? 0} new leads${p.instagram ? ` (${p.instagram} from Instagram Ads)` : ""}.${p.alreadyInCrm ? ` ${p.alreadyInCrm} were already in the CRM.` : ""}${p.sourceFixed ? ` Moved ${p.sourceFixed} existing leads to their real source (Instagram Ads / Facebook).` : ""}`;
  }
  if (kind === "email-leads") return `Created ${p.leadsCreated ?? 0} leads from imported emails.`;
  const noun = channel === "GMAIL" ? "email threads" : "chats";
  return `Found ${p.conversations ?? 0} ${noun} and imported ${p.messages ?? 0} new messages.${p.alreadyInCrm ? ` ${p.alreadyInCrm} were already in the CRM.` : ""}${p.upgraded ? ` Filled in the text of ${p.upgraded} messages Meta had withheld before.` : ""}${p.withoutContent ? ` ${p.withoutContent} message text withheld by Meta.` : ""}${p.leadsCreated ? ` Created ${p.leadsCreated} leads.` : ""}${p.websiteLeads ? ` Added ${p.websiteLeads} website-form leads.` : ""}`;
}

const IMPORT_LABEL = { chats: "Last chat import", "email-leads": "Last leads-from-emails run", leads: "Last ad leads import" };

/** The saved result of the latest imports of a channel, with Meta's warnings, so it stays visible after the toast. */
function LastImports({ channel, imports }) {
  const entries = Object.entries(imports ?? {});
  if (!entries.length) return null;
  return (
    <div className="space-y-2">
      {entries.map(([kind, r]) => (
        <div key={kind} className="rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-600">
          <p className="font-semibold text-slate-700">{IMPORT_LABEL[kind] ?? (channel === "GMAIL" ? "Last email import" : "Last import")} · {timeAgo(r.processedAt ?? r.createdAt)}
            {r.status === "FAILED" ? <span className="ml-1 text-rose-600">failed</span> : r.status !== "PROCESSED" ? <span className="ml-1 text-amber-600">running…</span> : null}</p>
          {r.status === "FAILED" ? <p className="mt-0.5 text-rose-700">{r.error}</p> : r.status === "PROCESSED" && <p className="mt-0.5">{importSummary(channel, kind, r.payload ?? {})}</p>}
          {(r.payload?.warnings ?? []).map((w) => <p key={w} className="mt-1.5 rounded-md bg-amber-50 px-2 py-1.5 text-amber-800">{w}</p>)}
        </div>
      ))}
    </div>
  );
}

const IMPORT_CHANNELS = ["FACEBOOK", "INSTAGRAM", "GMAIL"];
const SYNC_NOTE = { WHATSAPP: "messages arrive instantly", FACEBOOK: "syncs every minute", INSTAGRAM: "syncs every minute", GMAIL: "syncs every minute" };

function ChannelImports({ channel, refresh }) {
  const { data } = useApi(`/channels/${channel}/import-history`, { _r: refresh });
  if (!Object.keys(data ?? {}).length) return null;
  return (
    <div className="space-y-2">
      <p className="flex items-center gap-2 text-xs font-bold text-slate-700"><ChannelIcon channel={channel} className="h-4 w-4" />{CHANNELS[channel]?.label}</p>
      <LastImports channel={channel} imports={data} />
    </div>
  );
}

/** One button for everything earlier: chats, emails and ad leads of all connected channels. Runs on the server. */
function OldDataCard({ conns, onChanged }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const connected = IMPORT_CHANNELS.filter((c) => conns.some((x) => x.channel === c && x.status === "CONNECTED"));
  const run = async () => {
    setBusy(true);
    try {
      const { started, failed } = await api.post("/channels/import-old-data");
      failed.forEach((f) => toast.error(f.error, `${CHANNELS[f.channel]?.label ?? f.channel} not imported`));
      if (!started.length) return;
      toast.success("Importing old chats, emails and ad leads. This can take a few minutes; you can keep working.");
      setRefresh((r) => r + 1);
      let open = started;
      let errors = 0;
      for (let i = 0; i < 450 && open.length; i++) {
        await new Promise((r) => setTimeout(r, 4000));
        const states = await Promise.all(open.map((s) => api.get(`/channels/${s.channel}/import-history/${s.logId}`)));
        errors += states.filter((s) => s.status === "FAILED").length;
        const left = open.filter((_, n) => !["PROCESSED", "FAILED"].includes(states[n].status));
        if (left.length !== open.length) setRefresh((r) => r + 1);
        open = left;
      }
      if (errors) toast.error("Some data could not be imported. Open Last import results for the reason.");
      else if (open.length) toast.success("The import is still running on the server. Check Last import results later.");
      else toast.success("Old data imported. See Leads and the Inbox under All.");
      onChanged();
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <Card>
      <CardHeader title="Old data" subtitle="Brings in earlier Facebook and Instagram chats, ad leads and the last 90 days of email. New messages sync by themselves. WhatsApp does not give out old chats here."
        actions={<Button variant="solid" icon={History} loading={busy} disabled={!connected.length} onClick={run}>Import old data</Button>} />
      <div className="p-5 pt-3">
        {connected.length ? (
          <details>
            <summary className="cursor-pointer text-xs font-semibold text-indigo-600">Last import results</summary>
            <div className="mt-3 grid grid-cols-1 items-start gap-4 lg:grid-cols-3">{connected.map((c) => <ChannelImports key={c} channel={c} refresh={refresh} />)}</div>
          </details>
        ) : <p className="text-xs text-slate-500">Connect Facebook, Instagram or Gmail below first.</p>}
      </div>
    </Card>
  );
}

function ChannelCard({ conn, onChanged }) {
  const toast = useToast();
  const [values, setValues] = useState({});
  const [busy, setBusy] = useState("");
  const [confirm, setConfirm] = useState(false);
  // Only send fields the admin actually typed in; blank means "keep the saved value".
  const changed = Object.fromEntries(Object.entries(values).filter(([, v]) => typeof v === "string" && v.trim() !== "").map(([k, v]) => [k, v.trim()]));
  const dirty = Object.keys(changed).length > 0;
  const run = async (kind, fn) => {
    setBusy(kind);
    try {
      const r = await fn();
      if (r?.result) r.result.ok ? toast.success(`Connected: ${r.result.displayName ?? r.result.accountId ?? "verified"}`) : toast.error(r.result.error ?? "Verification failed", "Not connected");
      if (kind === "del") r?.warning ? toast.error(r.warning, "Disconnected with warning") : toast.success("Channel disconnected.");
      setValues({});
      onChanged();
    } catch (e) { toast.error(e); } finally { setBusy(""); }
  };
  const connectGmail = async () => {
    setBusy("oauth");
    try {
      const { url } = await api.get("/channels/gmail/oauth/start");
      window.location.assign(url);
    } catch (e) { toast.error(e); setBusy(""); }
  };
  const gmailAppPassword = conn.channel === "GMAIL" && conn.fields?.some((f) => f.key === "appPassword" && f.hasValue);
  const mainField = (f) => !f.optional || f.key === "address" || (conn.channel === "GMAIL" && f.key === "appPassword");
  const canConnectGmail = conn.fields?.filter((f) => ["clientId", "clientSecret"].includes(f.key)).every((f) => f.hasValue);
  return (
    <CollapsibleCard conn={conn} title={CHANNELS[conn.channel]?.longLabel ?? CHANNELS[conn.channel]?.label} subtitle={conn.status === "CONNECTED" ? [conn.displayName, SYNC_NOTE[conn.channel]].filter(Boolean).join(" · ") : conn.label}>
      <div className="space-y-3 p-5">
        {conn.displayName && <p className="text-sm text-slate-600">Account: <b>{conn.displayName}</b></p>}
        {conn.lastVerifiedAt && <p className="text-xs text-slate-500">Last successful verification: {timeAgo(conn.lastVerifiedAt)}</p>}
        {conn.lastError && <p className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{conn.lastError}</p>}
        {(conn.warnings ?? []).map((w) => <p key={w} className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{w}</p>)}
        {conn.channel === "WHATSAPP" && <WhatsAppConnectBox conn={conn} onChanged={onChanged} />}
        {(conn.fields ?? []).filter((f) => mainField(f) && !(conn.channel === "GMAIL" && f.key === "refreshToken")).map((f) => (
          <CredentialInput key={f.key} conn={conn} f={f} value={values[f.key]} onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))} onRemove={() => run("remove", () => api.put(`/channels/${conn.channel}`, { credentials: { [f.key]: null } }))} />
        ))}
        {(conn.fields ?? []).some((f) => !mainField(f)) && (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
            <p className="text-[11px] font-semibold uppercase text-slate-500">{conn.channel === "WHATSAPP" ? "Webhook and Connect with Meta settings" : conn.channel === "GMAIL" ? "Advanced (optional) – another email provider, or Gmail OAuth instead of an app password" : "Webhook settings – needed to receive incoming messages"}</p>
            {(conn.fields ?? []).filter((f) => !mainField(f) && !(conn.channel === "GMAIL" && f.key === "refreshToken")).map((f) => (
              <CredentialInput key={f.key} conn={conn} f={f} value={values[f.key]} onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))} onRemove={() => run("remove", () => api.put(`/channels/${conn.channel}`, { credentials: { [f.key]: null } }))} />
            ))}
          </div>
        )}
        {!gmailAppPassword && <div><p className="text-[11px] font-semibold uppercase text-slate-400">Webhook URL</p><p className="break-all font-mono text-xs text-slate-600">{conn.webhookUrl ?? "—"}</p></div>}
        {conn.channel === "GMAIL" && !gmailAppPassword && <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
          <p>OAuth redirect URI: <span className="break-all font-mono">{conn.oauthCallbackUrl}</span></p>
          <p className="mt-1">For incoming email, configure the Pub/Sub topic above, grant the Gmail API service agent publisher access, and set up authenticated push to the webhook URL above using that exact URL as its OIDC audience.</p>
        </div>}
        {conn.channel === "PHONE" && <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">Set the Twilio phone number Voice URL to the endpoint above using HTTP POST. Team members must add their E.164 phone numbers to their CRM profiles before placing calls. Call recording is opt-in; obtain the legally required consent.</p>}
        <div className="flex flex-wrap gap-2 pt-1">
          <Button variant="solid" icon={Plug} loading={busy === "save"} disabled={!dirty} onClick={() => run("save", () => api.put(`/channels/${conn.channel}`, { credentials: changed }))}>Save & verify</Button>
          {conn.channel === "GMAIL" && !gmailAppPassword && <Button icon={Plug} loading={busy === "oauth"} disabled={!canConnectGmail || busy !== ""} onClick={connectGmail}>Connect Gmail</Button>}
          <Button icon={RotateCw} loading={busy === "verify"} disabled={!conn.configured} onClick={() => run("verify", () => api.post(`/channels/${conn.channel}/verify`))}>Re-verify</Button>
          {conn.configured && <Button variant="danger-ghost" icon={Trash2} onClick={() => setConfirm(true)}>Disconnect</Button>}
        </div>
        <p className="text-xs text-slate-400">Credentials are encrypted (AES-256-GCM) on the server and never sent back to the browser. A channel only shows Connected after the provider API accepts them.</p>
      </div>
      <ConfirmDialog open={confirm} danger title="Disconnect channel?" confirmLabel="Disconnect" onClose={() => setConfirm(false)} message="Stored credentials will be deleted. Messages will no longer be sent through this channel." onConfirm={() => { setConfirm(false); run("del", () => api.del(`/channels/${conn.channel}`)); }} />
    </CollapsibleCard>
  );
}

function ChannelsTab() {
  const { reloadChannels } = useRealtime();
  const toast = useToast();
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState(1);
  const { data: conns, loading, error, reload } = useApi("/channels", { _r: refresh });
  const logs = useApi("/integration-logs", { page, _r: refresh });
  const [clearLog, setClearLog] = useState(null);
  const changed = () => { setRefresh((r) => r + 1); reloadChannels(); };
  return (
    <div className="space-y-5">
      {loading && !conns ? <Skeleton className="h-64" /> : error ? <ErrorState error={error} onRetry={reload} /> : <><OldDataCard conns={conns ?? []} onChanged={changed} /><div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">{(conns ?? []).filter((c) => !HIDDEN_CHANNELS.includes(c.channel)).map((c) => c.channel === "WEBSITE" ? <WebsiteLeadsCard key={c.channel} conn={c} onChanged={changed} /> : <ChannelCard key={c.channel} conn={c} onChanged={changed} />)}</div></>}
      <Card>
        <CardHeader title="Integration log" subtitle="Webhook events and provider API calls. Duplicate deliveries are ignored automatically; failed events can be retried."
          actions={logs.data?.length ? <div className="flex gap-2"><Button size="sm" icon={Trash2} onClick={() => setClearLog("FAILED")}>Clear failed</Button><Button size="sm" variant="danger-ghost" icon={Trash2} onClick={() => setClearLog("ALL")}>Clear all</Button></div> : null} />
        <div className="overflow-x-auto p-2">
          {!logs.data?.length ? <EmptyState icon={ScrollText} title="No integration events yet" /> : (
            <table className="w-full min-w-[720px] text-sm">
              <thead className="text-left text-xs text-slate-500"><tr>{["Time", "Channel", "Direction", "Event", "Status", "Attempts", "Error", ""].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">
                {logs.data.map((l) => (
                  <tr key={l.id}>
                    <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-500">{fmtDateTime(l.createdAt)}</td>
                    <td className="px-3 py-2"><ChannelIcon channel={l.channel} /></td>
                    <td className="px-3 py-2 text-xs">{l.direction.toLowerCase()}</td>
                    <td className="px-3 py-2 text-xs">{l.eventType}</td>
                    <td className="px-3 py-2"><Badge tone={{ PROCESSED: "emerald", FAILED: "rose", DUPLICATE: "gray", RECEIVED: "amber", IGNORED: "gray" }[l.status]}>{l.status.toLowerCase()}</Badge></td>
                    <td className="px-3 py-2 text-xs">{l.attempts}</td>
                    <td className="max-w-xs truncate px-3 py-2 text-xs text-rose-600" title={l.error}>{l.error}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {l.status === "FAILED" && l.direction === "INBOUND" && <Button size="sm" variant="ghost" icon={RotateCw} onClick={async () => { try { await api.post(`/integrations/logs/${l.id}/retry`); toast.success("Retried."); logs.reload(); } catch (e) { toast.error(e); } }}>Retry</Button>}
                      <Button size="sm" variant="danger-ghost" icon={Trash2} aria-label="Delete log entry" title="Delete" onClick={async () => { try { await api.del(`/integration-logs/${l.id}`); toast.success("Log entry deleted."); if (logs.data.length === 1 && page > 1) setPage((p) => p - 1); else logs.reload(); } catch (e) { toast.error(e); } }} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <Pagination meta={logs.meta} onPage={setPage} label="events" />
      </Card>
      <ConfirmDialog open={!!clearLog} danger onClose={() => setClearLog(null)} confirmLabel={clearLog === "FAILED" ? "Clear failed" : "Clear all"}
        title={clearLog === "FAILED" ? "Clear failed events?" : "Clear the whole integration log?"}
        message={clearLog === "FAILED" ? "All failed events will be deleted. They can no longer be retried." : "Every webhook event and API call record will be deleted. Messages, leads and conversations are not affected."}
        onConfirm={async () => {
          const which = clearLog; setClearLog(null);
          try { const r = await api.del(`/integration-logs${which === "FAILED" ? "?status=FAILED" : ""}`); toast.success(`${r?.deleted ?? 0} log entries deleted.`); setPage(1); logs.reload(); } catch (e) { toast.error(e); }
        }} />
    </div>
  );
}

const CATALOGS = {
  sources: { path: "/lead-sources", title: "Lead sources", fields: [["name", "Name"], ["channel", "Channel", "channel"]], cols: (r) => [r.name, CHANNELS[r.channel]?.label, `${r._count?.leads ?? 0} leads`] },
  treatments: { path: "/treatments", title: "Treatments", fields: [["name", "Name"], ["category", "Category"], ["avgCostInr", "Average cost (₹)", "number"]], cols: (r) => [r.name, r.category, r.avgCostInr ? fmtInr(r.avgCostInr) : "—"] },
  campaigns: { path: "/campaigns", title: "Campaigns", fields: [["name", "Name"], ["channel", "Channel", "channel"], ["budgetInr", "Budget (₹)", "number"], ["externalId", "Meta campaign ID"], ["status", "Status", "status"]], cols: (r) => [r.name, CHANNELS[r.channel]?.label, r.budgetInr ? fmtInr(r.budgetInr) : "—", r.status.toLowerCase(), `${r._count?.leads ?? 0} leads`] },
};

function CatalogCard({ kind }) {
  const cfg = CATALOGS[kind];
  const toast = useToast();
  const [refresh, setRefresh] = useState(0);
  const [edit, setEdit] = useState(null);
  const { data, loading } = useApi(cfg.path, { _r: refresh });
  const save = async () => {
    const body = Object.fromEntries(Object.entries(edit.values).map(([k, v]) => [k, v === "" ? null : v]));
    try {
      edit.row ? await api.put(`${cfg.path}/${edit.row.id}`, body) : await api.post(cfg.path, body);
      invalidateLookups(kind); toast.success("Saved."); setEdit(null); setRefresh((r) => r + 1);
    } catch (e) { toast.error(e); }
  };
  const open = (row) => setEdit({ row, values: Object.fromEntries(cfg.fields.map(([k, , t]) => [k, row?.[k] ?? (t === "channel" ? "WHATSAPP" : t === "status" ? "ACTIVE" : "")])) });
  return (
    <Card>
      <CardHeader title={cfg.title} actions={<Button size="sm" icon={Plus} onClick={() => open(null)}>Add</Button>} />
      <div className="max-h-96 divide-y divide-slate-100 overflow-y-auto px-2 py-2">
        {loading && !data ? <Skeleton className="m-3 h-32" /> : (data ?? []).map((r) => (
          <div key={r.id} className="flex items-center gap-3 px-3 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate font-semibold text-slate-800">{cfg.cols(r)[0]}</span>
            <span className="hidden text-xs text-slate-500 sm:block">{cfg.cols(r).slice(1).join(" · ")}</span>
            <Button size="icon-sm" variant="ghost" icon={Edit3} aria-label="Edit" onClick={() => open(r)} />
          </div>
        ))}
      </div>
      <Modal open={!!edit} onClose={() => setEdit(null)} size="sm" title={`${edit?.row ? "Edit" : "Add"} ${cfg.title.toLowerCase().replace(/s$/, "")}`} footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="solid" onClick={save}>Save</Button></>}>
        <div className="space-y-3">
          {edit && cfg.fields.map(([k, label, type]) => (
            <Field key={k} label={label}>
              {type === "channel" ? <Select value={edit.values[k]} onChange={(e) => setEdit((s) => ({ ...s, values: { ...s.values, [k]: e.target.value } }))}>{Object.entries(CHANNELS).map(([c, m]) => <option key={c} value={c}>{m.label}</option>)}</Select>
                : type === "status" ? <Select value={edit.values[k]} onChange={(e) => setEdit((s) => ({ ...s, values: { ...s.values, [k]: e.target.value } }))}>{["DRAFT", "ACTIVE", "PAUSED", "COMPLETED"].map((x) => <option key={x}>{x}</option>)}</Select>
                : <Input type={type === "number" ? "number" : "text"} value={edit.values[k] ?? ""} onChange={(e) => setEdit((s) => ({ ...s, values: { ...s.values, [k]: e.target.value } }))} />}
            </Field>
          ))}
        </div>
      </Modal>
    </Card>
  );
}

function HospitalCatalogCard() {
  const { can } = useAuth();
  const [refresh, setRefresh] = useState(0);
  const [modal, setModal] = useState(null);
  const { data, loading, error, reload } = useApi("/hospitals", { page: 1, pageSize: 200, _r: refresh });
  const onSaved = () => { setModal(null); setRefresh((value) => value + 1); };
  return (
    <Card>
      <CardHeader title={<span className="flex items-center gap-2"><Building2 className="h-4 w-4 text-indigo-500" />Hospitals</span>} actions={can("hospitals.write") && <Button size="sm" icon={Plus} onClick={() => setModal({})}>Add</Button>} />
      <div className="max-h-96 divide-y divide-slate-100 overflow-y-auto px-2 py-2">
        {loading && !data ? <Skeleton className="m-3 h-32" />
          : error ? <ErrorState error={error} onRetry={reload} />
          : !data?.length ? <p className="px-3 py-4 text-sm text-slate-500">No hospitals yet.</p>
          : data.map((hospital) => (
            <div key={hospital.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate font-semibold text-slate-800">{hospital.name}</span>
              <span className="hidden text-xs text-slate-500 sm:block">{hospital.city} · {hospital.status.toLowerCase()} · {hospital.treatments.length} treatments</span>
              {can("hospitals.write") && <Button size="icon-sm" variant="ghost" icon={Edit3} aria-label={`Edit ${hospital.name}`} onClick={() => setModal({ hospital })} />}
            </div>
          ))}
      </div>
      <HospitalModal open={!!modal} hospital={modal?.hospital} onClose={() => setModal(null)} onSaved={onSaved} />
    </Card>
  );
}

function AuditTab() {
  const { can } = useAuth();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { data, meta, loading, error, reload } = useApi("/audit-logs", { page });
  const deletableRows = (data ?? []).filter((entry) => entry.action !== "audit_log.delete");
  const allSelected = deletableRows.length > 0 && deletableRows.every((entry) => selectedIds.includes(entry.id));
  const toggleAll = (checked) => setSelectedIds(checked ? deletableRows.map((entry) => entry.id) : []);
  const toggleSelected = (id, checked) => setSelectedIds((ids) => checked ? [...ids, id] : ids.filter((value) => value !== id));
  const removeSelected = async () => {
    setDeleting(true);
    try {
      const result = await api.del("/audit-logs", { body: { ids: selectedIds } });
      toast.success(`${result?.deleted ?? 0} audit entr${result?.deleted === 1 ? "y" : "ies"} deleted.`);
      setSelectedIds([]);
      setConfirmDelete(false);
      if (selectedIds.length === (data ?? []).length && page > 1) setPage((value) => value - 1);
      else reload();
    } catch (e) {
      toast.error(e);
    } finally {
      setDeleting(false);
    }
  };
  return (
    <Card>
      <CardHeader
        title="Audit log"
        subtitle="Security-relevant actions: sign-ins, exports, deletions, document access, permission changes. Audit-log deletion events are retained."
        actions={can("audit.delete")
          ? <Button variant="danger" size="sm" icon={Trash2} disabled={!selectedIds.length} onClick={() => setConfirmDelete(true)}>Delete selected ({selectedIds.length})</Button>
          : <p className="text-xs text-amber-700">Your role can view audit logs but does not have permission to delete them.</p>}
      />
      <div className="overflow-x-auto p-2">
        {loading && !data ? <Skeleton className="m-3 h-40" /> : error ? <ErrorState error={error} onRetry={reload} /> : (
          <table className="w-full min-w-[640px] text-sm">
            <thead className="text-left text-xs text-slate-500"><tr>
              {can("audit.delete") && <th className="w-10 px-3 py-2"><Checkbox aria-label="Select all deletable audit entries on this page" checked={allSelected} onChange={(e) => toggleAll(e.target.checked)} /></th>}
              {["Time", "User", "Action", "Entity", "IP"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-slate-100">{(data ?? []).map((a) => <tr key={a.id}>
              {can("audit.delete") && <td className="px-3 py-2">{a.action !== "audit_log.delete" && <Checkbox aria-label={`Select audit entry ${a.action}`} checked={selectedIds.includes(a.id)} onChange={(e) => toggleSelected(a.id, e.target.checked)} />}</td>}
              <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-500">{fmtDateTime(a.createdAt)}</td><td className="px-3 py-2">{a.user?.name ?? "System"}</td><td className="px-3 py-2"><Badge>{a.action}</Badge></td><td className="px-3 py-2 text-xs text-slate-600">{a.entity} {a.entityId ? `· ${a.entityId.slice(0, 10)}` : ""}</td><td className="px-3 py-2 text-xs text-slate-400">{a.ip}</td>
            </tr>)}</tbody>
          </table>
        )}
      </div>
      <Pagination meta={meta} onPage={(nextPage) => { setSelectedIds([]); setPage(nextPage); }} label="entries" />
      <ConfirmDialog
        open={confirmDelete}
        danger
        title="Delete selected audit entries?"
        confirmLabel={`Delete ${selectedIds.length} entr${selectedIds.length === 1 ? "y" : "ies"}`}
        loading={deleting}
        onClose={() => setConfirmDelete(false)}
        onConfirm={removeSelected}
        message={`${selectedIds.length} selected entr${selectedIds.length === 1 ? "y will" : "ies will"} be permanently deleted. This cannot be undone. The deletion itself will be retained in the audit log.`}
      />
    </Card>
  );
}

export default function SettingsPage() {
  const { can } = useAuth();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const gmailResult = params.get("gmail");
  useEffect(() => {
    if (!gmailResult) return;
    if (gmailResult === "connected") toast.success("Gmail connected and verified.");
    else toast.error(params.get("reason") === "access_denied" ? "Gmail access was cancelled." : "Gmail could not be connected. Check the OAuth callback URL, scopes, and integration status.");
    const next = new URLSearchParams(params);
    next.delete("gmail");
    next.delete("reason");
    setParams(next, { replace: true });
  }, [gmailResult, params, setParams, toast]);
  const tabs = [
    { key: "profile", label: "Profile", icon: UserCog, show: true },
    { key: "team", label: "Team & roles", icon: Users, show: can("users.manage") },
    { key: "channels", label: "Channels", icon: Plug, show: can("channels.manage") },
    { key: "ai", label: "AI Assistant", icon: Bot, show: can("ai.manage") },
    { key: "catalogues", label: "Catalogues", icon: Tags, show: can("settings.manage") },
    { key: "audit", label: "Audit log", icon: ScrollText, show: can("audit.read") },
  ].filter((t) => t.show);
  const tab = tabs.find((t) => t.key === params.get("tab"))?.key ?? "profile";
  return (
    <div>
      <PageHeader title="Settings" subtitle="Your account, team, channel integrations and CRM catalogues." />
      <Tabs className="mb-5" value={tab} onChange={(k) => setParams({ tab: k })} tabs={tabs} />
      {tab === "profile" && <ProfileTab />}
      {tab === "team" && <TeamTab />}
      {tab === "channels" && <ChannelsTab />}
      {tab === "ai" && <AiSettingsTab />}
      {tab === "catalogues" && <div className="grid grid-cols-1 gap-5 xl:grid-cols-4">{Object.keys(CATALOGS).map((k) => <CatalogCard key={k} kind={k} />)}<HospitalCatalogCard /></div>}
      {tab === "audit" && <AuditTab />}
    </div>
  );
}
