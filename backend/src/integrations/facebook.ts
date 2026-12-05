import { graphGet, graphPost } from "./meta.js";
import type { ChannelAdapter } from "./types.js";

/** Facebook Page: Messenger conversations + Lead Ads (leadgen) submissions. */
export const facebookAdapter: ChannelAdapter = {
  channel: "FACEBOOK",
  label: "Meta / Facebook (Messenger + Lead Ads)",
  webhookPath: "/api/webhooks/facebook",
  docsUrl: "https://developers.facebook.com/docs/marketing-api/guides/lead-ads/retrieving",
  credentialFields: [
    { key: "pageId", label: "Facebook Page ID", secret: false, envVar: "FACEBOOK_PAGE_ID" },
    { key: "pageAccessToken", label: "Page access token", secret: true, envVar: "FACEBOOK_PAGE_ACCESS_TOKEN", help: "Grant pages_messaging, pages_manage_metadata, and leads_retrieval for the Page." },
    { key: "appSecret", label: "Meta App Secret (verifies incoming webhooks)", secret: true, envVar: "META_APP_SECRET", optional: true },
    { key: "verifyToken", label: "Webhook verify token (any text, also entered in Meta)", secret: true, envVar: "META_WEBHOOK_VERIFY_TOKEN", optional: true },
  ],
  async verify(c) {
    if (!c.pageId || !c.pageAccessToken) return { ok: false, error: "Page ID and page access token are required" };
    try {
      const r = await graphGet(`${c.pageId}?fields=id,name`, c.pageAccessToken);
      if (String(r.id) !== c.pageId) return { ok: false, error: "The Page access token does not match the configured Page ID" };
      await graphGet(`${c.pageId}/leadgen_forms?limit=1&fields=id`, c.pageAccessToken);
      return { ok: true, accountId: c.pageId, displayName: r.name };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  },
  async send(c, to, body) {
    const r = await graphPost(`${c.pageId}/messages`, c.pageAccessToken, { recipient: { id: to.threadId }, messaging_type: "RESPONSE", message: { text: body } });
    return { externalId: r?.message_id };
  },
};
