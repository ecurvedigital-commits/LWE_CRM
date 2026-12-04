import { graphGet, graphPost } from "./meta.js";
import type { ChannelAdapter } from "./types.js";

export const whatsappAdapter: ChannelAdapter = {
  channel: "WHATSAPP",
  label: "WhatsApp Business Cloud API",
  webhookPath: "/api/webhooks/whatsapp",
  docsUrl: "https://developers.facebook.com/docs/whatsapp/cloud-api",
  credentialFields: [
    { key: "phoneNumberId", label: "Phone number ID", secret: false, envVar: "WHATSAPP_PHONE_NUMBER_ID" },
    { key: "accessToken", label: "Permanent access token (System User)", secret: true, envVar: "WHATSAPP_ACCESS_TOKEN" },
    { key: "appSecret", label: "Meta App Secret (verifies incoming webhooks)", secret: true, envVar: "META_APP_SECRET", optional: true },
    { key: "verifyToken", label: "Webhook verify token (any text, also entered in Meta)", secret: true, envVar: "META_WEBHOOK_VERIFY_TOKEN", optional: true },
  ],
  async verify(c) {
    if (!c.phoneNumberId || !c.accessToken) return { ok: false, error: "Phone number ID and access token are required" };
    try {
      const r = await graphGet(`${c.phoneNumberId}?fields=display_phone_number,verified_name`, c.accessToken);
      return { ok: true, accountId: c.phoneNumberId, displayName: `${r.verified_name ?? "WhatsApp"} (${r.display_phone_number ?? c.phoneNumberId})` };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  },
  async send(c, to, body) {
    const r = await graphPost(`${c.phoneNumberId}/messages`, c.accessToken, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: to.threadId.replace(/^\+/, ""),
      type: "text",
      text: { preview_url: false, body },
    });
    return { externalId: r?.messages?.[0]?.id };
  },
};
