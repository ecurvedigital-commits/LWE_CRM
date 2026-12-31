import nodemailer from "nodemailer";
import { providerFetch } from "./http.js";
import { AUTO_SUBMITTED_HEADER, BRAND_LOGO_NAME, type ChannelAdapter, type Credentials, type InboundMessage, type OutboundAttachment } from "./types.js";
import { automatedReason, formVisitor } from "./email-filter.js";
import { parseFormLeadEmail, type FormLead } from "./form-lead-email.js";
import { textToEmailHtml } from "./email-content.js";
import { fetchImapSource, latestMessageIdInThread, sendSmtp, usesAppPassword, verifyImapSmtp } from "./email-imap.js";

async function accessToken(c: Credentials) {
  if (!c.clientId || !c.clientSecret || !c.refreshToken) throw new Error("Connect Gmail with OAuth before verifying or sending");
  const r = await providerFetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken, grant_type: "refresh_token" }),
  }, { retries: 1 });
  return r.access_token as string;
}

const gapi = (path: string, token: string, init: RequestInit = {}, opts: { retries?: number; timeoutMs?: number } = {}) =>
  providerFetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) } }, opts);

const header = (msg: any, name: string) => msg.payload?.headers?.find((h: any) => h.name.toLowerCase() === name.toLowerCase())?.value as string | undefined;

function textBody(part: any): string {
  if (!part) return "";
  if (part.mimeType === "text/plain" && part.body?.data) return Buffer.from(part.body.data, "base64url").toString("utf8");
  for (const p of part.parts ?? []) {
    const t = textBody(p);
    if (t) return t;
  }
  return "";
}

function attachments(part: any, messageId: string): NonNullable<InboundMessage["attachments"]> {
  const found: NonNullable<InboundMessage["attachments"]> = [];
  if (part?.body?.attachmentId && part.filename && part.filename !== BRAND_LOGO_NAME) {
    found.push({
      name: part.filename,
      mimeType: part.mimeType,
      providerMediaId: part.body.attachmentId,
      providerMessageId: messageId,
    });
  }
  for (const child of part?.parts ?? []) found.push(...attachments(child, messageId));
  return found;
}

function safeFilename(filename: string) {
  return filename.replace(/[\x00-\x1f\x7f"\\/]/g, "_").slice(0, 180) || "attachment";
}

function safeHeaderValue(value: string, label: string) {
  if (/[\x00-\x1f\x7f]/.test(value)) throw new Error(`Email ${label} contains invalid header characters`);
  return value;
}

function parseFrom(from = "") {
  const m = from.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>/);
  return m ? { name: m[1].trim() || m[2], email: m[2].trim().toLowerCase() } : { name: from, email: from.trim().toLowerCase() };
}

/** Pulls messages added since `startHistoryId` (Gmail push notifications only carry a history id). */
function htmlText(part: any): string {
  if (!part) return "";
  if (part.mimeType === "text/html" && part.body?.data) {
    return Buffer.from(part.body.data, "base64url").toString("utf8")
      .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n").replace(/<\/t[dh]>/gi, "\t").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\n{3,}/g, "\n\n");
  }
  for (const p of part.parts ?? []) {
    const t = htmlText(p);
    if (t) return t;
  }
  return "";
}

export async function fetchGmailHistory(c: Credentials, startHistoryId: string): Promise<{ messages: InboundMessage[]; formLeads: FormLead[]; latestHistoryId: string }> {
  const token = await accessToken(c);
  const hist = await gapi(`history?startHistoryId=${encodeURIComponent(startHistoryId)}&historyTypes=messageAdded&labelId=INBOX`, token);
  const ids = new Set<string>();
  for (const h of hist.history ?? []) for (const m of h.messagesAdded ?? []) ids.add(m.message.id);
  const messages: InboundMessage[] = [];
  const formLeads: FormLead[] = [];
  for (const id of ids) {
    const msg = await gapi(`messages/${id}?format=full`, token);
    const from = parseFrom(header(msg, "From"));
    const subject = header(msg, "Subject");
    const text = (textBody(msg.payload) || htmlText(msg.payload) || msg.snippet || "").trim();
    // Website-form submissions (often sent from the inbox to itself) become website leads.
    const reply = header(msg, "Reply-To") ? parseFrom(header(msg, "Reply-To")) : null;
    const bulk = !!header(msg, "List-Unsubscribe");
    const formLead = parseFormLeadEmail({ subject, text, messageId: header(msg, "Message-ID") || msg.id, replyTo: reply?.email || undefined, ownAddress: c.address || "", fromEmail: from.email, bulk });
    if (formLead) {
      formLeads.push({ ...formLead, source: { subject, body: text.slice(0, 20000), timestamp: msg.internalDate ? new Date(Number(msg.internalDate)) : new Date() } });
      continue;
    }
    const visitor = formVisitor({ fromEmail: from.email, replyTo: reply, ownAddress: c.address || "", bulk });
    if (visitor) Object.assign(from, visitor);
    if (c.address && from.email === c.address.toLowerCase()) continue; // our own sent mail
    // Only people writing to the team: notifications, newsletters, receipts and auto-replies are skipped.
    if (!visitor && automatedReason({ fromEmail: from.email, fromName: from.name, subject, body: text, labels: msg.labelIds, header: (n) => header(msg, n) })) continue;
    messages.push({
      channel: "GMAIL",
      externalEventId: msg.id,
      threadId: msg.threadId,
      contactName: from.name,
      contactHandle: from.email,
      email: from.email,
      subject,
      body: text.slice(0, 20000),
      kind: "EMAIL",
      attachments: attachments(msg.payload, msg.id),
      timestamp: msg.internalDate ? new Date(Number(msg.internalDate)) : new Date(),
    });
  }
  return { messages, formLeads, latestHistoryId: String(hist.historyId ?? startHistoryId) };
}

/** The complete original message (either connection type); null when it is no longer in the mailbox. */
export async function fetchEmailSource(c: Credentials, id: string): Promise<Buffer | null> {
  if (usesAppPassword(c)) return fetchImapSource(c, id);
  const token = await accessToken(c);
  let gmailId: string | undefined = id;
  if (!/^[0-9a-f]+$/i.test(id)) {
    const found = await gapi(`messages?q=${encodeURIComponent(`rfc822msgid:${id.replace(/^<|>$/g, "")}`)}`, token);
    gmailId = found.messages?.[0]?.id;
  }
  if (!gmailId) return null;
  const msg = await gapi(`messages/${encodeURIComponent(gmailId)}?format=raw`, token);
  return typeof msg.raw === "string" ? Buffer.from(msg.raw, "base64url") : null;
}

export async function fetchGmailAttachment(c: Credentials, messageId: string, attachmentId: string) {
  const token = await accessToken(c);
  const data = await gapi(`messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`, token);
  if (typeof data.data !== "string") throw new Error("Gmail attachment data is unavailable");
  return Buffer.from(data.data, "base64url");
}

/** Current mailbox history id: the starting point for polling new mail. */
export async function gmailCurrentHistoryId(c: Credentials) {
  const token = await accessToken(c);
  const profile = await gapi("profile", token);
  return String(profile.historyId);
}

export async function startGmailWatch(c: Credentials) {
  if (!c.pubsubTopic) return null;
  const token = await accessToken(c);
  const response = await gapi("watch", token, {
    method: "POST",
    body: JSON.stringify({ topicName: c.pubsubTopic, labelIds: ["INBOX"], labelFilterBehavior: "include" }),
  });
  return { historyId: String(response.historyId), expiration: String(response.expiration) };
}

export async function stopGmailWatch(c: Credentials) {
  const token = await accessToken(c);
  await gapi("stop", token, { method: "POST" });
}

export const gmailAdapter: ChannelAdapter = {
  channel: "GMAIL",
  label: "Gmail / Email",
  webhookPath: "/api/webhooks/gmail",
  docsUrl: "https://support.google.com/accounts/answer/185833",
  credentialFields: [
    { key: "address", label: "Shared inbox address", secret: false, envVar: "GMAIL_ADDRESS", optional: true },
    {
      key: "appPassword", label: "App password (IMAP/SMTP – simplest)", secret: true, envVar: "GMAIL_APP_PASSWORD", optional: true,
      help: "Google Account → Security → 2-Step Verification on → App passwords. Paste the 16-letter password here. With this set, the OAuth fields below are not needed.",
    },
    { key: "imapHost", label: "IMAP server", secret: false, envVar: "GMAIL_IMAP_HOST", optional: true, help: "Leave blank for Gmail (imap.gmail.com)." },
    { key: "smtpHost", label: "SMTP server", secret: false, envVar: "GMAIL_SMTP_HOST", optional: true, help: "Leave blank for Gmail (smtp.gmail.com)." },
    { key: "clientId", label: "OAuth client ID", secret: false, envVar: "GMAIL_CLIENT_ID", optional: true },
    { key: "clientSecret", label: "OAuth client secret", secret: true, envVar: "GMAIL_CLIENT_SECRET", optional: true },
    { key: "refreshToken", label: "OAuth refresh token", secret: true, envVar: "GMAIL_REFRESH_TOKEN", optional: true },
    { key: "pubsubTopic", label: "Google Cloud Pub/Sub topic", secret: false, envVar: "GMAIL_PUBSUB_TOPIC", optional: true },
    { key: "pubsubServiceAccountEmail", label: "Pub/Sub push service account email", secret: false, envVar: "GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL", optional: true },
  ],
  isComplete: (c) => (c.appPassword ? !!c.address : !!c.clientId && !!c.clientSecret),
  async verify(c) {
    if (usesAppPassword(c)) {
      try {
        const address = await verifyImapSmtp(c);
        return { ok: true, accountId: address, displayName: address };
      } catch (e) {
        const msg = (e as Error & { authenticationFailed?: boolean; responseText?: string }).authenticationFailed || /auth|credentials|535/i.test((e as Error).message)
          ? "Login failed: check the address and the App password (2-Step Verification must be on)."
          : (e as Error).message;
        return { ok: false, error: msg };
      }
    }
    if (!c.clientId || !c.clientSecret || !c.refreshToken) return { ok: false, error: "Set your OAuth client ID and secret, then use Connect Gmail to authorize access" };
    try {
      const token = await accessToken(c);
      const profile = await gapi("profile", token);
      return { ok: true, accountId: profile.emailAddress, displayName: profile.emailAddress };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  },
  async send(c, to, body, files?: OutboundAttachment[]) {
    if (usesAppPassword(c)) {
      let replyTo: string | undefined;
      if (to.threadId && !to.threadId.startsWith("new:")) {
        replyTo = /^<.*>$/.test(to.threadId) ? to.threadId : await latestMessageIdInThread(c, to.threadId).catch(() => undefined);
      }
      return sendSmtp(c, to, body, files, replyTo);
    }
    const token = await accessToken(c);
    if (!to.contactHandle) throw new Error("Recipient email is unknown");
    const fresh = to.exactSubject || to.threadId.startsWith("new:");
    const subject = to.subject ? (fresh || /^re:/i.test(to.subject) ? to.subject : `Re: ${to.subject}`) : "LWE Medical Tourism";
    const recipient = safeHeaderValue(to.contactHandle, "recipient");
    const safeSubject = safeHeaderValue(subject, "subject");
    if ((files ?? []).reduce((total, file) => total + file.size, 0) > 18 * 1024 * 1024) throw new Error("Gmail attachments must total 18 MB or less");
    let inReplyTo: string | undefined;
    if (to.threadId && !to.threadId.startsWith("new:")) {
      const thread = await gapi(`threads/${encodeURIComponent(to.threadId)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=Subject`, token);
      const latest = [...(thread.messages ?? [])].reverse().find((message: any) => header(message, "Message-ID"));
      inReplyTo = latest && header(latest, "Message-ID");
    }
    // Plain text and an HTML copy, so it reads like an email written in Gmail.
    const { message } = await nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "windows" }).sendMail({
      ...(c.address ? { from: c.address } : {}), to: recipient, subject: safeSubject, text: body, html: to.html ?? textToEmailHtml(body),
      ...(inReplyTo ? { inReplyTo, references: [inReplyTo] } : {}),
      ...(to.autoSubmitted ? { headers: AUTO_SUBMITTED_HEADER } : {}),
      attachments: [
        ...(files ?? []).map((f) => ({ filename: safeFilename(f.name), path: f.path, contentType: f.mimeType })),
        ...(to.inlineImages ?? []).map((i) => ({ filename: i.filename, content: i.content, cid: i.cid, contentType: i.contentType, contentDisposition: "inline" as const })),
      ],
    });
    const r = await gapi("messages/send", token, { method: "POST", body: JSON.stringify({ raw: (message as Buffer).toString("base64url"), ...(to.threadId.startsWith("new:") ? {} : { threadId: to.threadId }) }) }, { retries: 0 });
    return { externalId: r.id };
  },
};
