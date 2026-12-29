import crypto from "node:crypto";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../src/config/env.js";
import { prisma } from "../src/config/prisma.js";
import { getCredentials, saveCredentials } from "../src/services/integration.service.js";
import { app, userWithToken } from "./helpers.js";

const TEST = { id: "111", display_phone_number: "+91 98765 43210", verified_name: "Test", is_on_biz_app: true };
const SECOND = { ...TEST, id: "333", display_phone_number: "+91 98765 00000" };
const MAIN = { ...TEST, id: "222", display_phone_number: "+91 99533 71400", verified_name: "Main" };

let subscribeBodies: unknown[] = [];
/** Stand-in for Meta's Graph API; nothing in this file reaches Meta. */
function mockMeta(numbers: (typeof TEST)[], known = [TEST, SECOND, MAIN]) {
  const calls: string[] = [];
  subscribeBodies = [];
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v[\d.]+\//, "");
    calls.push(`${init?.method ?? "GET"} ${path}${path.endsWith("smb_app_data") ? ` ${JSON.parse(String(init!.body)).sync_type}` : ""}`);
    if (path.endsWith("/subscribed_apps")) subscribeBodies.push(JSON.parse(String(init!.body)));
    if (path === "oauth/access_token") return json({ access_token: "business-token" });
    if (path.endsWith("/phone_numbers")) return json({ data: numbers });
    const one = known.find((n) => n.id === path);
    if (one) return json(one);
    return json({ success: true });
  }));
  return calls;
}

const post = (value: unknown) => {
  const body = JSON.stringify(value);
  const sig = "sha256=" + crypto.createHmac("sha256", "test-meta-app-secret").update(body).digest("hex");
  return request(app).post("/api/webhooks/whatsapp").set("Content-Type", "application/json").set("X-Hub-Signature-256", sig).send(body).expect(200);
};
const reset = () => prisma.channelConnection.deleteMany({ where: { channel: "WHATSAPP" } });
const connection = () => prisma.channelConnection.findUniqueOrThrow({ where: { channel: "WHATSAPP" } });

describe("WhatsApp Embedded Signup (coexistence)", () => {
  let auth: Record<string, string>;
  const complete = (n: { id: string }, extra = {}) =>
    request(app).post("/api/channels/whatsapp/embedded-signup/complete").set(auth).send({ code: "c", wabaId: "900", phoneNumberId: n.id, ...extra });

  beforeEach(async () => {
    await reset();
    auth = (await userWithToken("ADMIN")).auth;
    mockMeta([]);
    await saveCredentials("WHATSAPP", { appId: "1", embeddedSignupConfigId: "2" });
  });
  afterEach(async () => { vi.unstubAllGlobals(); await reset(); });

  it("exchanges the code, subscribes webhooks and requests contacts and history", async () => {
    const calls = mockMeta([TEST]);
    const r = await complete(TEST).expect(200);
    expect(r.body.data).toMatchObject({ phoneNumberId: "111", mode: "coexistence", historySync: "requested" });
    for (const c of ["GET oauth/access_token", "POST 900/subscribed_apps", "POST 111/smb_app_data smb_app_state_sync", "POST 111/smb_app_data history"]) expect(calls).toContain(c);
    expect(calls.some((c) => c.endsWith("/register"))).toBe(false);
    expect((await getCredentials("WHATSAPP")).creds).toMatchObject({ phoneNumberId: "111", wabaId: "900", accessToken: "business-token" });
  });

  it("does not request phone-app sync for a number that is not on the WhatsApp Business app", async () => {
    const calls = mockMeta([{ ...TEST, is_on_biz_app: false }]);
    expect((await complete(TEST).expect(200)).body.data.mode).toBe("cloud_api");
    expect(calls.some((c) => c.includes("smb_app_data"))).toBe(false);
  });

  it("on a test copy sends webhooks to its own URL every time, but never for an account holding the main number", async () => {
    env.WHATSAPP_WEBHOOK_OVERRIDE = "true";
    try {
      mockMeta([TEST]);
      await complete(TEST).expect(200);
      await request(app).post("/api/channels/WHATSAPP/verify").set(auth).expect(200);
      const own = { override_callback_uri: `${env.PUBLIC_API_URL}/api/webhooks/whatsapp`, verify_token: "test-verify-token" };
      expect(subscribeBodies.length).toBeGreaterThanOrEqual(3);
      for (const b of subscribeBodies) expect(b).toEqual(own);
      const calls = mockMeta([TEST, MAIN]);
      expect((await complete(TEST).expect(400)).body.error.message).toContain("locked");
      expect(calls.some((c) => c.startsWith("POST"))).toBe(false);
    } finally { env.WHATSAPP_WEBHOOK_OVERRIDE = "false"; }
  });

  it("never connects the protected main number, even when replacing is allowed", async () => {
    const calls = mockMeta([MAIN]);
    expect((await complete(MAIN, { replaceExisting: true }).expect(409)).body.error.code).toBe("NUMBER_PROTECTED");
    expect(calls.some((c) => c.startsWith("POST"))).toBe(false);
    expect((await getCredentials("WHATSAPP")).creds.phoneNumberId).toBeUndefined();
  });

  it("never replaces a connection to the protected main number, or one it cannot identify", async () => {
    await saveCredentials("WHATSAPP", { phoneNumberId: "222", accessToken: "old" });
    const calls = mockMeta([TEST]);
    expect((await complete(TEST, { replaceExisting: true }).expect(409)).body.error.code).toBe("NUMBER_PROTECTED");
    expect(calls.some((c) => c.startsWith("POST"))).toBe(false);
    mockMeta([TEST], []);
    await prisma.channelConnection.update({ where: { channel: "WHATSAPP" }, data: { displayName: null } });
    expect((await complete(TEST, { replaceExisting: true }).expect(409)).body.error.code).toBe("NUMBER_UNKNOWN");
    expect((await getCredentials("WHATSAPP")).creds).toMatchObject({ phoneNumberId: "222", accessToken: "old" });
  });

  it("replaces another number only when an admin allows it, also through a client link", async () => {
    mockMeta([TEST, SECOND]);
    await complete(TEST).expect(200);
    await complete(TEST).expect(200); // the same number can always reconnect
    expect((await complete(SECOND).expect(409)).body.error.code).toBe("ALREADY_CONNECTED");

    const viaLink = async (replaceExisting: boolean) => {
      const { token } = (await request(app).post("/api/channels/whatsapp/signup-links").set(auth).send({ replaceExisting }).expect(200)).body.data;
      // The public caller cannot grant itself the permission.
      return request(app).post("/api/public/whatsapp-signup/complete").send({ token, code: "c", wabaId: "900", phoneNumberId: "333", replaceExisting: true });
    };
    expect((await viaLink(false)).status).toBe(409);
    expect((await viaLink(true)).status).toBe(200);
    expect((await getCredentials("WHATSAPP")).creds.phoneNumberId).toBe("333");
  });

  it("ignores messages of other numbers and reports a disconnect from the phone", async () => {
    mockMeta([TEST]);
    await complete(TEST).expect(200);
    const message = (phone_number_id: string, id: string) => ({ entry: [{ id: "900", changes: [{ field: "messages", value: { metadata: { phone_number_id }, messages: [{ id, from: "258849993331", type: "text", text: { body: "Hi" } }] } }] }] });
    expect((await post(message("999", "wamid.other"))).body.data.received).toBe(0);
    expect((await post(message("111", "wamid.own"))).body.data.processed).toBe(1);

    const removed = (waba_id: string, time: number) => ({ entry: [{ id: "77", time, changes: [{ field: "account_update", value: { event: "PARTNER_REMOVED", waba_info: { waba_id, owner_business_id: "5" }, disconnection_info: { reason: "PRIMARY_INACTIVITY", initiated_by: "SYSTEM" } } }] }] });
    const now = Math.floor(Date.now() / 1000);
    await post(removed("901", now + 60)); // another business
    await post(removed("900", now - 3600)); // from before this connection
    expect((await connection()).status).toBe("CONNECTED");
    await post(removed("900", now + 60));
    expect(await connection()).toMatchObject({ status: "ERROR", lastError: expect.stringContaining("14 days") });
    expect(await prisma.notification.count({ where: { type: "channel.disconnected" } })).toBeGreaterThan(0);

    await post({ entry: [{ id: "900", time: now + 120, changes: [{ field: "account_update", value: { event: "ACCOUNT_RECONNECTED" } }] }] });
    expect((await connection()).status).toBe("CONNECTED");
  });
});
