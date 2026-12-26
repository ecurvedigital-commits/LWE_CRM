import { simpleParser, type AddressObject } from "mailparser";
import { BRAND_LOGO_NAME } from "./types.js";

export type EmailAddress = { name: string; address: string };
export interface EmailContent {
  /** The email's own HTML with embedded pictures inlined; null for plain-text email. Untrusted: shown only in a sandboxed frame. */
  html: string | null;
  subject: string | null;
  from: EmailAddress | null;
  to: EmailAddress[];
  cc: EmailAddress[];
  attachments: { name: string; mimeType: string; size: number }[];
}

const addresses = (a?: AddressObject | AddressObject[]): EmailAddress[] =>
  ([] as AddressObject[]).concat(a ?? []).flatMap((o) => o.value).flatMap((v) => (v.group?.length ? v.group : [v])).filter((v) => v.address).map((v) => ({ name: v.name || "", address: v.address! }));

async function parse(source: Buffer) {
  const mail = await simpleParser(source, { skipTextToHtml: true, skipHtmlToText: true });
  // Pictures used inside the text (logos, signatures) are already part of the HTML.
  const files = mail.attachments.filter((a) => a.filename !== BRAND_LOGO_NAME && !(a.related || (a.cid && typeof mail.html === "string" && a.contentDisposition === "inline")));
  return { mail, files };
}

/** Reads a complete RFC 822 message. */
export async function parseEmailSource(source: Buffer): Promise<EmailContent> {
  const { mail, files } = await parse(source);
  return {
    html: typeof mail.html === "string" && mail.html.trim() ? mail.html : null,
    subject: mail.subject ?? null,
    from: addresses(mail.from)[0] ?? null,
    to: addresses(mail.to),
    cc: addresses(mail.cc),
    attachments: files.map((f, i) => ({ name: f.filename ?? `attachment-${i + 1}`, mimeType: f.contentType, size: f.size })),
  };
}

export async function emailAttachment(source: Buffer, index: number) {
  const f = (await parse(source)).files[index];
  return f ? { name: f.filename ?? `attachment-${index + 1}`, mimeType: f.contentType, bytes: f.content } : null;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** HTML copy of a typed message, looking like one written in Gmail: line breaks, *bold* and clickable links. */
export function textToEmailHtml(text: string) {
  const re = /(https?:\/\/[^\s<>]*[^\s<>.,!?;:)\]'"])|(?<![\p{L}\p{N}*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\p{L}\p{N}*])/gu;
  let html = "";
  let last = 0;
  for (const m of text.matchAll(re)) {
    html += escapeHtml(text.slice(last, m.index));
    html += m[1] ? `<a href="${escapeHtml(m[1])}">${escapeHtml(m[1])}</a>` : `<b>${escapeHtml(m[2])}</b>`;
    last = m.index + m[0].length;
  }
  html += escapeHtml(text.slice(last));
  return `<div dir="auto" style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">${html.replace(/\r?\n/g, "<br>")}</div>`;
}
