import { EMAIL_THEME as T, escapeHtml, type EmailBrand } from "../../../integrations/branded-email.js";
import type { MonthlyReport, ReportTable } from "./monthly-report.js";

/** The monthly report as an email. Tables and inline styles only, and every value is escaped. */

const FONT = "font-family:Arial,Helvetica,sans-serif;";

/** Number cards, two in a row so they stay readable on a phone. */
function cards(kpis: MonthlyReport["kpis"]) {
  const card = (k?: MonthlyReport["kpis"][number]) => (k
    ? `<td width="50%" valign="top" style="padding:4px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${T.tint}" style="background:${T.tint};border:1px solid ${T.tintBorder};border-radius:8px;padding:12px">`
      + `<div style="${FONT}font-size:12px;line-height:16px;color:${T.muted}">${escapeHtml(k.label)}</div><div style="${FONT}font-size:19px;line-height:26px;font-weight:bold;color:${T.primary};word-break:break-word">${escapeHtml(k.value)}</div>`
      + `${k.note ? `<div style="${FONT}font-size:11px;line-height:15px;color:${T.muted}">${escapeHtml(k.note)}</div>` : ""}</td></tr></table></td>`
    : `<td width="50%"></td>`);
  let rows = "";
  for (let i = 0; i < kpis.length; i += 2) rows += `<tr>${card(kpis[i])}${card(kpis[i + 1])}</tr>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}</table>`;
}

function table(t: ReportTable) {
  const heading = `<div style="${FONT}font-size:16px;line-height:22px;font-weight:bold;color:${T.primary};padding-bottom:${t.note ? 2 : 8}px">${escapeHtml(t.title)}</div>`
    + (t.note ? `<div style="${FONT}font-size:12px;line-height:18px;color:${T.muted};padding-bottom:8px">${escapeHtml(t.note)}</div>` : "");
  if (!t.rows.length) return `${heading}<div style="${FONT}font-size:13px;line-height:20px;color:${T.muted}">${escapeHtml(t.empty)}</div>`;
  const size = t.columns.length > 6 ? 11 : 13;
  const cell = (tag: "th" | "td", v: string, i: number) =>
    `<${tag} align="${i ? "right" : "left"}" valign="top" style="${FONT}font-size:${size}px;line-height:1.4;color:${tag === "th" ? T.muted : T.text};padding:8px 6px;border-bottom:1px solid #E2E8F0;${tag === "th" ? "background:#F8FAFC;" : ""}">${escapeHtml(v)}</${tag}>`;
  // Wide tables scroll sideways on a phone where the mail app allows it.
  return `${heading}<div style="overflow-x:auto"><table width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #E2E8F0;border-collapse:collapse"><tr>${t.columns.map((c, i) => cell("th", c, i)).join("")}</tr>${t.rows.map((r) => `<tr>${r.map((v, i) => cell("td", v, i)).join("")}</tr>`).join("")}</table></div>`;
}

export function monthlyReportHtml(r: MonthlyReport, o: { brand: EmailBrand; logoCid?: string; appUrl: string }) {
  const row = (html: string) => `<tr><td style="padding:22px 20px 0 20px">${html}</td></tr>`;
  const logo = o.logoCid
    ? `<img src="cid:${escapeHtml(o.logoCid)}" alt="${escapeHtml(o.brand.name)}" width="141" height="50" style="display:block;border:0">`
    : `<strong style="${FONT}font-size:20px;color:${T.primary}">${escapeHtml(o.brand.name)}</strong>`;
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(r.title)}</title></head>
<body style="margin:0;padding:0;background:${T.page}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${T.page}"><tr><td align="center" style="padding:20px 8px">
<table role="presentation" width="720" cellpadding="0" cellspacing="0" border="0" bgcolor="${T.card}" style="width:100%;max-width:720px;background:${T.card};border-top:4px solid ${T.accent}">
<tr><td style="padding:18px 20px 0 20px">${logo}</td></tr>
${row(`<div style="${FONT}font-size:22px;line-height:28px;font-weight:bold;color:${T.primary}">Monthly CRM report</div><div style="${FONT}font-size:14px;line-height:22px;color:${T.muted}">${escapeHtml(`${r.month.label} (${r.month.startKey} to ${r.month.endKey})`)}</div>`)}
${row(cards(r.kpis))}
${r.tables.map((t) => row(table(t))).join("\n")}
<tr><td align="center" style="padding:26px 20px">${o.appUrl ? `<a href="${escapeHtml(o.appUrl)}/reports" style="${FONT}display:inline-block;background:${T.accent};color:${T.onAccent};font-size:15px;font-weight:bold;text-decoration:none;padding:13px 28px;border-radius:8px">Open reports in the CRM</a>` : ""}</td></tr>
<tr><td align="center" bgcolor="${T.footer}" style="${FONT}background:${T.footer};font-size:12px;line-height:18px;color:${T.footerText};padding:16px 20px">${escapeHtml(o.brand.name)}. Internal report, sent automatically on the 1st of each month.</td></tr>
</table></td></tr></table></body></html>`;
}

export function monthlyReportText(r: MonthlyReport, appUrl: string) {
  const lines = [r.title, `${r.month.startKey} to ${r.month.endKey}`, "", ...r.kpis.map((k) => `${k.label}: ${k.value}${k.note ? ` (${k.note})` : ""}`)];
  for (const t of r.tables) {
    lines.push("", t.title.toUpperCase(), ...(t.note ? [t.note] : []));
    if (!t.rows.length) lines.push(t.empty);
    for (const row of t.rows) lines.push(t.columns.length === 2 ? `- ${row[0]}: ${row[1]}` : `- ${row[0]}: ${row.slice(1).map((v, i) => `${t.columns[i + 1]} ${v}`).join(", ")}`);
  }
  if (appUrl) lines.push("", `Open reports: ${appUrl}/reports`);
  return lines.join("\n");
}
