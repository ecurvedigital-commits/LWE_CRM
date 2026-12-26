import crypto from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { prisma } from "../src/config/prisma.js";
import { app, userWithToken } from "./helpers.js";

const sign = (body: string) => "sha256=" + crypto.createHmac("sha256", "test-meta-app-secret").update(body).digest("hex");
const waPayload = (id: string, from = "258849990001", text = "Hello, I need a knee replacement") => JSON.stringify({
  object: "whatsapp_business_account",
  entry: [{ changes: [{ field: "messages", value: { contacts: [{ wa_id: from, profile: { name: "Webhook Patient" } }], messages: [{ id, from, timestamp: "1900000000", type: "text", text: { body: text } }] } }] }],
});
const post = (body: string, sig?: string) => {
  const r = request(app).post("/api/webhooks/whatsapp").set("Content-Type", "application/json");
  return (sig ? r.set("X-Hub-Signature-256", sig) : r).send(body);
};

describe("webhooks & integrations", () => {
  it("answers the Meta verification handshake only with the right token", async () => {
    expect((await request(app).get("/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=42")).text).toBe("42");
    expect((await request(app).get("/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=42")).status).toBe(403);
  });

  it("rejects unsigned or badly signed payloads", async () => {
    const body = waPayload("wamid.bad");
    expect((await post(body)).status).toBe(401);
    expect((await post(body, sign(body + "x"))).status).toBe(401);
  });

  it("creates patient, lead and conversation from a signed message and ignores redelivery", async () => {
    const body = waPayload("wamid.ok1");
    const r1 = await post(body, sign(body));
    expect(r1.status).toBe(200);
    expect(r1.body.data.processed).toBe(1);
    expect((await post(body, sign(body))).body.data.processed).toBe(0);

    const patient = await prisma.patient.findUniqueOrThrow({ where: { phone: "+258849990001" } });
    expect(await prisma.lead.count({ where: { patientId: patient.id, channel: "WHATSAPP" } })).toBe(1);
    const conv = await prisma.conversation.findUniqueOrThrow({ where: { channel_externalThreadId: { channel: "WHATSAPP", externalThreadId: "258849990001" } } });
    expect(conv.unreadCount).toBe(1);
    expect(await prisma.message.count({ where: { conversationId: conv.id } })).toBe(1);

    // A second message from the same person reuses the lead and conversation.
    const b2 = waPayload("wamid.ok2", "258849990001", "Here are my reports");
    await post(b2, sign(b2)).expect(200);
    expect(await prisma.lead.count({ where: { patientId: patient.id } })).toBe(1);
    expect(await prisma.message.count({ where: { conversationId: conv.id } })).toBe(2);
  });

  it("names a chat stored under its number from the profile, the phone's contacts or staff, and keeps a real name", async () => {
    const admin = await userWithToken("ADMIN");
    const send = async (value: Record<string, unknown>) => { const b = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "waba", changes: [{ value }] }] }); await post(b, sign(b)).expect(200); };
    const msg = (from: string, id: string, name?: string) => send({ messages: [{ id, from, timestamp: "1730000000", type: "text", text: { body: "Hi" } }], ...(name ? { contacts: [{ wa_id: from, profile: { name } }] } : {}) });
    const book = (phone_number: string, full_name: string) => send({ state_sync: [{ type: "contact", action: "add", contact: { full_name, phone_number } }] });
    const conv = (t: string) => prisma.conversation.findUniqueOrThrow({ where: { channel_externalThreadId: { channel: "WHATSAPP", externalThreadId: t } }, include: { patient: true } });

    await msg("914042960001", "wamid.n1");
    expect((await conv("914042960001")).contactName).toBe("+914042960001");
    await msg("914042960001", "wamid.n2", "Ravi Kumar");
    expect(await conv("914042960001")).toMatchObject({ contactName: "Ravi Kumar", patient: { fullName: "Ravi Kumar" } });
    await book("914042960001", "Someone Else");
    expect((await conv("914042960001")).contactName).toBe("Ravi Kumar");

    await msg("914042960002", "wamid.n3");
    await book("+914042960002", "Hotel Desk");
    await book("914042960009", "Not In CRM");
    const c2 = await conv("914042960002");
    expect(c2).toMatchObject({ contactName: "Hotel Desk", patient: { fullName: "Hotel Desk" } });
    expect(await prisma.patient.count({ where: { fullName: "Not In CRM" } })).toBe(0);

    await request(app).put(`/api/patients/${c2.patientId}`).set(admin.auth).send({ fullName: "Front Desk" }).expect(200);
    expect((await conv("914042960002")).contactName).toBe("Front Desk");
  });

  it("lets staff type in a message WhatsApp withheld, and only that", async () => {
    const admin = await userWithToken("ADMIN");
    const b = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "waba", changes: [{ value: { messages: [{ id: "wamid.w1", from: "912240280001", timestamp: "1730000000", type: "unsupported", errors: [{ code: 131060 }] }] } }] }] });
    await post(b, sign(b)).expect(200);
    const m = await prisma.message.findFirstOrThrow({ where: { externalId: "wamid.w1" } });
    const url = `/api/conversations/${m.conversationId}/messages/${m.id}/content`;
    await request(app).patch(url).set(admin.auth).send({ body: " " }).expect(422);
    expect((await request(app).patch(url).set(admin.auth).send({ body: "Need a knee surgery quote" }).expect(200)).body.data.body).toBe("Need a knee surgery quote");
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: m.conversationId } })).lastMessagePreview).toBe("Need a knee surgery quote");
    await request(app).patch(url).set(admin.auth).send({ body: "Changed" }).expect(400);
  });

  it("lets staff add the file of a withheld message, also a ZIP as Windows names it", async () => {
    const admin = await userWithToken("ADMIN");
    const b = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "waba", changes: [{ value: { messages: [{ id: "wamid.w9", from: "912240280009", timestamp: "1730000000", type: "unsupported" }] } }] }] });
    await post(b, sign(b)).expect(200);
    const m = await prisma.message.findFirstOrThrow({ where: { externalId: "wamid.w9" } });
    const url = `/api/conversations/${m.conversationId}/messages/${m.id}/content`;
    const r = await request(app).patch(url).set(admin.auth).field("body", "").attach("files", Buffer.from("PK"), { filename: "reports.zip", contentType: "application/x-zip-compressed" }).expect(200);
    expect(r.body.data).toMatchObject({ body: "[document]", kind: "MEDIA", attachments: [{ name: "reports.zip" }] });
    await request(app).get(`/api/documents/${r.body.data.attachments[0].documentId}/download`).set(admin.auth).expect(200);
  });

  it("shows the real text or photo when WhatsApp delivers a withheld message again", async () => {
    const deliver = async (m: Record<string, unknown>) => { const b = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "waba", changes: [{ value: { messages: [{ from: "912240280002", timestamp: "1730000000", ...m }] } }] }] }); return (await post(b, sign(b)).expect(200)).body.data.processed; };
    const hidden = { type: "unsupported", errors: [{ code: 131060 }] };
    const row = (id: string) => prisma.message.findFirstOrThrow({ where: { externalId: id }, include: { conversation: true } });
    await deliver({ id: "wamid.h1", ...hidden });
    expect((await row("wamid.h1")).body).toContain("hidden by WhatsApp");
    expect((await prisma.integrationLog.findFirstOrThrow({ where: { externalEventId: "wamid.h1" } })).payload).toMatchObject({ withheld: { code: 131060, type: "unsupported" } });
    expect(await deliver({ id: "wamid.h1", ...hidden })).toBe(0);
    expect(await deliver({ id: "wamid.h1", type: "text", text: { body: "Knee surgery cost?" } })).toBe(1);
    expect(await row("wamid.h1")).toMatchObject({ body: "Knee surgery cost?", conversation: { lastMessagePreview: "Knee surgery cost?", unreadCount: 1 } });
    // Once the content is there, a repeat changes nothing.
    expect(await deliver({ id: "wamid.h1", type: "text", text: { body: "Other" } })).toBe(0);
    expect((await row("wamid.h1")).body).toBe("Knee surgery cost?");

    await deliver({ id: "wamid.h2", ...hidden });
    await deliver({ id: "wamid.h2", type: "image", image: { id: "media1", mime_type: "image/jpeg", caption: "My X-ray" } });
    expect(await row("wamid.h2")).toMatchObject({ body: "My X-ray", kind: "MEDIA", attachments: [{ providerMediaId: "media1" }] });
  });

  it("returns the stored original email to people who may see the thread, and leaves it out of the message list", async () => {
    const admin = await userWithToken("ADMIN");
    const outsider = await userWithToken("SALES_EXECUTIVE");
    const conv = await prisma.conversation.create({ data: { channel: "GMAIL", externalThreadId: "t-html", contactName: "Desk", contactHandle: "desk@example.com", assignedToId: admin.user.id } });
    const email = { html: "<p>Hi</p>", subject: "S", from: null, to: [], cc: [], attachments: [] };
    const m = await prisma.message.create({ data: { conversationId: conv.id, direction: "INBOUND", kind: "EMAIL", body: "Hi", status: "RECEIVED", email } });
    const old = await prisma.message.create({ data: { conversationId: conv.id, direction: "INBOUND", kind: "EMAIL", body: "Old", status: "RECEIVED", externalId: "<x@y>" } });
    const url = (id: string) => `/api/conversations/${conv.id}/messages/${id}/email`;
    expect((await request(app).get(url(m.id)).set(admin.auth).expect(200)).body.data).toEqual(email);
    expect((await request(app).get(url(old.id)).set(admin.auth).expect(200)).body.data).toBeNull(); // inbox not connected: text only
    await request(app).get(url(m.id)).set(outsider.auth).expect(404);
    const list = await request(app).get(`/api/conversations/${conv.id}/messages`).set(admin.auth).expect(200);
    expect(list.body.data[0]).not.toHaveProperty("email");
  });

  it("refuses replies through an unconnected channel but allows internal notes", async () => {
    const admin = await userWithToken("ADMIN");
    const conv = await prisma.conversation.findFirstOrThrow({ where: { channel: "WHATSAPP" } });
    const reply = await request(app).post(`/api/conversations/${conv.id}/messages`).set(admin.auth).field("body", "Hi").field("kind", "REPLY");
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe("CHANNEL_NOT_CONNECTED");
    const note = await request(app).post(`/api/conversations/${conv.id}/messages`).set(admin.auth).field("body", "Called her brother").field("kind", "NOTE");
    expect(note.status).toBe(201);
    expect(note.body.data.kind).toBe("INTERNAL_NOTE");
  });

  it("never reports a channel as connected without verified credentials", async () => {
    const admin = await userWithToken("ADMIN");
    const res = await request(app).get("/api/channels").set(admin.auth);
    const wa = res.body.data.find((c: { channel: string }) => c.channel === "WHATSAPP");
    expect(wa.status).toBe("NOT_CONFIGURED");
    expect(wa.fields.find((f: { key: string }) => f.key === "accessToken").value).toBeUndefined();
  });
});
