import { oneLine } from "./owner-whatsapp.js";
import type { Digest } from "./retention.js";

/** HTML of the daily report. Tables and inline styles only: Gmail and Outlook ignore most other CSS. */

const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const FONT = "font-family:Arial,Helvetica,sans-serif;";
const cell = `${FONT}font-size:13px;line-height:18px;color:#334155;padding:9px 10px;border-bottom:1px solid #e2e8f0;text-align:left;vertical-align:top;`;
const head = `${FONT}font-size:11px;line-height:16px;color:#64748b;padding:8px 10px;background:#f8fafc;border-bottom:1px solid #e2e8f0;text-align:left;font-weight:bold;`;

const section = (title: string, inner: string) =>
  `<tr><td style="padding:22px 24px 0;"><div style="${FONT}font-size:16px;line-height:22px;font-weight:bold;color:#0f172a;padding-bottom:10px;">${esc(title)}</div>${inner}</td></tr>`;

const note = (text: string) => `<div style="${FONT}font-size:13px;line-height:20px;color:#64748b;">${esc(text)}</div>`;

/** Number tiles, three in a row. */
function tiles(items: { label: string; value: number; alert?: boolean }[]) {
  const rows: string[] = [];
  for (let i = 0; i < items.length; i += 3) {
    const three = items.slice(i, i + 3);
    rows.push(`<tr>${[0, 1, 2].map((n) => {
      const t = three[n];
      if (!t) return `<td width="33%" style="padding:4px;"></td>`;
      const red = t.alert && t.value > 0;
      return `<td width="33%" valign="top" style="padding:4px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:12px;border:1px solid ${red ? "#fecaca" : "#e2e8f0"};border-radius:8px;background:${red ? "#fef2f2" : "#ffffff"};">`
        + `<div style="${FONT}font-size:24px;line-height:28px;font-weight:bold;color:${red ? "#b91c1c" : "#0f172a"};">${t.value}</div>`
        + `<div style="${FONT}font-size:12px;line-height:16px;color:#64748b;">${esc(t.label)}</div></td></tr></table></td>`;
    }).join("")}</tr>`);
  }
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 -4px;">${rows.join("")}</table>`;
}

const table = (columns: string[], rows: string[][]) =>
  `<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e8f0;border-bottom:0;border-collapse:separate;border-radius:8px;">`
  + `<tr>${columns.map((c) => `<th style="${head}">${esc(c)}</th>`).join("")}</tr>`
  + `${rows.map((r) => `<tr>${r.map((c) => `<td style="${cell}">${c}</td>`).join("")}</tr>`).join("")}</table>`;

export function digestHtml(d: Digest, appUrl: string) {
  const link = (path: string, label: string) => (appUrl ? `<a href="${esc(appUrl + path)}" style="color:#4338ca;text-decoration:none;font-weight:bold;">${esc(label)}</a>` : `<b>${esc(label)}</b>`);
  const r = d.leadReport;
  const small = (v: string | null) => (v ? `<br><span style="color:#64748b;font-size:12px;">${esc(v)}</span>` : "");
  const counts = (rows: { label: string; value: number }[]) => rows.map((x) => `${x.label}: ${x.value}`).join("  ·  ");

  const leads = r.total
    ? `<div style="padding-bottom:10px;">${note(counts(r.bySource))}</div>`
      + table(["Patient", "Source", "Status", "Assigned to"], r.leads.map((l) => [link(`/leads/${l.id}`, l.name) + small([l.phone, l.code].filter(Boolean).join(" · ")), esc(l.source), esc(l.status), esc(l.owner ?? "Not assigned")]))
      + (r.more ? `<div style="padding-top:8px;">${note(`and ${r.more} more in the CRM`)}</div>` : "")
    : note("No new leads.");
  const followUps = d.followUps.length
    ? table(["Patient", "What", "Due", "Assigned to"], d.followUps.map((f) => [link(`/leads/${f.leadId}`, f.name) + small(f.code), esc(f.what), f.overdue ? `<span style="color:#b91c1c;font-weight:bold;">${esc(f.due)}<br>Overdue</span>` : esc(f.due), esc(f.owner ?? "Not assigned")]))
      + (d.moreFollowUps ? `<div style="padding-top:8px;">${note(`and ${d.moreFollowUps} more in the CRM`)}</div>` : "")
    : note("No follow-ups are overdue or due in the next 24 hours.");

  const deals = (d.received.length ? `<div style="padding-bottom:10px;">${note(`Received: ${d.received.join("  ·  ")}`)}</div>` : "")
    + (d.deals.length
      ? table(["Patient", "Before", "Now"], d.deals.map((x) => [link(`/leads/${x.leadId}`, x.name) + small(x.code), esc(x.from), `<b>${esc(x.to)}</b>`])) + (d.moreDeals ? `<div style="padding-top:8px;">${note(`and ${d.moreDeals} more in the CRM`)}</div>` : "")
      : note("No lead changed status."));

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="margin:0;padding:0;background:#f1f5f9;">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;"><tr><td align="center" style="padding:20px 10px;">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;">`
    + `<tr><td style="padding:22px 24px;background:#312e81;border-radius:12px 12px 0 0;"><div style="${FONT}font-size:20px;line-height:26px;font-weight:bold;color:#ffffff;">LWE daily report</div>`
    + `<div style="${FONT}font-size:13px;line-height:20px;color:#c7d2fe;">${esc(d.period)}</div></td></tr>`
    + section("Activity", tiles(d.activity))
    + section(`New leads (${r.total})`, leads)
    + section("Deals and status changes", deals)
    + section("Follow-ups", followUps)
    + section("Needs attention now", tiles(d.lines.map((l) => ({ label: l.label, value: l.value, alert: /overdue|unanswered|nobody|failed/i.test(l.label) }))))
    + `<tr><td style="padding:24px;">${appUrl ? `<a href="${esc(appUrl)}/dashboard" style="${FONT}display:inline-block;background:#4f46e5;color:#ffffff;font-size:14px;font-weight:bold;text-decoration:none;padding:11px 20px;border-radius:8px;">Open the CRM</a>` : ""}</td></tr>`
    + `</table></td></tr></table></body></html>`;
}

const WA_LIMIT = 15;

/** The report for WhatsApp: the full text, and the five short values of the approved template. */
export function digestWhatsApp(d: Digest, appUrl: string) {
  const r = d.leadReport;
  const n = (label: string) => d.activity.find((a) => a.label === label)?.value ?? 0;
  const overdue = d.lines.find((l) => l.label === "Overdue follow-ups")?.value ?? 0;
  const dueCount = d.followUps.length + d.moreFollowUps;
  const list = (rows: string[], total: number) => [...rows.slice(0, WA_LIMIT), ...(total > WA_LIMIT ? [`…and ${total - WA_LIMIT} more`] : [])];
  const sources = r.bySource.map((s) => `${s.label} ${s.value}`).join(", ");
  const text = [
    "*LWE daily report*", d.period, "",
    `*New leads: ${r.total}*`, ...(sources ? [sources] : []), ...list(r.leads.map((l, i) => `${i + 1}. ${l.name}${l.phone ? ` ${l.phone}` : ""} (${l.source}, ${l.status})`), r.total), "",
    "*Messages*", ...d.activity.map((a) => `${a.label}: ${a.value}`), "",
    `*Deals and status changes: ${d.deals.length + d.moreDeals}*`, ...d.received.map((x) => `Received ${x}`), ...list(d.deals.map((x) => `${x.name}: ${x.from} → ${x.to}`), d.deals.length + d.moreDeals), "",
    `*Follow-ups overdue or due in 24 hours: ${dueCount}*`, ...list(d.followUps.map((f) => `${f.name}: ${f.what}, ${f.due}${f.overdue ? " (overdue)" : ""}`), dueCount), "",
    "*Needs attention*", ...d.lines.filter((l) => l.value).map((l) => `${l.label}: ${l.value}`),
    ...(appUrl ? ["", `${appUrl}/dashboard`] : []),
  ].join("\n");
  return {
    text: text.length > 4000 ? `${text.slice(0, 3990)}…` : text,
    params: [
      d.period,
      oneLine(r.total ? `${r.total} (${sources})` : "0", 200),
      oneLine(`${n("Emails received")} emails and ${n("WhatsApp messages received")} WhatsApp received, ${n("Replies written by AI")} AI replies`, 200),
      oneLine([`${d.deals.length + d.moreDeals} status changes`, ...d.received.map((x) => `received ${x}`), ...d.deals.slice(0, 5).map((x) => `${x.name}: ${x.to}`)].join("; "), 300),
      oneLine(`${overdue} overdue, ${dueCount} overdue or due in 24 hours, ${n("Follow-ups completed")} completed`, 200),
    ],
  };
}
