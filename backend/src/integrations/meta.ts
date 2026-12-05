import { env } from "../config/env.js";
import { hmacSha256Hex, safeEqual } from "../utils/crypto.js";
import { providerFetch } from "./http.js";
import type { InboundLead, InboundMessage, StatusUpdate } from "./types.js";

export const graphUrl = (path: string) => `https://graph.facebook.com/${env.META_GRAPH_VERSION}/${path.replace(/^\//, "")}`;

export const graphGet = (path: string, token: string) =>
  providerFetch(graphUrl(path), { headers: { Authorization: `Bearer ${token}` } });

export const graphPost = (path: string, token: string, body: unknown) =>
  providerFetch(graphUrl(path), { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }, { retries: 0 });

/** Validates Meta's X-Hub-Signature-256 header against the raw request body. */
export function verifyMetaSignature(rawBody: Buffer | undefined, header: string | undefined, appSecret: string | undefined) {
  if (!appSecret || !rawBody || !header?.startsWith("sha256=")) return false;
  return safeEqual(header.slice(7), hmacSha256Hex(appSecret, rawBody));
}

/** WhatsApp Cloud API webhook → normalised messages + delivery statuses. */
export function parseWhatsAppWebhook(payload: any): { messages: InboundMessage[]; statuses: StatusUpdate[] } {
  const messages: InboundMessage[] = [];
  const statuses: StatusUpdate[] = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      const v = change?.value ?? {};
      const names = new Map<string, string>((v.contacts ?? []).map((c: any) => [c.wa_id, c.profile?.name]));
      for (const m of v.messages ?? []) {
        const phone = `+${m.from}`;
        let body = "";
        let kind: InboundMessage["kind"] = "TEXT";
        const attachments: InboundMessage["attachments"] = [];
        if (m.type === "text") body = m.text?.body ?? "";
        else if (m.type === "button") body = m.button?.text ?? "";
        else if (m.type === "interactive") body = m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? "";
        else if (["image", "document", "audio", "video", "sticker"].includes(m.type)) {
          kind = "MEDIA";
          const media = m[m.type] ?? {};
          body = media.caption ?? `[${m.type}]`;
          attachments.push({ name: media.filename ?? `${m.type}`, mimeType: media.mime_type, providerMediaId: media.id });
        } else body = `[${m.type ?? "unsupported"} message]`;
        messages.push({
          channel: "WHATSAPP",
          externalEventId: m.id,
          threadId: m.from,
          contactName: names.get(m.from) || phone,
          contactHandle: phone,
          phone,
          body,
          kind,
          attachments: attachments.length ? attachments : undefined,
          timestamp: m.timestamp ? new Date(Number(m.timestamp) * 1000) : new Date(),
        });
      }
      for (const s of v.statuses ?? []) {
        const map: Record<string, StatusUpdate["status"]> = { sent: "SENT", delivered: "DELIVERED", read: "READ", failed: "FAILED" };
        if (map[s.status]) statuses.push({ externalId: s.id, status: map[s.status], error: s.errors?.[0]?.title, channel: "WHATSAPP" });
      }
    }
  }
  return { messages, statuses };
}

/** Instagram / Messenger webhook (object: "instagram" | "page") → messages. Echoes of our own sends are skipped. */
export function parseMessagingWebhook(payload: any, channel: "INSTAGRAM" | "FACEBOOK"): { messages: InboundMessage[]; statuses: StatusUpdate[] } {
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
      if (!msg || msg.is_echo) continue;
      const psid = threadId;
      if (!psid || !msg.mid) continue;
      const attachments = (msg.attachments ?? []).map((a: any) => ({ name: a.type ?? "attachment", url: a.payload?.url }));
      messages.push({
        channel,
        externalEventId: msg.mid,
        threadId: psid,
        contactName: ev.sender?.name || ev.sender?.username || (channel === "INSTAGRAM" ? `Instagram user ${psid.slice(-4)}` : `Facebook user ${psid.slice(-4)}`),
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

export async function fetchLeadgen(leadgenId: string, pageToken: string, campaignExternalId?: string): Promise<InboundLead> {
  const data = await graphGet(`${leadgenId}?fields=field_data,created_time,campaign_id,campaign_name,form_id,ad_name`, pageToken);
  const fields = new Map<string, string>((data.field_data ?? []).map((f: any) => [String(f.name).toLowerCase(), f.values?.[0]]));
  const pick = (...keys: string[]) => keys.map((k) => fields.get(k)).find(Boolean);
  const enquiry = [...fields.entries()]
    .filter(([k]) => !["full_name", "first_name", "last_name", "email", "phone_number", "country"].includes(k))
    .map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`)
    .join("\n");
  return {
    channel: "FACEBOOK",
    externalRef: `fb-leadgen:${leadgenId}`,
    fullName: pick("full_name") || [pick("first_name"), pick("last_name")].filter(Boolean).join(" ") || "Facebook lead",
    email: pick("email"),
    phone: pick("phone_number", "phone"),
    country: pick("country"),
    campaignExternalId: data.campaign_id ?? campaignExternalId,
    campaignName: data.campaign_name,
    enquiry: enquiry || undefined,
  };
}
