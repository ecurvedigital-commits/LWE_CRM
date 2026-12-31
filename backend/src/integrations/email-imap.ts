import { ImapFlow, type FetchMessageObject } from "imapflow";
import { simpleParser, type AddressObject } from "mailparser";
import nodemailer from "nodemailer";
import { AUTO_SUBMITTED_HEADER, BRAND_LOGO_NAME, type Credentials, type InboundMessage, type OutboundAttachment, type OutboundTarget } from "./types.js";
import { textToEmailHtml } from "./email-content.js";
import { automatedReason, formVisitor, isStaffMailSubject } from "./email-filter.js";
import { parseFormLeadEmail, type FormLead } from "./form-lead-email.js";

/**
 * Email over IMAP (read) + SMTP (send) with an app password: the simple alternative to Gmail OAuth.
 * Works with Gmail (App Password, 2-Step Verification on) and other providers by changing the hosts.
 * Thread ids use Gmail's X-GM-THRID (hex, the same id the Gmail API uses) when available, otherwise the
 * root Message-ID of the conversation. Message ids are the RFC Message-ID, so a message is stored once.
 */
export const usesAppPassword = (c: Credentials) => !!c.appPassword;

const imapHost = (c: Credentials) => c.imapHost || "imap.gmail.com";
const smtpHost = (c: Credentials) => c.smtpHost || "smtp.gmail.com";
const isGmailHost = (c: Credentials) => /(^|\.)gmail\.com$|googlemail\.com$/i.test(imapHost(c));
const password = (c: Credentials) => String(c.appPassword ?? "").replace(/\s+/g, ""); // Google shows it in groups of 4

function requireAccount(c: Credentials) {
  if (!c.address || !c.appPassword) throw new Error("Set the inbox address and app password");
}

function imapClient(c: Credentials) {
  requireAccount(c);
  return new ImapFlow({
    host: imapHost(c), port: 993, secure: true,
    auth: { user: c.address!, pass: password(c) },
    logger: false, emitLogs: false, socketTimeout: 60_000,
  });
}

function smtpTransport(c: Credentials) {
  requireAccount(c);
  return nodemailer.createTransport({ host: smtpHost(c), port: 465, secure: true, auth: { user: c.address!, pass: password(c) } });
}

async function withImap<T>(c: Credentials, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
  const client = imapClient(c);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

const hex = (v: unknown) => {
  try { return v ? BigInt(String(v)).toString(16) : undefined; } catch { return undefined; }
};
const firstAddress = (a?: AddressObject | AddressObject[]) => (Array.isArray(a) ? a[0] : a)?.value?.[0];

type Parsed = Awaited<ReturnType<typeof simpleParser>>;

const textOf = (parsed: Parsed) =>
  (parsed.text || (typeof parsed.html === "string" ? parsed.html.replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n").replace(/<\/t[dh]>/gi, "\t").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ") : "") || "")
    .replace(/\n{3,}/g, "\n\n").trim();

/**
 * Reads one fetched IMAP message: a website-form submission (subject "[New Lead] …") becomes a lead, anything
 * else a CRM message. Both are null for mail that should not appear.
 */
async function readMessage(c: Credentials, msg: FetchMessageObject, historical: boolean, labels: string[] = []): Promise<{ inbound: InboundMessage | null; formLead: FormLead | null }> {
  if (!msg.source) return { inbound: null, formLead: null };
  const parsed = await simpleParser(msg.source, { skipHtmlToText: false, skipTextToHtml: true, skipImageLinks: true });
  const messageId = parsed.messageId || (msg.emailId ? `gm-${hex(msg.emailId)}` : `uid-${msg.uid}`);
  const text = textOf(parsed);
  const formLead = parseFormLeadEmail({ subject: parsed.subject, text, messageId, replyTo: firstAddress(parsed.replyTo)?.address, ownAddress: c.address!, fromEmail: firstAddress(parsed.from)?.address, bulk: !!headerOf(parsed, "list-unsubscribe") });
  if (formLead) return { inbound: null, formLead: { ...formLead, source: { subject: parsed.subject, body: text.slice(0, 20000), timestamp: parsed.date ?? msg.internalDate ?? new Date() } } };
  return { inbound: toInbound(c, parsed, msg, historical, labels), formLead: null };
}

/** One header as text. mailparser groups every List-* header under "list". */
function headerOf(parsed: Parsed, name: string) {
  const v = parsed.headers.get(name) ?? (name.startsWith("list-") ? (parsed.headers.get("list") as unknown as Record<string, unknown> | undefined)?.[name.slice(5)] : undefined);
  return v == null ? undefined : typeof v === "string" ? v : JSON.stringify(v);
}

/** Converts one parsed message into a CRM message; null for mail that should not appear. */
function toInbound(c: Credentials, parsed: Parsed, msg: FetchMessageObject, historical: boolean, labels: string[]): InboundMessage | null {
  const me = c.address!.toLowerCase();
  const from = firstAddress(parsed.from);
  const fromEmail = from?.address?.toLowerCase();
  if (!fromEmail || (fromEmail === me && isStaffMailSubject(parsed.subject))) return null;
  const reply = firstAddress(parsed.replyTo);
  const toMe = [parsed.to].flat().some((a) => a?.value?.some((v) => v.address?.toLowerCase() === me));
  const visitor = fromEmail !== me || toMe
    ? formVisitor({ fromEmail, replyTo: reply ? { name: reply.name, email: reply.address } : null, ownAddress: me, bulk: !!headerOf(parsed, "list-unsubscribe") })
    : null;
  const outbound = !visitor && fromEmail === me;
  const other = visitor ? { address: visitor.email, name: visitor.name } : outbound ? firstAddress(parsed.to) : from;
  const otherEmail = other?.address?.toLowerCase();
  if (!otherEmail || otherEmail === me) return null;
  // Only people writing to the team: notifications, newsletters, receipts and auto-replies never reach the CRM.
  if (visitor) { /* a website form: the visitor is a person */ }
  else if (outbound ? automatedReason({ fromEmail: otherEmail }) : automatedReason({
    fromEmail: otherEmail, fromName: other?.name, subject: parsed.subject, body: textOf(parsed),
    header: (n) => headerOf(parsed, n), labels,
  })) return null;

  const messageId = parsed.messageId || (msg.emailId ? `gm-${hex(msg.emailId)}` : `uid-${msg.uid}`);
  const references = ([] as string[]).concat(parsed.references ?? []);
  const threadId = hex(msg.threadId) ?? references[0] ?? parsed.inReplyTo ?? messageId;
  const attachments = (parsed.attachments ?? []).filter((a) => a.contentDisposition !== "inline" && a.filename !== BRAND_LOGO_NAME).map((a) => ({ name: a.filename ?? "attachment", mimeType: a.contentType }));
  const body = textOf(parsed).slice(0, 20000);
  return {
    channel: "GMAIL",
    direction: outbound ? "OUTBOUND" : "INBOUND",
    externalEventId: messageId,
    threadId,
    contactName: other?.name || otherEmail,
    contactHandle: otherEmail,
    email: otherEmail,
    subject: parsed.subject,
    body: body || (attachments.length ? `[${attachments[0].name}]` : "(no text)"),
    kind: "EMAIL",
    attachments: attachments.length ? attachments : undefined,
    timestamp: parsed.date ?? (msg.internalDate ? new Date(msg.internalDate) : new Date()),
    ...(historical ? { historical: true } : {}),
  };
}

/** Gmail tabs where company mail is advertising; people writing from their own mailbox are still kept. */
const PROMO = "{category:promotions category:social}";
const FETCH = { uid: true, source: { maxLength: 400_000 }, internalDate: true, threadId: true, emailId: true } as const;

export async function verifyImapSmtp(c: Credentials) {
  await withImap(c, async (client) => { await client.mailboxOpen("INBOX", { readOnly: true }); });
  await smtpTransport(c).verify();
  return c.address!;
}

export interface ImapCursor { uidValidity?: string; lastUid?: number }

/**
 * New INBOX mail since the cursor, from every Gmail tab; the filter decides what is genuine. A missing or stale cursor is set to
 * the current end of the mailbox without importing anything.
 */
export async function pollImapInbox(c: Credentials, cursor: ImapCursor): Promise<{ messages: InboundMessage[]; formLeads: FormLead[]; cursor: ImapCursor }> {
  return withImap(c, async (client) => {
    const box = await client.mailboxOpen("INBOX", { readOnly: true });
    const uidValidity = String(box.uidValidity);
    const end = Number(box.uidNext) - 1;
    if (!cursor.lastUid || cursor.uidValidity !== uidValidity) return { messages: [], formLeads: [], cursor: { uidValidity, lastUid: end } };
    if (end <= cursor.lastUid) return { messages: [], formLeads: [], cursor };
    const range = `${cursor.lastUid + 1}:*`;
    const uids = (await client.search({ uid: range }, { uid: true })) || [];
    const promo = new Set(isGmailHost(c) ? (await client.search({ uid: range, gmailraw: PROMO }, { uid: true })) || [] : []);
    const messages: InboundMessage[] = [];
    const formLeads: FormLead[] = [];
    const wanted = uids.filter((u) => u > cursor.lastUid!);
    if (wanted.length) {
      for await (const msg of client.fetch(wanted.join(","), FETCH, { uid: true })) {
        const { inbound, formLead } = await readMessage(c, msg, false, promo.has(msg.uid) ? ["CATEGORY_PROMOTIONS"] : []);
        if (formLead) formLeads.push(formLead);
        else if (inbound && inbound.direction === "INBOUND") messages.push(inbound);
      }
    }
    return { messages, formLeads, cursor: { uidValidity, lastUid: end } };
  });
}

/** Earlier conversations: genuine inbox mail (every Gmail tab) and sent mail from the last `days` days (Gmail), oldest first. */
export async function fetchImapHistory(c: Credentials, days = 90, limit = 5000, onMessage: (m: InboundMessage) => Promise<void>, onFormLead?: (l: FormLead) => Promise<void>) {
  return withImap(c, async (client) => {
    let mailbox = "INBOX";
    let query: Parameters<ImapFlow["search"]>[0] = { since: new Date(Date.now() - days * 86_400_000) };
    if (isGmailHost(c)) {
      const all = (await client.list()).find((b) => b.specialUse === "\\All");
      if (all) mailbox = all.path;
      query = { gmailraw: `newer_than:${days}d (in:inbox OR in:sent) -in:chats` };
    }
    await client.mailboxOpen(mailbox, { readOnly: true });
    const uids = ((await client.search(query, { uid: true })) || []).slice(-limit);
    const promo = new Set(isGmailHost(c) ? (await client.search({ gmailraw: `newer_than:${days}d ${PROMO}` }, { uid: true })) || [] : []);
    let seen = 0;
    for (let i = 0; i < uids.length; i += 100) {
      for await (const msg of client.fetch(uids.slice(i, i + 100).join(","), FETCH, { uid: true })) {
        seen++;
        const { inbound, formLead } = await readMessage(c, msg, true, promo.has(msg.uid) ? ["CATEGORY_PROMOTIONS"] : []);
        if (formLead) await onFormLead?.(formLead);
        else if (inbound) await onMessage(inbound);
      }
    }
    return { seen, total: uids.length };
  });
}

/** The complete original message by its stored id (Message-ID, or Gmail's own id); null when it is gone. */
export async function fetchImapSource(c: Credentials, id: string): Promise<Buffer | null> {
  return withImap(c, async (client) => {
    const boxes = await client.list();
    const all = isGmailHost(c) ? boxes.find((b) => b.specialUse === "\\All") : undefined;
    const sent = boxes.find((b) => b.specialUse === "\\Sent");
    const gmailId = /^(?:gm-)?([0-9a-f]{8,20})$/i.exec(id)?.[1];
    if (gmailId && !isGmailHost(c)) return null;
    for (const box of all ? [all.path] : ["INBOX", ...(sent ? [sent.path] : [])]) {
      await client.mailboxOpen(box, { readOnly: true });
      const query = gmailId ? { emailId: BigInt(`0x${gmailId}`).toString() } : { header: { "message-id": id } };
      const uid = ((await client.search(query, { uid: true })) || []).at(-1);
      if (!uid) continue;
      const msg = await client.fetchOne(String(uid), { source: { maxLength: 40_000_000 } }, { uid: true });
      if (msg && msg.source) return msg.source;
    }
    return null;
  });
}

/** Replies in the same thread when the latest Message-ID of the conversation can be found. */
export async function sendSmtp(c: Credentials, to: OutboundTarget, body: string, files: OutboundAttachment[] = [], replyTo?: string) {
  if (!to.contactHandle) throw new Error("Recipient email is unknown");
  const fresh = to.exactSubject || to.threadId.startsWith("new:");
  const subject = to.subject ? (fresh || /^re:/i.test(to.subject) ? to.subject : `Re: ${to.subject}`) : "LWE Medical Tourism";
  const totalBytes = files.reduce((t, f) => t + f.size, 0);
  if (totalBytes > 18 * 1024 * 1024) throw new Error("Email attachments must total 18 MB or less");
  const info = await smtpTransport(c).sendMail({
    from: c.address!, to: to.contactHandle, subject, text: body, html: to.html ?? textToEmailHtml(body),
    ...(replyTo ? { inReplyTo: replyTo, references: [replyTo] } : {}),
    ...(to.autoSubmitted ? { headers: AUTO_SUBMITTED_HEADER } : {}),
    attachments: [
      ...files.map((f) => ({ filename: f.name, path: f.path, contentType: f.mimeType })),
      ...(to.inlineImages ?? []).map((i) => ({ filename: i.filename, content: i.content, cid: i.cid, contentType: i.contentType, contentDisposition: "inline" as const })),
    ],
  });
  return { externalId: info.messageId };
}

/** Latest Message-ID in a Gmail thread (X-GM-THRID in hex), used for In-Reply-To. */
export async function latestMessageIdInThread(c: Credentials, threadId: string) {
  if (!isGmailHost(c) || !/^[0-9a-f]+$/i.test(threadId)) return undefined;
  return withImap(c, async (client) => {
    const all = (await client.list()).find((b) => b.specialUse === "\\All");
    await client.mailboxOpen(all?.path ?? "INBOX", { readOnly: true });
    const uids = (await client.search({ threadId: BigInt(`0x${threadId}`).toString() }, { uid: true })) || [];
    const last = uids.at(-1);
    if (!last) return undefined;
    const msg = await client.fetchOne(String(last), { envelope: true }, { uid: true });
    return msg ? msg.envelope?.messageId : undefined;
  });
}
