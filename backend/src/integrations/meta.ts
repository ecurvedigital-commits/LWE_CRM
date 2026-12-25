import fs from "node:fs";
import { env } from "../config/env.js";
import { hmacSha256Hex, safeEqual } from "../utils/crypto.js";
import { providerFetch } from "./http.js";
import type { InboundLead, InboundMessage, OutboundAttachment, StatusUpdate } from "./types.js";

export const graphUrl = (path: string) => `https://graph.facebook.com/${env.META_GRAPH_VERSION}/${path.replace(/^\//, "")}`;

export const graphGet = (path: string, token: string) =>
  providerFetch(graphUrl(path), { headers: { Authorization: `Bearer ${token}` } });

export const graphPost = (path: string, token: string, body: unknown) =>
  providerFetch(graphUrl(path), { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }, { retries: 0 });

function metaMediaType(mimeType: string) {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType.startsWith("audio/")) return "audio";
  return "file";
}

/** Sends a Messenger or Instagram message with optional file attachments via Meta's multipart upload. */
export async function sendMetaMessages(
  path: string,
  token: string,
  recipientId: string,
  body: string,
  attachments?: OutboundAttachment[],
  extraBody: Record<string, unknown> = {},
) {
  let externalId: string | undefined;
  if (body.trim()) {
    const r = await graphPost(path, token, { ...extraBody, recipient: { id: recipientId }, message: { text: body } });
    externalId = r?.message_id;
  }
  for (const file of attachments ?? []) {
    if (file.url) {
      const r = await graphPost(path, token, { ...extraBody, recipient: { id: recipientId }, message: { attachment: { type: metaMediaType(file.mimeType), payload: { url: file.url } } } });
      externalId = r?.message_id ?? externalId;
      continue;
    }
    const bytes = await fs.promises.readFile(file.path);
    const form = new FormData();
    form.set("recipient", JSON.stringify({ id: recipientId }));
    form.set("message", JSON.stringify({ attachment: { type: metaMediaType(file.mimeType), payload: { is_reusable: true } } }));
    for (const [k, v] of Object.entries(extraBody)) form.set(k, typeof v === "string" ? v : JSON.stringify(v));
    form.set("filedata", new Blob([bytes], { type: file.mimeType }), file.name);
    const r = await providerFetch(graphUrl(path), { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form }, { retries: 0 });
    externalId = r?.message_id ?? externalId;
  }
  return { externalId: externalId ?? "" };
}

/** Validates Meta's X-Hub-Signature-256 header against the raw request body. */
export function verifyMetaSignature(rawBody: Buffer | undefined, header: string | undefined, appSecret: string | undefined) {
  if (!appSecret || !rawBody || !header?.startsWith("sha256=")) return false;
  return safeEqual(header.slice(7), hmacSha256Hex(appSecret, rawBody));
}

const digitsOnly = (v: unknown) => String(v ?? "").replace(/\D/g, "");

/** Body, kind and attachments of one WhatsApp message object (live, echo or history). */
function waContent(m: any): Pick<InboundMessage, "body" | "kind" | "attachments" | "noReply"> {
  let body = "";
  let noReply = false;
  let kind: InboundMessage["kind"] = "TEXT";
  const attachments: NonNullable<InboundMessage["attachments"]> = [];
  if (m.type === "text") body = m.text?.body ?? "";
  else if (m.type === "button") body = m.button?.text ?? "";
  else if (m.type === "interactive") body = m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? formReply(m.interactive?.nfm_reply) ?? "";
  else if (["image", "document", "audio", "video", "sticker"].includes(m.type)) {
    kind = "MEDIA";
    const media = m[m.type] ?? {};
    body = media.caption || `[${m.type}]`;
    attachments.push({ name: media.filename ?? `${m.type}`, mimeType: media.mime_type, providerMediaId: media.id });
  } else if (m.type === "location") {
    const l = m.location ?? {};
    body = ["📍 Location", l.name, l.address, l.latitude != null && l.longitude != null ? `https://maps.google.com/?q=${l.latitude},${l.longitude}` : ""].filter(Boolean).join("\n");
  } else if (m.type === "contacts") {
    body = (m.contacts ?? []).map((c: any) => {
      const details = [...(c.phones ?? []).map((p: any) => p.phone ?? p.wa_id), ...(c.emails ?? []).map((e: any) => e.email)].filter(Boolean).join(", ");
      return `👤 Contact: ${[c.name?.formatted_name ?? c.name?.first_name, details].filter(Boolean).join(" – ")}`;
    }).join("\n");
  } else if (m.type === "order") {
    const items = (m.order?.product_items ?? []).map((i: any) => `• ${i.quantity ?? 1} × ${i.product_retailer_id ?? "item"}`);
    body = ["🛒 Order", m.order?.text, ...items].filter(Boolean).join("\n");
  } else if (m.type === "reaction") {
    noReply = true;
    body = m.reaction?.emoji ? `Reacted ${m.reaction.emoji}` : "Removed a reaction";
  } else if (m.type === "edit" && m.edit?.message) {
    const edited = waContent(m.edit.message);
    return { ...edited, body: `✏️ Edited message: ${edited.body}` };
  } else if (m.type === "revoke") {
    noReply = true;
    body = "🚫 Deleted a message";
  } else if (m.type === "system") {
    noReply = true;
    body = m.system?.body ?? "";
  } else if (m.type === "request_welcome") {
    noReply = true;
    body = "Opened the chat";
  }
  // Meta sends no content for some types (polls, view-once media, events…): say so instead of hiding the message.
  if (!body.trim()) body = unsupportedText(m);
  return { body, kind, attachments: attachments.length ? attachments : undefined, ...(noReply ? { noReply } : {}) };
}

/** Bracketed like other placeholders, so a later history import can fill in the real text. */
function unsupportedText(m: any) {
  const type = String(m.unsupported?.type ?? (m.type && m.type !== "unsupported" ? m.type : "")).replace(/[^\w -]/g, "").replace(/_/g, " ").slice(0, 40);
  return `[Unsupported message${type && type !== "unknown" ? ` (${type})` : ""}: WhatsApp did not share its content. Open WhatsApp on the phone to see it.]`;
}

/** The answers of a submitted WhatsApp form (Flow), one per line. */
function formReply(reply: any): string | undefined {
  if (!reply) return undefined;
  try {
    const lines = Object.entries(JSON.parse(reply.response_json ?? "{}"))
      .filter(([k, v]) => k !== "flow_token" && v !== null && v !== "")
      .map(([k, v]) => `${k.replace(/_/g, " ")}: ${typeof v === "object" ? JSON.stringify(v) : v}`);
    if (lines.length) return lines.join("\n");
  } catch { /* not JSON: use the summary text */ }
  return reply.body;
}

function waMessage(m: any, customer: string, direction: "INBOUND" | "OUTBOUND", name?: string, historical = false): InboundMessage {
  const phone = `+${customer}`;
  return {
    channel: "WHATSAPP",
    direction,
    externalEventId: String(m.id),
    threadId: customer,
    contactName: name || phone,
    contactHandle: phone,
    phone,
    ...waContent(m),
    timestamp: m.timestamp ? new Date(Number(m.timestamp) * 1000) : new Date(),
    ...(historical ? { historical: true } : {}),
  };
}

export interface WhatsAppHistoryChunk {
  /** Stable id of this chunk for webhook dedupe. */
  key: string;
  phase?: number;
  progress?: number;
  messages: InboundMessage[];
  /** Set when the business declined to share chat history or Meta reported a sync error. */
  error?: string;
}

/** A contact saved in the phone's address book, shared by the WhatsApp Business app (`smb_app_state_sync`). */
export interface WhatsAppContactName { phone: string; name: string }

/**
 * WhatsApp Cloud API webhook → normalised messages + delivery statuses.
 * Also handles WhatsApp Business app coexistence: `smb_message_echoes` (messages the business sent from
 * the phone app, recorded as OUTBOUND) and `history` (chat history shared during onboarding).
 */
export function parseWhatsAppWebhook(payload: any): { messages: InboundMessage[]; statuses: StatusUpdate[]; history: WhatsAppHistoryChunk[]; contacts: WhatsAppContactName[] } {
  const contacts: WhatsAppContactName[] = [];
  const messages: InboundMessage[] = [];
  const statuses: StatusUpdate[] = [];
  const history: WhatsAppHistoryChunk[] = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      const v = change?.value ?? {};
      const business = digitsOnly(v.metadata?.display_phone_number);
      const names = new Map<string, string>((v.contacts ?? []).map((c: any) => [digitsOnly(c.wa_id), c.profile?.name?.trim() || c.profile?.username]));
      for (const s of v.state_sync ?? []) {
        const phone = digitsOnly(s?.contact?.phone_number);
        const name = String(s?.contact?.full_name || s?.contact?.first_name || "").trim();
        if (s?.type === "contact" && s.action !== "remove" && phone && name) contacts.push({ phone: `+${phone}`, name: name.slice(0, 120) });
      }
      for (const m of v.messages ?? []) {
        if (m?.id && m.from) messages.push(waMessage(m, m.from, "INBOUND", names.get(digitsOnly(m.from))));
      }
      for (const m of v.message_echoes ?? []) {
        if (m?.id && m.to) messages.push(waMessage(m, digitsOnly(m.to), "OUTBOUND", names.get(digitsOnly(m.to))));
      }
      (v.history ?? []).forEach((h: any, index: number) => {
        const meta = h?.metadata ?? {};
        const key = `${v.metadata?.phone_number_id ?? entry.id ?? "wa"}:${meta.phase ?? "x"}:${meta.chunk_order ?? index}`;
        const error = h?.errors?.[0] ? String(h.errors[0].title ?? h.errors[0].message ?? h.errors[0].code) : undefined;
        const chunk: WhatsAppHistoryChunk = { key, phase: meta.phase, progress: meta.progress, messages: [], ...(error ? { error } : {}) };
        for (const thread of h?.threads ?? []) {
          const customer = digitsOnly(thread?.id);
          if (!customer) continue;
          for (const m of thread.messages ?? []) {
            if (!m?.id) continue;
            const fromBusiness = business ? digitsOnly(m.from) === business : digitsOnly(m.from) !== customer;
            chunk.messages.push(waMessage(m, customer, fromBusiness ? "OUTBOUND" : "INBOUND", undefined, true));
          }
        }
        history.push(chunk);
      });
      for (const s of v.statuses ?? []) {
        const map: Record<string, StatusUpdate["status"]> = { sent: "SENT", delivered: "DELIVERED", read: "READ", failed: "FAILED" };
        if (map[s.status]) statuses.push({ externalId: s.id, status: map[s.status], error: s.errors?.[0]?.title, channel: "WHATSAPP" });
      }
    }
  }
  return { messages, statuses, history, contacts };
}

/**
 * Instagram / Messenger webhook (object: "instagram" | "page") → messages. Echoes (`is_echo`) are messages the
 * business sent: replies typed in the Page inbox, Business Suite or the phone app are kept as OUTBOUND messages;
 * echoes of the CRM's own sends (app_id = this app) are skipped because the CRM already stored them.
 */
export function parseMessagingWebhook(payload: any, channel: "INSTAGRAM" | "FACEBOOK", ownAppId?: string): { messages: InboundMessage[]; statuses: StatusUpdate[] } {
  const messages: InboundMessage[] = [];
  const statuses: StatusUpdate[] = [];
  for (const entry of payload?.entry ?? []) {
    for (const ev of entry?.messaging ?? []) {
      const threadId = ev.sender?.id;
      if (threadId && Array.isArray(ev.delivery?.mids)) {
        for (const id of ev.delivery.mids) statuses.push({ externalId: String(id), status: "DELIVERED", channel });
      }
      if (threadId && ev.read?.watermark) {
        statuses.push({ status: "READ", threadId: String(threadId), channel, timestamp: new Date(Number(ev.read.watermark)) });
      }
      const msg = ev.message;
      if (!msg) continue;
      const echo = !!msg.is_echo;
      if (echo && ownAppId && msg.app_id && String(msg.app_id) === String(ownAppId)) continue;
      // On an echo the business is the sender and the customer the recipient.
      const psid = echo ? ev.recipient?.id : threadId;
      if (!psid || !msg.mid) continue;
      const attachments = (msg.attachments ?? []).map((a: any) => ({ name: a.type ?? "attachment", url: a.payload?.url }));
      messages.push({
        channel,
        ...(echo ? { direction: "OUTBOUND" as const } : {}),
        externalEventId: msg.mid,
        threadId: psid,
        contactName: echo ? (channel === "INSTAGRAM" ? `Instagram user ${String(psid).slice(-4)}` : `Facebook user ${String(psid).slice(-4)}`) : ev.sender?.name || ev.sender?.username || (channel === "INSTAGRAM" ? `Instagram user ${psid.slice(-4)}` : `Facebook user ${psid.slice(-4)}`),
        contactHandle: psid,
        ...(channel === "INSTAGRAM" ? { instagramHandle: undefined } : {}),
        facebookPsid: channel === "FACEBOOK" ? psid : undefined,
        body: msg.text ?? (attachments.length ? `[${attachments[0].name}]` : "[message]"),
        kind: attachments.length ? "MEDIA" : "TEXT",
        attachments: attachments.length ? attachments : undefined,
        timestamp: ev.timestamp ? new Date(ev.timestamp) : new Date(),
      });
    }
  }
  return { messages, statuses };
}

/** Facebook Lead Ads webhook only carries ids – the lead itself is fetched from the Graph API. */
export function parseLeadgenWebhook(payload: any): { leadgenId: string; formId?: string; adId?: string; campaignId?: string; pageId?: string }[] {
  const out: { leadgenId: string; formId?: string; adId?: string; campaignId?: string; pageId?: string }[] = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      if (change.field !== "leadgen") continue;
      const v = change.value ?? {};
      if (v.leadgen_id) out.push({ leadgenId: String(v.leadgen_id), formId: v.form_id, adId: v.ad_id, campaignId: v.campaign_id, pageId: v.page_id });
    }
  }
  return out;
}

export const LEAD_FIELDS = "id,field_data,created_time,campaign_id,campaign_name,form_id,ad_name,platform";

export async function fetchLeadgen(leadgenId: string, pageToken: string, campaignExternalId?: string): Promise<InboundLead> {
  const data = await graphGet(`${leadgenId}?fields=${LEAD_FIELDS}`, pageToken);
  return toInboundLead({ ...data, id: data.id ?? leadgenId }, campaignExternalId);
}

/** Converts a Lead Ads lead object (webhook lookup or form leads list) into a CRM lead. */
export function toInboundLead(data: any, campaignExternalId?: string): InboundLead {
  const leadgenId = String(data.id);
  const fields = new Map<string, string>((data.field_data ?? []).map((f: any) => [String(f.name).toLowerCase(), f.values?.[0]]));
  const pick = (...keys: string[]) => keys.map((k) => fields.get(k)).find(Boolean);
  const enquiry = [...fields.entries()]
    .filter(([k]) => !["full_name", "first_name", "last_name", "email", "phone_number", "country"].includes(k))
    .map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`)
    .join("\n");
  // Lead forms run on Facebook and Instagram placements; Meta reports which one in `platform` ("fb" / "ig").
  const fromInstagram = String(data.platform ?? "").toLowerCase() === "ig";
  return {
    channel: fromInstagram ? "INSTAGRAM" : "FACEBOOK",
    externalRef: `fb-leadgen:${leadgenId}`,
    fullName: pick("full_name") || [pick("first_name"), pick("last_name")].filter(Boolean).join(" ") || (fromInstagram ? "Instagram lead" : "Facebook lead"),
    email: pick("email"),
    phone: pick("phone_number", "phone"),
    country: pick("country"),
    campaignExternalId: data.campaign_id ?? campaignExternalId,
    campaignName: data.campaign_name,
    enquiry: enquiry || undefined,
    submittedAt: data.created_time ? new Date(data.created_time) : undefined,
  };
}
