import { useState } from "react";
import { Upload } from "lucide-react";
import { Button, Field, Modal, Select } from "../../components/ui";
import { CHANNELS } from "../../constants/crm";
import { useToast } from "../../contexts/ToastContext";
import { api } from "../../services/api";

const CHUNK = 100;
const IMPORT_CHANNELS = ["FACEBOOK", "INSTAGRAM", "WHATSAPP", "GMAIL", "PHONE", "WEBSITE", "REFERRAL", "WALK_IN", "OTHER"];

/** Meta Leads Center downloads are often UTF-16 with tabs; spreadsheets save UTF-8 with commas or semicolons. */
async function readText(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf.subarray(2));
  return new TextDecoder("utf-8").decode(buf).replace(/^\uFEFF/, "");
}

/** Small RFC 4180 parser: quoted fields, escaped quotes and line breaks inside quotes. */
export function parseDelimited(text) {
  const firstLine = text.slice(0, text.indexOf("\n") === -1 ? text.length : text.indexOf("\n"));
  const counts = { "\t": firstLine.split("\t").length, ",": firstLine.split(",").length, ";": firstLine.split(";").length };
  const sep = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === sep) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((v) => v.trim() !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((v) => v.trim() !== "")) rows.push(row);
  return rows;
}

const norm = (h) => h.trim().toLowerCase().replace(/^\uFEFF/, "").replace(/[\s-]+/g, "_");
const pickKey = (headers, ...names) => headers.findIndex((h) => names.includes(h));
const KNOWN = new Set([
  "id", "lead_id", "created_time", "created", "created_at", "date", "ad_id", "ad_name", "adset_id", "adset_name", "campaign_id", "campaign_name", "campaign",
  "form_id", "form_name", "is_organic", "platform", "full_name", "name", "first_name", "last_name", "email", "email_address", "phone_number", "phone", "mobile",
  "whatsapp", "whatsapp_number", "country", "lead_status", "source", "channel", "inbox_url",
]);

/** Maps spreadsheet rows to the import API: Meta Leads Center columns first, common spreadsheet names otherwise. */
export function toImportRows(table, defaultChannel) {
  const [head, ...body] = table;
  const h = head.map(norm);
  const col = {
    id: pickKey(h, "id", "lead_id"),
    created: pickKey(h, "created_time", "created", "created_at", "date"),
    campaignId: pickKey(h, "campaign_id"),
    campaign: pickKey(h, "campaign_name", "campaign"),
    platform: pickKey(h, "platform"),
    name: pickKey(h, "full_name", "name"),
    first: pickKey(h, "first_name"),
    last: pickKey(h, "last_name"),
    email: pickKey(h, "email", "email_address"),
    phone: pickKey(h, "phone_number", "phone", "mobile", "whatsapp", "whatsapp_number"),
    country: pickKey(h, "country"),
  };
  const get = (r, i) => (i >= 0 ? (r[i] ?? "").trim() : "");
  return body.map((r) => {
    const platform = get(r, col.platform).toLowerCase();
    const enquiry = h
      .map((key, i) => (!KNOWN.has(key) && get(r, i) ? `${head[i].trim().replace(/_/g, " ")}: ${get(r, i)}` : null))
      .filter(Boolean).join("\n");
    const phone = get(r, col.phone).replace(/^p:/i, "");
    return {
      externalId: get(r, col.id) || undefined,
      fullName: get(r, col.name) || [get(r, col.first), get(r, col.last)].filter(Boolean).join(" ") || undefined,
      email: get(r, col.email) || undefined,
      phone: phone || undefined,
      country: get(r, col.country) || undefined,
      campaignId: get(r, col.campaignId).replace(/^c:/i, "") || undefined,
      campaignName: get(r, col.campaign) || undefined,
      createdAt: get(r, col.created) || undefined,
      channel: platform === "ig" || platform === "instagram" ? "INSTAGRAM" : platform === "fb" || platform === "facebook" ? "FACEBOOK" : defaultChannel,
      enquiry: enquiry ? enquiry.slice(0, 4000) : undefined,
    };
  });
}

export default function ImportLeadsModal({ open, onClose, onDone }) {
  const toast = useToast();
  const [file, setFile] = useState(null);
  const [channel, setChannel] = useState("FACEBOOK");
  const [progress, setProgress] = useState(null);
  const busy = progress !== null && !progress.done;

  const run = async () => {
    try {
      const table = parseDelimited(await readText(file));
      if (table.length < 2) throw new Error("The file has no rows under the header.");
      const rows = toImportRows(table, channel);
      const total = { imported: 0, duplicates: 0, skipped: 0, errors: [] };
      setProgress({ sent: 0, of: rows.length, ...total });
      for (let i = 0; i < rows.length; i += CHUNK) {
        const r = await api.post("/leads/import", { rows: rows.slice(i, i + CHUNK), defaultChannel: channel });
        total.imported += r.imported; total.duplicates += r.duplicates; total.skipped += r.skipped;
        total.errors.push(...(r.errors ?? []));
        setProgress({ sent: Math.min(i + CHUNK, rows.length), of: rows.length, ...total });
      }
      setProgress((p) => ({ ...p, done: true }));
      toast.success(`Added ${total.imported} leads.${total.duplicates ? ` ${total.duplicates} were already in the CRM.` : ""}${total.skipped ? ` ${total.skipped} rows skipped.` : ""}`);
      onDone?.();
    } catch (e) {
      setProgress(null);
      toast.error(e);
    }
  };

  const close = () => { if (busy) return; setFile(null); setProgress(null); onClose(); };

  return (
    <Modal open={open} onClose={close} size="md" title="Import leads from a file"
      footer={<>
        <Button onClick={close} disabled={busy}>{progress?.done ? "Close" : "Cancel"}</Button>
        {!progress?.done && <Button variant="solid" icon={Upload} disabled={!file || busy} loading={busy} onClick={run}>Import</Button>}
      </>}>
      <div className="space-y-4 text-sm">
        <p className="text-slate-600">
          Upload a <b>CSV</b> from Meta Leads Center (Business Suite › Leads Center › Download) or any spreadsheet saved as CSV with columns such as
          <i> full_name, email, phone_number, country, created_time</i>. Other columns are kept in the lead&apos;s enquiry. Leads already in the CRM are not added again,
          and leads keep their original date.
        </p>
        <Field label="File (.csv or .tsv)">
          <input type="file" accept=".csv,.tsv,.txt,text/csv" disabled={busy} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setProgress(null); }}
            className="block w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-3 file:py-2 file:font-semibold file:text-indigo-700" />
        </Field>
        <Field label="Source for rows without a platform column">
          <Select value={channel} disabled={busy} onChange={(e) => setChannel(e.target.value)}>
            {IMPORT_CHANNELS.map((c) => <option key={c} value={c}>{CHANNELS[c]?.label ?? c}</option>)}
          </Select>
        </Field>
        {progress && (
          <div className="rounded-lg bg-slate-50 p-3 text-slate-700">
            <p className="font-semibold">{progress.done ? "Finished" : "Importing…"} {progress.sent} / {progress.of} rows</p>
            <p>Added {progress.imported} · already in CRM {progress.duplicates} · skipped {progress.skipped}</p>
            {progress.errors?.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs text-rose-600">{progress.errors.slice(0, 5).map((e) => <li key={e}>{e}</li>)}</ul>}
          </div>
        )}
      </div>
    </Modal>
  );
}
