import { readFile } from "node:fs/promises";
import { env } from "../config/env.js";
import { graphGet, graphPost, graphUrl, isWhatsAppUserId } from "./meta.js";
import { providerFetch } from "./http.js";
import type { ChannelAdapter, OutboundAttachment } from "./types.js";

/** A phone number goes in `to`; a contact whose number WhatsApp hides is addressed by user id in `recipient`. */
const recipient = (threadId: string) => (isWhatsAppUserId(threadId) ? { recipient: threadId } : { to: threadId.replace(/^\+/, "") });

const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "");
export const isProtectedNumber = (number: unknown) => !!digits(number) && env.WHATSAPP_PROTECTED_NUMBERS.split(",").map(digits).includes(digits(number));

/**
 * Delivers a WhatsApp account's webhooks to our Meta app. On a test copy (WHATSAPP_WEBHOOK_OVERRIDE) they go to
 * this copy's own URL. Every call must repeat the override: Meta removes it when the body is empty.
 */
export async function subscribeWhatsAppAccount(wabaId: string, token: string, verifyToken?: string) {
  const path = `${encodeURIComponent(wabaId)}/subscribed_apps`;
  if (env.WHATSAPP_WEBHOOK_OVERRIDE !== "true") return graphPost(path, token, {});
  if (!verifyToken) throw new Error("save the webhook verify token in Settings › Channels › WhatsApp first");
  // The override covers every number of the account, so it would also take a protected number's live messages.
  let next: string | undefined = "";
  while (next !== undefined) {
    const page: any = await graphGet(`${encodeURIComponent(wabaId)}/phone_numbers?fields=id,display_phone_number&limit=100${next ? `&after=${encodeURIComponent(next)}` : ""}`, token);
    const locked = (page?.data ?? []).find((n: any) => isProtectedNumber(n.display_phone_number));
    if (locked) throw new Error(`this account also holds ${locked.display_phone_number}, which is locked. Use a separate WhatsApp Business account for the test number`);
    next = page?.paging?.next ? page.paging.cursors?.after : undefined;
  }
  return graphPost(path, token, { override_callback_uri: `${env.PUBLIC_API_URL.replace(/\/$/, "")}/api/webhooks/whatsapp`, verify_token: verifyToken });
}

export const whatsappAdapter: ChannelAdapter = {
  channel: "WHATSAPP",
  label: "WhatsApp Business Cloud API",
  webhookPath: "/api/webhooks/whatsapp",
  docsUrl: "https://developers.facebook.com/docs/whatsapp/cloud-api",
  credentialFields: [
    { key: "phoneNumberId", label: "Phone number ID", secret: false, envVar: "WHATSAPP_PHONE_NUMBER_ID" },
    { key: "accessToken", label: "Permanent access token (System User)", secret: true, envVar: "WHATSAPP_ACCESS_TOKEN", help: "Use a system-user token with whatsapp_business_messaging permission for production." },
    { key: "appSecret", label: "Meta App Secret (verifies incoming webhooks)", secret: true, envVar: "META_APP_SECRET", optional: true },
    { key: "verifyToken", label: "Webhook verify token (any text, also entered in Meta)", secret: true, envVar: "META_WEBHOOK_VERIFY_TOKEN", optional: true },
    { key: "appId", label: "Meta App ID (for Connect with Meta)", secret: false, envVar: "META_APP_ID", optional: true, help: "Needed for the Connect WhatsApp button and client links." },
    { key: "embeddedSignupConfigId", label: "Embedded Signup configuration ID", secret: false, envVar: "WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID", optional: true, help: "From Facebook Login for Business › Configurations in your Meta app." },
    { key: "wabaId", label: "WhatsApp Business Account ID", secret: false, envVar: "WHATSAPP_BUSINESS_ACCOUNT_ID", optional: true, help: "Filled in automatically by Connect with Meta." },
  ],
  async verify(c) {
    if (!c.phoneNumberId || !c.accessToken) return { ok: false, error: "Phone number ID and access token are required" };
    try {
      const r = await graphGet(`${c.phoneNumberId}?fields=display_phone_number,verified_name`, c.accessToken);
      // Connected by hand (token + IDs, no Embedded Signup): subscribe this app to the WhatsApp account so its webhooks reach the CRM.
      if (c.wabaId) {
        try {
          await subscribeWhatsAppAccount(c.wabaId, c.accessToken, c.verifyToken);
        } catch (e) {
          return { ok: false, error: `Phone number works, but the app could not subscribe to WhatsApp Business Account ${c.wabaId}: ${(e as Error).message}` };
        }
      }
      return { ok: true, accountId: c.phoneNumberId, displayName: `${r.verified_name ?? "WhatsApp"} (${r.display_phone_number ?? c.phoneNumberId})` };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  },
  async send(c, to, body, files?: OutboundAttachment[]) {
    if (files?.length) {
      if (files.length !== 1) throw new Error("WhatsApp sends one media attachment per message");
      const file = files[0];
      const mediaType = file.mimeType.startsWith("image/") ? "image" : file.mimeType === "application/pdf" || file.mimeType.startsWith("application/") ? "document" : "";
      if (!mediaType) throw new Error("WhatsApp supports image and document attachments for this CRM");
      const form = new FormData();
      form.append("messaging_product", "whatsapp");
      form.append("type", file.mimeType);
      form.append("file", new Blob([new Uint8Array(await readFile(file.path))], { type: file.mimeType }), file.name);
      const uploaded = await providerFetch(graphUrl(`${c.phoneNumberId}/media`), {
        method: "POST",
        headers: { Authorization: `Bearer ${c.accessToken}` },
        body: form,
      }, { retries: 0 });
      if (!uploaded?.id) throw new Error("WhatsApp did not return an uploaded media ID");
      const media: Record<string, unknown> = { id: uploaded.id };
      if (body && mediaType !== "document") media.caption = body;
      if (body && mediaType === "document") media.caption = body;
      const r = await graphPost(`${c.phoneNumberId}/messages`, c.accessToken, {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        ...recipient(to.threadId),
        type: mediaType,
        [mediaType]: { ...media, ...(mediaType === "document" ? { filename: file.name } : {}) },
      });
      return { externalId: r?.messages?.[0]?.id };
    }
    const r = await graphPost(`${c.phoneNumberId}/messages`, c.accessToken, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      ...recipient(to.threadId),
      type: "text",
      text: { preview_url: false, body },
    });
    return { externalId: r?.messages?.[0]?.id };
  },
};

export async function fetchWhatsAppMedia(creds: Record<string, string>, mediaId: string) {
  const metadata = await graphGet(encodeURIComponent(mediaId), creds.accessToken);
  if (typeof metadata.url !== "string") throw new Error("WhatsApp media URL is unavailable");
  const mediaUrl = new URL(metadata.url);
  if (!["fbcdn.net", "fbsbx.com", "facebook.com"].some((domain) => mediaUrl.hostname === domain || mediaUrl.hostname.endsWith(`.${domain}`))) {
    throw new Error("Meta returned an unexpected media host");
  }
  const maxBytes = 100 * 1024 * 1024;
  const declaredBytes = Number(metadata.file_size);
  if (declaredBytes > maxBytes) throw new Error("WhatsApp media exceeds the download limit");
  let response: Response;
  try {
    response = await fetch(mediaUrl, { headers: { Authorization: `Bearer ${creds.accessToken}` }, signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new Error("Could not retrieve WhatsApp media from Meta");
  }
  if (!response.ok || !response.body) throw new Error(`Meta media download failed (${response.status})`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes) {
      await response.body.cancel();
      throw new Error("WhatsApp media exceeds the download limit");
    }
    chunks.push(bytes);
  }
  return {
    buffer: Buffer.concat(chunks),
    mimeType: typeof metadata.mime_type === "string" ? metadata.mime_type : "application/octet-stream",
  };
}

/**
 * Sends a Meta-approved template: the only kind of WhatsApp message allowed more than 24 hours after the
 * patient's last message. `params` fill the body's {{1}}, {{2}}… in order.
 */
export async function sendWhatsAppTemplate(c: Record<string, string>, to: string, template: { name: string; language: string; params: string[] }) {
  const r = await graphPost(`${c.phoneNumberId}/messages`, c.accessToken, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: to.replace(/^\+/, ""),
    type: "template",
    template: {
      name: template.name,
      language: { code: template.language },
      ...(template.params.length ? { components: [{ type: "body", parameters: template.params.map((text) => ({ type: "text", text })) }] } : {}),
    },
  });
  return { externalId: r?.messages?.[0]?.id as string | undefined };
}
