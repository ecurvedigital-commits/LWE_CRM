import { createHmac, generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { graphPost, parseWhatsAppWebhook, verifyMetaSignature } from "../src/integrations/meta.js";
import { verifyGooglePubSubToken } from "../src/integrations/google-pubsub.js";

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
