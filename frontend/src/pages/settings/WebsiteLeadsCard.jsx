import { useState } from "react";
import { Copy, KeyRound, Trash2 } from "lucide-react";
import { Badge, Button, Card, CardHeader, ConfirmDialog } from "../../components/ui";
import { ChannelIcon } from "../../components/ChannelIcon";
import { ConnectionBadge } from "../../components/StatusBadge";
import { useToast } from "../../contexts/ToastContext";
import { api } from "../../services/api";
import { timeAgo } from "../../utils/format";

const randomKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

function CopyLine({ label, value }) {
  const toast = useToast();
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); toast.success(`${label} copied.`); } catch { toast.error("Copy failed. Select the text and copy it."); }
  };
  return (
    <div>
      <p className="text-xs font-semibold text-slate-600">{label}</p>
      <div className="mt-1 flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5">
        <span className="min-w-0 flex-1 break-all font-mono text-xs text-slate-700">{value}</span>
        <Button size="icon-sm" variant="ghost" icon={Copy} aria-label={`Copy ${label}`} onClick={copy} />
      </div>
    </div>
  );
}

function Received({ intake }) {
  if (!intake?.lastAt) return <Badge tone="gray">No lead yet</Badge>;
  return <span className="text-xs text-emerald-700">Last lead {timeAgo(intake.lastAt)} · {intake.last30Days} in 30 days</span>;
}

/** One way leads arrive: its key, its address and how to set it up. A new key is shown only until the page is left. */
function LeadPath({ title, field, intake, busy, created, onCreate, onRemove, children }) {
  return (
    <section className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-bold text-slate-800">{title}</h3><Received intake={intake} /></div>
      {children}
      {created && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">Copy the key now. It is not shown again after you leave this page.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={field?.hasValue ? undefined : "solid"} icon={KeyRound} loading={busy} onClick={onCreate}>{field?.hasValue ? "Create new key" : "Create key"}</Button>
        {field?.source === "db" && <Button size="sm" variant="danger-ghost" icon={Trash2} disabled={busy} onClick={onRemove}>Remove key</Button>}
        <span className="text-xs text-slate-500">{field?.hasValue ? `Key set: ${field.preview}${field.source === "env" ? " (on the server)" : ""}` : "No key yet"}</span>
      </div>
    </section>
  );
}

/** Settings › Channels: how website and ad leads reach the CRM, with everything needed to connect them. */
export function WebsiteLeadsCard({ conn, onChanged }) {
  const toast = useToast();
  const [created, setCreated] = useState({});
  const [busy, setBusy] = useState("");
  const [confirm, setConfirm] = useState(null); // { key, action }
  const field = (key) => conn.fields?.find((f) => f.key === key);
  const save = async (key, value) => {
    setBusy(key);
    try {
      await api.put(`/channels/${conn.channel}`, { credentials: { [key]: value } });
      setCreated((s) => ({ ...s, [key]: value }));
      toast.success(value ? "Key created. Copy it now." : "Key removed.");
      onChanged();
    } catch (e) { toast.error(e); } finally { setBusy(""); }
  };
  const path = (key) => ({
    field: field(key), busy: busy === key, created: created[key],
    onCreate: () => (field(key)?.hasValue ? setConfirm({ key, action: "replace" }) : save(key, randomKey())),
    onRemove: () => setConfirm({ key, action: "remove" }),
  });
  return (
    <Card>
      <CardHeader title={<span className="flex items-center gap-2"><ChannelIcon channel="WEBSITE" className="h-5 w-5" />Website & Google Ads</span>} subtitle="How website and ad leads reach the CRM" actions={<ConnectionBadge status={conn.status} />} />
      <div className="space-y-4 p-5">
        {conn.lastError && conn.status === "ERROR" && <p className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{conn.lastError}</p>}
        <LeadPath title="Website form" intake={conn.intake?.website} {...path("webhookSecret")}>
          <p className="text-xs text-slate-600"><b>By email:</b> if the form emails the Gmail inbox connected to this CRM, each email becomes a lead. No key is needed.</p>
          <p className="text-xs text-slate-600"><b>Directly:</b> in your form plugin (Contact Form 7, WPForms, Elementor), add a webhook with this address. Use only one of the two for each form.</p>
          <CopyLine label="Webhook address" value={created.webhookSecret ? `${conn.webhookUrl}?secret=${created.webhookSecret}` : conn.webhookUrl} />
          {!created.webhookSecret && <p className="text-xs text-slate-500">The address needs the key at the end: <span className="font-mono">?secret=KEY</span></p>}
        </LeadPath>
        <LeadPath title="Google Ads" intake={conn.intake?.googleAds} {...path("googleAdsKey")}>
          <p className="text-xs text-slate-600"><b>Ad opens your website:</b> nothing to set up here. The website form brings the lead, and it is marked Google Ads when the form also sends the page address with Google&apos;s click tag (gclid).</p>
          <p className="text-xs text-slate-600"><b>Form inside the ad:</b> in Google Ads, open the lead form, then Export leads › Webhook integration. Paste the address and key, then press Send test data.</p>
          <CopyLine label="Webhook URL" value={conn.googleAdsUrl} />
          {created.googleAdsKey && <CopyLine label="Key" value={created.googleAdsKey} />}
        </LeadPath>
        <section className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-bold text-slate-800">Facebook & Instagram ads</h3><Received intake={conn.intake?.metaAds} /></div>
          <p className="text-xs text-slate-600">Lead form ads arrive through the Facebook card on this page. Use Import old ad leads there for earlier ones. Ads that open WhatsApp arrive as WhatsApp chats.</p>
        </section>
      </div>
      <ConfirmDialog open={!!confirm} danger title={confirm?.action === "remove" ? "Remove this key?" : "Replace this key?"} confirmLabel={confirm?.action === "remove" ? "Remove key" : "Replace key"} onClose={() => setConfirm(null)}
        message={field(confirm?.key)?.envVar && confirm?.action === "replace" ? "The current key stops working at once. Leads sent with it are rejected until you paste the new key into your website, n8n or Google Ads." : "Leads sent with this key will be rejected."}
        onConfirm={() => { const c = confirm; setConfirm(null); save(c.key, c.action === "remove" ? null : randomKey()); }} />
    </Card>
  );
}
