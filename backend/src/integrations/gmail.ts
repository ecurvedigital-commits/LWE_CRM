import { providerFetch } from "./http.js";
import type { ChannelAdapter, Credentials, InboundMessage } from "./types.js";

async function accessToken(c: Credentials) {
  const r = await providerFetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken, grant_type: "refresh_token" }),
  }, { retries: 1 });
  return r.access_token as string;
}

const gapi = (path: string, token: string, init: RequestInit = {}) =>
  providerFetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });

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

function parseFrom(from = "") {
  const m = from.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>/);
  return m ? { name: m[1].trim() || m[2], email: m[2].trim().toLowerCase() } : { name: from, email: from.trim().toLowerCase() };
}

/** Pulls messages added since `startHistoryId` (Gmail push notifications only carry a history id). */
export async function fetchGmailHistory(c: Credentials, startHistoryId: string): Promise<{ messages: InboundMessage[]; latestHistoryId: string }> {
  const token = await accessToken(c);
  const hist = await gapi(`history?startHistoryId=${encodeURIComponent(startHistoryId)}&historyTypes=messageAdded&labelId=INBOX`, token);
  const ids = new Set<string>();
  for (const h of hist.history ?? []) for (const m of h.messagesAdded ?? []) ids.add(m.message.id);
  const messages: InboundMessage[] = [];
  for (const id of ids) {
    const msg = await gapi(`messages/${id}?format=full`, token);
    const from = parseFrom(header(msg, "From"));
    if (c.address && from.email === c.address.toLowerCase()) continue; // our own sent mail
    messages.push({
      channel: "GMAIL",
      externalEventId: msg.id,
      threadId: msg.threadId,
      contactName: from.name,
      contactHandle: from.email,
      email: from.email,
      subject: header(msg, "Subject"),
      body: (textBody(msg.payload) || msg.snippet || "").trim().slice(0, 20000),
      kind: "EMAIL",
      timestamp: msg.internalDate ? new Date(Number(msg.internalDate)) : new Date(),
    });
  }
  return { messages, latestHistoryId: String(hist.historyId ?? startHistoryId) };
}

export const gmailAdapter: ChannelAdapter = {
  channel: "GMAIL",
  label: "Gmail API",
  webhookPath: "/api/webhooks/gmail",
  docsUrl: "https://developers.google.com/gmail/api/guides/push",
  credentialFields: [
    { key: "address", label: "Shared inbox address", secret: false, envVar: "GMAIL_ADDRESS", optional: true },
    { key: "clientId", label: "OAuth client ID", secret: false, envVar: "GMAIL_CLIENT_ID" },
    { key: "clientSecret", label: "OAuth client secret", secret: true, envVar: "GMAIL_CLIENT_SECRET" },
    { key: "refreshToken", label: "OAuth refresh token (gmail.modify scope)", secret: true, envVar: "GMAIL_REFRESH_TOKEN" },
    { key: "pubsubToken", label: "Pub/Sub push verify token (any text, added to the push URL)", secret: true, envVar: "GMAIL_PUBSUB_VERIFY_TOKEN", optional: true },
  ],
  async verify(c) {
    if (!c.clientId || !c.clientSecret || !c.refreshToken) return { ok: false, error: "Client ID, client secret and refresh token are required" };
    try {
      const token = await accessToken(c);
      const profile = await gapi("profile", token);
      return { ok: true, accountId: profile.emailAddress, displayName: profile.emailAddress };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  },
  async send(c, to, body) {
    const token = await accessToken(c);
    if (!to.contactHandle) throw new Error("Recipient email is unknown");
    const subject = to.subject ? (to.subject.startsWith("Re:") ? to.subject : `Re: ${to.subject}`) : "LWE Medical Tourism";
    const mime = [`To: ${to.contactHandle}`, `Subject: ${subject}`, "Content-Type: text/plain; charset=UTF-8", "", body].join("\r\n");
    const r = await gapi("messages/send", token, { method: "POST", body: JSON.stringify({ raw: Buffer.from(mime).toString("base64url"), ...(to.threadId.startsWith("new:") ? {} : { threadId: to.threadId }) }) });
    return { externalId: r.id };
  },
};
