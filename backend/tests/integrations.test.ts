import { createHmac, generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { graphPost, parseMessagingWebhook, parseWhatsAppWebhook, verifyMetaSignature, WITHHELD_MESSAGE } from "../src/integrations/meta.js";
import { whatsappAdapter } from "../src/integrations/whatsapp.js";
import { verifyGooglePubSubToken } from "../src/integrations/google-pubsub.js";
import { facebookAdapter } from "../src/integrations/facebook.js";

afterEach(() => vi.unstubAllGlobals());

describe("Meta webhook integration", () => {
  it("parses WhatsApp messages and delivery statuses", () => {
    const result = parseWhatsAppWebhook({
      entry: [{
        changes: [{
          value: {
            contacts: [{ wa_id: "15551234567", profile: { name: "Test Contact" } }],
            messages: [{ id: "wamid.1", from: "15551234567", timestamp: "1730000000", type: "text", text: { body: "Hello" } }],
            statuses: [{ id: "wamid.outbound", status: "delivered" }],
          },
        }],
      }],
    });

    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).toMatchObject({
      externalEventId: "wamid.1",
      contactName: "Test Contact",
      body: "Hello",
      channel: "WHATSAPP",
    });
    expect(result.statuses).toEqual([{ externalId: "wamid.outbound", status: "DELIVERED", channel: "WHATSAPP" }]);
  });

  it("shows every WhatsApp message type as readable text", () => {
    const parse = (m: Record<string, unknown>) => parseWhatsAppWebhook({ entry: [{ changes: [{ value: { messages: [{ id: "wamid.x", from: "15551234567", ...m }] } }] }] }).messages[0];
    expect(parse({ type: "location", location: { latitude: 28.6, longitude: 77.2, name: "Hotel" } }).body).toBe("📍 Location\nHotel\nhttps://maps.google.com/?q=28.6,77.2");
    expect(parse({ type: "contacts", contacts: [{ name: { formatted_name: "Ali" }, phones: [{ phone: "+971 50" }] }] }).body).toBe("👤 Contact: Ali – +971 50");
    expect(parse({ type: "reaction", reaction: { emoji: "👍" } })).toMatchObject({ body: "Reacted 👍", noReply: true });
    expect(parse({ type: "edit", edit: { original_message_id: "a", message: { type: "text", text: { body: "Knee" } } } }).body).toBe("✏️ Edited message: Knee");
    expect(parse({ type: "revoke", revoke: { original_message_id: "a" } })).toMatchObject({ noReply: true });
    expect(parse({ type: "interactive", interactive: { nfm_reply: { response_json: '{"flow_token":"t","travel_date":"May"}' } } }).body).toBe("travel date: May");
    expect(parse({ type: "order", order: { product_items: [{ product_retailer_id: "p1", quantity: 2 }] } }).body).toBe("🛒 Order\n• 2 × p1");
    const unknown = parse({ type: "unsupported", unsupported: { type: "poll" }, errors: [{ code: 131051 }] });
    expect(unknown.body).toMatch(/^\[Unsupported message \(poll\): .*\]$/);
    expect(unknown.noReply).toBeUndefined();
    expect(parse({ type: "unsupported", unsupported: { type: "hsm" }, errors: [{ code: 131051 }] }).body).toContain("(business template message)");
    const hidden = parse({ type: "unsupported", errors: [{ code: 131060, title: "This message is currently unavailable." }] }).body;
    expect(hidden).toMatch(/^\[Message hidden by WhatsApp: .*first message/);
    for (const b of [unknown.body, hidden]) expect(b).toMatch(WITHHELD_MESSAGE);
    // A type added by Meta later still shows its text and file.
    expect(parse({ type: "event_card", event_card: { title: "Visit", details: { description: "Monday 10:00" }, cover: { id: "9", mime_type: "image/png" } } })).toMatchObject({ body: "Visit\nMonday 10:00", kind: "MEDIA", attachments: [{ providerMediaId: "9" }] });
  });

  it("keeps messages from people whose phone number WhatsApp hides, and replies to their user id", async () => {
    const id = "US.13491208655302741918";
    const read = (contacts: unknown[]) => parseWhatsAppWebhook({ entry: [{ changes: [{ value: { contacts, messages: [{ id: "wamid.b", from_user_id: id, type: "text", text: { body: "Hi" } }] } }] }] }).messages;
    expect(read([{ user_id: id, profile: { name: "Sheena" } }])).toEqual([expect.objectContaining({ threadId: id, contactName: "Sheena", contactHandle: id, body: "Hi", phone: undefined })]);
    expect(read([])[0].contactName).toBe("WhatsApp user 1918");

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ messages: [{ id: "wamid.out" }] }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const sent = () => JSON.parse(String((fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit])[1].body));
    await whatsappAdapter.send!({ phoneNumberId: "1", accessToken: "t" }, { threadId: id }, "Hello");
    expect(sent()).toMatchObject({ recipient: id });
    expect(sent().to).toBeUndefined();
    await whatsappAdapter.send!({ phoneNumberId: "1", accessToken: "t" }, { threadId: "+15551234567" }, "Hello");
    expect(sent()).toMatchObject({ to: "15551234567" });
  });

  it("records messages sent from the WhatsApp Business app (coexistence echoes) as outbound", () => {
    const result = parseWhatsAppWebhook({
      entry: [{
        changes: [{
          field: "smb_message_echoes",
          value: {
            metadata: { display_phone_number: "+91 98765 43210", phone_number_id: "111" },
            message_echoes: [{ id: "wamid.echo", from: "919876543210", to: "15551234567", timestamp: "1730000100", type: "text", text: { body: "Sent from phone" } }],
          },
        }],
      }],
    });

    expect(result.messages).toEqual([expect.objectContaining({
      direction: "OUTBOUND",
      externalEventId: "wamid.echo",
      threadId: "15551234567",
      phone: "+15551234567",
      body: "Sent from phone",
    })]);
    expect(result.messages[0].historical).toBeUndefined();
  });

  it("parses shared chat history with direction taken from the business number", () => {
    const result = parseWhatsAppWebhook({
      entry: [{
        id: "waba",
        changes: [{
          field: "history",
          value: {
            metadata: { display_phone_number: "919876543210", phone_number_id: "111" },
            history: [{
              metadata: { phase: 0, chunk_order: 3, progress: 40 },
              threads: [{
                id: "15551234567",
                messages: [
                  { id: "wamid.h1", from: "15551234567", timestamp: "1720000000", type: "text", text: { body: "Hi" } },
                  { id: "wamid.h2", from: "919876543210", to: "15551234567", timestamp: "1720000060", type: "image", image: { id: "media1", mime_type: "image/jpeg" } },
                ],
              }],
            }],
          },
        }],
      }],
    });

    expect(result.messages).toHaveLength(0);
    expect(result.history).toHaveLength(1);
    expect(result.history[0].key).toBe("111:0:3");
    expect(result.history[0].messages.map((m) => [m.externalEventId, m.direction, m.historical, m.threadId])).toEqual([
      ["wamid.h1", "INBOUND", true, "15551234567"],
      ["wamid.h2", "OUTBOUND", true, "15551234567"],
    ]);
    expect(result.history[0].messages[1]).toMatchObject({ kind: "MEDIA", attachments: [{ providerMediaId: "media1" }] });
  });

  it("reports declined chat history as an error chunk", () => {
    const result = parseWhatsAppWebhook({
      entry: [{ changes: [{ field: "history", value: { metadata: { phone_number_id: "111" }, history: [{ errors: [{ code: 2593109, title: "History sharing was declined" }] }] } }] }],
    });
    expect(result.history).toEqual([expect.objectContaining({ error: "History sharing was declined", messages: [] })]);
  });

  it("validates Meta signatures against the raw body", () => {
    const body = Buffer.from('{"object":"whatsapp_business_account"}');
    const signature = `sha256=${createHmac("sha256", "test-secret").update(body).digest("hex")}`;

    expect(verifyMetaSignature(body, signature, "test-secret")).toBe(true);
    expect(verifyMetaSignature(Buffer.from("{}"), signature, "test-secret")).toBe(false);
  });

  it("does not retry message POSTs after an uncertain network failure", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("connection reset"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(graphPost("123/messages", "token", { message: "hello" })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Facebook Page connection", () => {
  it("connects a messaging-only Page token and subscribes the Page to webhooks", async () => {
    const calls: { url: string; body?: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body as string | undefined });
      if (url.includes("/leadgen_forms")) return new Response(JSON.stringify({ error: { message: "(#200) Requires leads_retrieval" } }), { status: 403 });
      if (url.includes("/subscribed_apps")) return new Response(JSON.stringify({ success: true }), { status: 200 });
      return new Response(JSON.stringify({ id: "568645483007377", name: "Test Page" }), { status: 200 });
    }));

    const result = await facebookAdapter.verify({ pageId: "568645483007377", pageAccessToken: "token" });

    expect(result.ok).toBe(true);
    expect(result.displayName).toContain("messages only");
    const subscribe = calls.find((c) => c.url.includes("/subscribed_apps"));
    expect(JSON.parse(subscribe!.body!).subscribed_fields).toBe("messages,message_echoes,messaging_postbacks,message_deliveries,message_reads");
  });
});

describe("Google Pub/Sub authentication", () => {
  it("verifies the OIDC signature, audience, and service-account identity", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-key", alg: "RS256" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ keys: [jwk] }), {
      status: 200,
      headers: { "content-type": "application/json", "cache-control": "max-age=300" },
    })));

    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const header = encode({ alg: "RS256", kid: "test-key" });
    const claims = encode({
      iss: "https://accounts.google.com",
      aud: "https://crm.example.com/api/webhooks/gmail",
      exp: now + 300,
      iat: now,
      email: "pubsub@example.iam.gserviceaccount.com",
      email_verified: true,
    });
    const signedContent = `${header}.${claims}`;
    const signature = sign("RSA-SHA256", Buffer.from(signedContent), privateKey).toString("base64url");
    const token = `${signedContent}.${signature}`;

    await expect(verifyGooglePubSubToken(
      token,
      "https://crm.example.com/api/webhooks/gmail",
      "pubsub@example.iam.gserviceaccount.com",
    )).resolves.toBe(true);
    await expect(verifyGooglePubSubToken(
      token,
      "https://other.example.com/api/webhooks/gmail",
      "pubsub@example.iam.gserviceaccount.com",
    )).resolves.toBe(false);
  });
});

describe("Messenger / Instagram echoes", () => {
  const payload = (message: Record<string, unknown>) => ({
    entry: [{ messaging: [{ sender: { id: "PAGE" }, recipient: { id: "USER123" }, timestamp: 1700000000000, message }] }],
  });

  it("keeps a reply typed in the Page inbox or phone app as an outbound message on the customer's thread", () => {
    const { messages } = parseMessagingWebhook(payload({ mid: "m1", text: "Hello from the phone", is_echo: true, app_id: 263902037430900 }), "FACEBOOK", "1507271714657574");
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ direction: "OUTBOUND", threadId: "USER123", contactHandle: "USER123", facebookPsid: "USER123", body: "Hello from the phone" });
  });

  it("skips the echo of a message the CRM itself sent", () => {
    const { messages } = parseMessagingWebhook(payload({ mid: "m2", text: "Sent from CRM", is_echo: true, app_id: 1507271714657574 }), "FACEBOOK", "1507271714657574");
    expect(messages).toHaveLength(0);
  });
});
