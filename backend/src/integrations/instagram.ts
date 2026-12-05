import { graphGet, graphPost } from "./meta.js";
import type { ChannelAdapter } from "./types.js";

export const instagramAdapter: ChannelAdapter = {
  channel: "INSTAGRAM",
  label: "Instagram Messaging API",
  webhookPath: "/api/webhooks/instagram",
  docsUrl: "https://developers.facebook.com/docs/messenger-platform/instagram",
  credentialFields: [
    { key: "accountId", label: "Instagram professional account ID", secret: false, envVar: "INSTAGRAM_BUSINESS_ACCOUNT_ID" },
    { key: "accessToken", label: "Access token", secret: true, envVar: "INSTAGRAM_ACCESS_TOKEN" },
    { key: "appSecret", label: "Meta App Secret (verifies incoming webhooks)", secret: true, envVar: "META_APP_SECRET", optional: true },
    { key: "verifyToken", label: "Webhook verify token (any text, also entered in Meta)", secret: true, envVar: "META_WEBHOOK_VERIFY_TOKEN", optional: true },
  ],
  async verify(c) {
    if (!c.accountId || !c.accessToken) return { ok: false, error: "Account ID and access token are required" };
    try {
      // Facebook-login Instagram API (graph.facebook.com): the IG User node has no account_type field.
      // Only Professional accounts linked to a Page are reachable here, so a successful read is enough.
      const r = await graphGet(`${c.accountId}?fields=username,name`, c.accessToken);
      return { ok: true, accountId: c.accountId, displayName: r.username ? `@${r.username}` : r.name };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  },
  async send(c, to, body) {
    const r = await graphPost(`${c.accountId}/messages`, c.accessToken, { recipient: { id: to.threadId }, message: { text: body } });
    return { externalId: r?.message_id };
  },
};
