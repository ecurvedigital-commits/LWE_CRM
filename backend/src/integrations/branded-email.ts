/**
 * The branded HTML layout for emails to patients and partners. Pure: no database, no files, so it can be unit tested.
 * Only tables and inline CSS are used, because Outlook and Gmail ignore most other styling.
 * Everything that comes from outside (text, names, settings) is escaped here.
 */

export const EMAIL_THEME = {
  primary: "#003366", accent: "#C8161D", onAccent: "#FFFFFF", page: "#F1F5F3", card: "#FFFFFF",
  tint: "#EEF5FF", tintBorder: "#C9DDF5", text: "#1F2937", muted: "#5B6778", footer: "#0B2540", footerText: "#D5DFEA",
} as const;
const FONT = "font-family:Arial,Helvetica,sans-serif;";

export interface EmailBrand {
  name: string;
  phone?: string;
  /** A number with country code, or a full link. */
  whatsapp?: string;
  email?: string;
  website?: string;
  address?: string;
  hours?: string;
}
/** cid = a picture inside the email; url = a public https picture. Anything else falls back to drawn initials. */
export interface EmailLogo { cid?: string; url?: string; width?: number; height?: number }

/** Optional extras around the text of an email. */
export interface EmailBlocks {
  badge?: string;
  heading?: string;
  highlights?: { label: string; value: string; accent?: boolean }[];
  cta?: { label: string; url: string };
  footerNote?: string;
}
export interface BrandedEmail extends EmailBlocks {
  text: string;
  subject?: string;
  brand: EmailBrand;
  logo?: EmailLogo | null;
  attachmentNote?: string;
  /** The light layout for replies in a running conversation. */
  compact?: boolean;
}

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** The address when it is a real http(s) link, else null. */
export function webUrl(value?: string | null): string | null {
  const v = value?.trim();
  if (!v || !/^https?:\/\//i.test(v) || /\s/.test(v)) return null;
  try { return new URL(v).href; } catch { return null; }
}

const link = (href: string, label: string, color: string) =>
  `<a href="${escapeHtml(href)}" style="color:${color};text-decoration:underline;word-break:break-word">${escapeHtml(label)}</a>`;

const INLINE = /(https?:\/\/[^\s<>"]+|www\.[^\s<>"]+)|([\w.+-]+@[\w-]+(?:\.[\w-]+)+)|\*\*([^\s*](?:[^\n]*?[^\s*])?)\*\*|(?<![\p{L}\p{N}*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\p{L}\p{N}*])/giu;

/** One line of text: escaped, with links and bold. */
function inline(text: string): string {
  let html = "";
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    html += escapeHtml(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1]) {
      const url = m[1].replace(/[.,!?;:)\]}'*]+$/, "");
      const href = webUrl(/^www\./i.test(url) ? `https://${url}` : url);
      html += (href ? link(href, url, EMAIL_THEME.primary) : escapeHtml(url)) + escapeHtml(m[1].slice(url.length));
    } else if (m[2]) html += link(`mailto:${m[2]}`, m[2], EMAIL_THEME.primary);
    else html += `<strong>${inline(m[3] ?? m[4])}</strong>`;
  }
  return html + escapeHtml(text.slice(last));
}

const BULLET = /^\s*[-•*]\s+(.+)$/;

/** Typed text as email-safe HTML: paragraphs, bullet rows, links and bold. */
export function formatEmailText(text: string): string {
  const out: string[] = [];
  let lines: string[] = [];
  let bullets: string[] = [];
  const flush = () => {
    if (lines.length) out.push(`<p dir="auto" style="margin:0 0 14px 0">${lines.map(inline).join("<br>")}</p>`);
    if (bullets.length) {
      out.push(`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px 0">${bullets.map((b) =>
        `<tr><td valign="top" style="${FONT}font-size:15px;line-height:1.6;color:${EMAIL_THEME.accent};padding:0 10px 4px 4px">&bull;</td><td dir="auto" valign="top" style="${FONT}font-size:15px;line-height:1.6;color:${EMAIL_THEME.text};padding:0 0 4px 0">${inline(b)}</td></tr>`).join("")}</table>`);
    }
    lines = [];
    bullets = [];
  };
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const bullet = raw.match(BULLET)?.[1];
    if (!raw.trim()) flush();
    else if (bullet) { if (lines.length) flush(); bullets.push(bullet.trim()); }
    else { if (bullets.length) flush(); lines.push(raw.trimEnd()); }
  }
  flush();
  return out.join("");
}

/** The line inboxes show next to the subject. */
export const preheader = (text: string) => {
  const t = text.replace(/\*+/g, "").replace(/\s+/g, " ").trim();
  return t.length > 140 ? `${t.slice(0, 139).trimEnd()}…` : t;
};

const initials = (name: string) => {
  const words = name.split(/\s+/).filter(Boolean);
  return ((words.length > 1 ? words[0][0] + words[1][0] : name.trim().slice(0, 2)) || "?").toUpperCase();
};

function logoHtml(logo: EmailLogo | null | undefined, name: string, size: { width: number; height: number }) {
  const src = logo?.cid ? `cid:${logo.cid}` : /^https:\/\//i.test(logo?.url ?? "") ? webUrl(logo!.url) : null;
  if (src) {
    // An outside logo has an unknown shape: only its height is fixed.
    const width = logo!.width && logo!.height ? Math.round((size.height * logo!.width) / logo!.height) : null;
    return `<img src="${escapeHtml(src)}" alt="${escapeHtml(name)}"${width ? ` width="${width}"` : ""} height="${size.height}" style="display:block;border:0;height:${size.height}px;${width ? `width:${width}px` : "width:auto"}">`;
  }
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" valign="middle" width="${size.width}" height="${size.height}" bgcolor="${EMAIL_THEME.accent}" style="${FONT}font-size:${Math.round(size.height * 0.42)}px;font-weight:bold;color:${EMAIL_THEME.onAccent};border-radius:8px">${escapeHtml(initials(name))}</td></tr></table>`;
}

function contactLinks(b: EmailBrand, color: string): string[] {
  const out: string[] = [];
  const phone = b.phone?.trim();
  if (phone) out.push(link(`tel:${phone.replace(/[^\d+]/g, "")}`, phone, color));
  const digits = (b.whatsapp ?? "").replace(/\D/g, "");
  const wa = webUrl(b.whatsapp) ?? (digits.length >= 7 ? `https://wa.me/${digits}` : null);
  if (wa) out.push(link(wa, "WhatsApp", color));
  if (b.email?.trim()) out.push(link(`mailto:${b.email.trim()}`, b.email.trim(), color));
  const site = b.website?.trim();
  const url = site ? webUrl(/^https?:\/\//i.test(site) ? site : `https://${site}`) : null;
  if (url) out.push(link(url, url.replace(/^https?:\/\//i, "").replace(/\/$/, ""), color));
  return out;
}

const document = (e: BrandedEmail, body: string, background: string) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(e.subject ?? e.brand.name)}</title></head>
<body style="margin:0;padding:0;background:${background}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:${background}">${escapeHtml(preheader(e.text))}</div>
${body}
</body></html>`;

function compactEmail(e: BrandedEmail) {
  const T = EMAIL_THEME;
  const contact = contactLinks(e.brand, T.primary);
  const small = `${FONT}font-size:12px;line-height:1.6;color:${T.muted}`;
  return document(e, `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="left" style="padding:0">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;border-top:3px solid ${T.accent}">
<tr><td style="${FONT}font-size:15px;line-height:1.6;color:${T.text};padding:18px 16px 4px 16px">${formatEmailText(e.text)}</td></tr>
<tr><td style="padding:0 16px 16px 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid #E2E8F0"><tr>
<td width="46" valign="top" style="padding:12px 12px 0 0">${logoHtml(e.logo, e.brand.name, { width: 34, height: 34 })}</td>
<td valign="top" style="${small};padding:12px 0 0 0"><strong style="color:${T.primary};font-size:13px">${escapeHtml(e.brand.name)}</strong>${contact.length ? `<br>${contact.join(" &nbsp;|&nbsp; ")}` : ""}${e.brand.hours?.trim() ? `<br>${escapeHtml(e.brand.hours.trim())}` : ""}</td>
</tr></table></td></tr>
</table></td></tr></table>`, T.card);
}

export function renderBrandedEmail(e: BrandedEmail): string {
  if (e.compact) return compactEmail(e);
  const T = EMAIL_THEME;
  const row = (html: string, style = "padding:0 28px 20px 28px") => `<tr><td style="${style}">${html}</td></tr>`;
  const highlights = (e.highlights ?? []).filter((h) => h.value?.trim());
  const ctaUrl = webUrl(e.cta?.url);
  const contact = contactLinks(e.brand, "#FFFFFF");
  return document(e, `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${T.page}" style="background:${T.page}"><tr><td align="center" style="padding:20px 10px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">
<tr><td bgcolor="${T.primary}" style="background:${T.primary};border-bottom:4px solid ${T.accent};border-radius:10px 10px 0 0;padding:16px 24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#FFFFFF" style="background:#FFFFFF;border-radius:8px;padding:7px 12px">${logoHtml(e.logo, e.brand.name, { width: 44, height: 44 })}</td></tr></table></td>
${e.badge?.trim() ? `<td align="right" valign="middle"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${T.accent}" style="${FONT}background:${T.accent};color:${T.onAccent};font-size:11px;font-weight:bold;letter-spacing:1px;padding:6px 12px;border-radius:12px;white-space:nowrap">${escapeHtml(e.badge.trim().toUpperCase())}</td></tr></table></td>` : ""}
</tr></table></td></tr>
<tr><td bgcolor="${T.card}" style="background:${T.card};padding:26px 0 8px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${e.heading?.trim() ? row(escapeHtml(e.heading.trim()), `${FONT}font-size:21px;line-height:1.35;font-weight:bold;color:${T.primary};padding:0 28px 14px 28px`) : ""}
${row(formatEmailText(e.text), `${FONT}font-size:15px;line-height:1.6;color:${T.text};padding:0 28px 6px 28px`)}
${highlights.length ? row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${T.tint}" style="background:${T.tint};border:1px solid ${T.tintBorder};border-radius:8px">${highlights.map((h, i) => {
    const line = i ? `border-top:1px solid ${T.tintBorder};` : "";
    return `<tr><td valign="top" width="42%" style="${FONT}${line}font-size:13px;line-height:1.5;color:${T.muted};padding:10px 8px 10px 16px">${escapeHtml(h.label)}</td><td valign="top" align="right" dir="auto" style="${FONT}${line}font-size:${h.accent ? 17 : 14}px;line-height:1.5;font-weight:bold;color:${h.accent ? T.accent : T.text};padding:10px 16px 10px 8px;word-break:break-word">${escapeHtml(h.value.trim())}</td></tr>`;
  }).join("")}</table>`) : ""}
${ctaUrl && e.cta!.label.trim() ? row(`<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="${T.accent}" style="background:${T.accent};border-radius:8px"><a href="${escapeHtml(ctaUrl)}" style="${FONT}display:inline-block;padding:13px 28px;font-size:15px;font-weight:bold;color:${T.onAccent};text-decoration:none">${escapeHtml(e.cta!.label.trim())}</a></td></tr></table>`) : ""}
${e.attachmentNote?.trim() ? row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#F8FAFC" style="${FONT}background:#F8FAFC;border-left:3px solid ${T.primary};font-size:13px;line-height:1.5;color:${T.muted};padding:10px 14px;word-break:break-word">${escapeHtml(e.attachmentNote.trim())}</td></tr></table>`) : ""}
${e.footerNote?.trim() ? row(escapeHtml(e.footerNote.trim()), `${FONT}font-size:13px;color:${T.muted};padding:0 28px 18px 28px`) : ""}
</table></td></tr>
<tr><td align="center" bgcolor="${T.footer}" style="${FONT}background:${T.footer};border-radius:0 0 10px 10px;font-size:12px;line-height:1.8;color:${T.footerText};padding:20px 24px"><strong style="font-size:14px;color:#FFFFFF">${escapeHtml(e.brand.name)}</strong>${contact.length ? `<br>${contact.join(" &nbsp;|&nbsp; ")}` : ""}${e.brand.address?.trim() ? `<br>${escapeHtml(e.brand.address.trim()).replace(/\r?\n/g, ", ")}` : ""}${e.brand.hours?.trim() ? `<br>${escapeHtml(e.brand.hours.trim())}` : ""}</td></tr>
</table></td></tr></table>`, T.page);
}

/** Badge and title for a message template key; unknown keys simply get none. */
const KINDS: [RegExp, string, string?][] = [
  [/^payment_receipt$/, "Receipt", "Payment received"],
  [/^invoice_issued$/, "Invoice", "Your invoice"],
  [/^refund_processed$/, "Refund", "Refund processed"],
  [/^payment_reminder$/, "Reminder", "Payment reminder"],
  [/^tp_expiry_reminder$/, "Reminder", "Your treatment plan"],
  [/^tp_/, "Treatment plan", "Your treatment plan"],
  [/^pre_visit_/, "Visit", "Your hospital visit"],
  [/^welcome/, "Welcome", "Thank you for contacting us"],
  [/^(requested_message|ask_)/, "Follow-up"],
  [/^(in_treatment|post_discharge)_checkin$/, "Care"],
  [/^(feedback_request|review_invite)$/, "Feedback", "How was your experience?"],
  [/^patient_advisory$/, "Advisory"],
  // Purposes of the templates staff send themselves.
  [/^QUOTE$/, "Quotation"], [/^WELCOME$/, "Welcome"], [/^(FOLLOW_UP|RE_ENGAGEMENT)$/, "Follow-up"], [/^TRAVEL$/, "Travel"], [/^REPORT_REQUEST$/, "Reports"], [/^POST_TREATMENT$/, "Care"],
];

const ROWS: [string, string][] = [
  ["receiptNo", "Receipt no."], ["invoiceNo", "Invoice no."], ["refundReference", "Refund reference"], ["refundMode", "Refunded by"],
  ["hospital", "Hospital"], ["city", "City"], ["arrivalDate", "Visit date"], ["coordinatorName", "Coordinator"], ["coordinatorPhone", "Coordinator phone"],
  ["planExpiry", "Valid until"], ["dueDate", "Due date"],
];
/** Words used in the text when a detail is not known yet. */
const STAND_IN = /^(the hospital|this number|our patient care team|shared by our accounts team)$/;
const BUTTONS: [string, string][] = [["feedbackLink", "Give your feedback"], ["reviewLink", "Write a review"], ["planLink", "View treatment plan"]];

/** The extras of an automated email, from its template key and the values used in its text. */
export function emailBlocksFor(key: string, vars: Record<string, string | null | undefined> = {}, about: { leadCode?: string; treatment?: string | null; english?: boolean } = {}): EmailBlocks {
  const kind = KINDS.find(([re]) => re.test(key));
  const has = (k: string) => (vars[k] && !STAND_IN.test(vars[k]!) ? vars[k]!.trim() : null) || null;
  // Check-ins during and after the stay also carry the visit's details, which are old news to the patient.
  const highlights: NonNullable<EmailBlocks["highlights"]> = ROWS.filter(([k]) => has(k) && !/_checkin$/.test(key)).map(([k, label]) => ({ label, value: has(k)! }));
  const money = (k: string) => `${has("currency") ?? ""} ${has(k)}`.trim();
  if (has("amount")) highlights.push({ label: "Amount", value: money("amount"), accent: !(key === "payment_reminder" && has("balance")) });
  if (has("balance")) highlights.push({ label: "Balance", value: money("balance"), accent: key === "payment_reminder" });
  if (highlights.length) {
    if (about.treatment) highlights.unshift({ label: "Treatment", value: about.treatment });
    if (about.leadCode) highlights.unshift({ label: "Enquiry no.", value: about.leadCode });
  }
  // Review invitations can carry several links in one value: those stay in the text.
  const button = BUTTONS.find(([k]) => webUrl(vars[k]));
  return {
    ...(kind ? { badge: kind[1] } : {}),
    // The title is in English, so it only goes on top of an English text.
    ...(kind?.[2] && about.english !== false ? { heading: kind[2] } : {}),
    ...(highlights.length ? { highlights } : {}),
    ...(button ? { cta: { label: button[1], url: vars[button[0]]!.trim() } } : {}),
  };
}
