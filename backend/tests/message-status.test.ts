import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/config/prisma.js";
import { realtime } from "../src/realtime/socket.js";
import { applyStatusUpdates, storeHistoricalMessage } from "../src/services/integration.service.js";
import { app, userWithToken } from "./helpers.js";

const uid = () => Math.random().toString(36).slice(2, 10);
let conversationId = "";
const wamid = `wamid.test-${uid()}`;

beforeAll(async () => {
  const patient = await prisma.patient.create({ data: { code: `PT-S${uid()}`, fullName: "Status Patient", phone: `+9197${Math.floor(10_000_000 + Math.random() * 89_999_999)}` } });
  const conv = await prisma.conversation.create({ data: { channel: "WHATSAPP", externalThreadId: patient.phone!, contactName: "Status Patient", contactHandle: patient.phone!, patientId: patient.id } });
  conversationId = conv.id;
  await prisma.message.create({ data: { conversationId, direction: "OUTBOUND", body: "hi", status: "SENT", externalId: wamid } });
});

afterAll(async () => {
  await prisma.message.deleteMany({ where: { conversationId } });
  if (conversationId) await prisma.conversation.delete({ where: { id: conversationId } });
});

const status = () => prisma.message.findFirstOrThrow({ where: { externalId: wamid } }).then((m) => m.status);

describe("WhatsApp delivery ticks", () => {
  it("moves SENT → DELIVERED → READ and refreshes the open chat", async () => {
    const spy = vi.spyOn(realtime, "conversationEvent");
    await applyStatusUpdates([{ externalId: wamid, status: "DELIVERED", channel: "WHATSAPP" }]);
    expect(await status()).toBe("DELIVERED");
    expect(spy).toHaveBeenCalledWith("conversation:updated", expect.objectContaining({ id: conversationId }), { messageStatus: true });
    await applyStatusUpdates([{ externalId: wamid, status: "READ", channel: "WHATSAPP" }]);
    expect(await status()).toBe("READ");
    spy.mockRestore();
  });

  it("ignores a late 'sent' or 'delivered' after the message was read", async () => {
    const spy = vi.spyOn(realtime, "conversationEvent");
    await applyStatusUpdates([{ externalId: wamid, status: "SENT", channel: "WHATSAPP" }]);
    await applyStatusUpdates([{ externalId: wamid, status: "DELIVERED", channel: "WHATSAPP" }]);
    await applyStatusUpdates([{ externalId: wamid, status: "FAILED", error: "late", channel: "WHATSAPP" }]);
    expect(await status()).toBe("READ");
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("deleting failed messages", () => {
  it("deletes one or all undelivered messages, and leaves received and delivered ones to admins", async () => {
    const admin = await userWithToken("ADMIN");
    const exec = await userWithToken("SALES_EXECUTIVE");
    const make = (data: { direction: "OUTBOUND" | "INBOUND"; status: "FAILED" | "SENT" | "RECEIVED"; body: string }) => prisma.message.create({ data: { conversationId, ...data, errorMessage: data.status === "FAILED" ? "(#10) test" : null } });
    const f1 = await make({ direction: "OUTBOUND", status: "FAILED", body: "fail one" });
    await make({ direction: "OUTBOUND", status: "FAILED", body: "fail two" });
    const sent = await make({ direction: "OUTBOUND", status: "SENT", body: "delivered" });
    const inbound = await make({ direction: "INBOUND", status: "RECEIVED", body: "patient" });

    expect((await request(app).delete(`/api/conversations/${conversationId}/messages/${sent.id}`).set(exec.auth)).status).toBe(403);
    expect((await request(app).delete(`/api/conversations/${conversationId}/messages/${inbound.id}`).set(exec.auth)).status).toBe(403);

    const one = await request(app).delete(`/api/conversations/${conversationId}/messages/${f1.id}`).set(admin.auth);
    expect(one.status).toBe(200);
    expect(one.body.data.deleted).toBe(1);
    const all = await request(app).delete(`/api/conversations/${conversationId}/messages/failed`).set(admin.auth);
    expect(all.body.data.deleted).toBe(1);
    expect(await prisma.message.count({ where: { conversationId, status: "FAILED" } })).toBe(0);
    expect(await prisma.message.count({ where: { id: { in: [sent.id, inbound.id] } } })).toBe(2);
    expect(await prisma.auditLog.count({ where: { action: "conversation.failed_messages.delete", entityId: conversationId } })).toBe(2);
  });
});

describe("deleting a received message", () => {
  it("erases its content everywhere, keeps the provider id and does not let an import restore it", async () => {
    const admin = await userWithToken("ADMIN");
    const externalId = `wamid.otp-${uid()}`;
    const m = await prisma.message.create({ data: { conversationId, direction: "INBOUND", kind: "MEDIA", body: "Your code is 482913", attachments: [{ name: "a.jpg" }], status: "RECEIVED", externalId } });
    await prisma.conversation.update({ where: { id: conversationId }, data: { lastMessagePreview: m.body } });

    expect((await request(app).delete(`/api/conversations/${conversationId}/messages/${m.id}`).set(admin.auth)).status).toBe(200);
    const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
    expect(conv.lastMessagePreview).toBe("Message deleted from CRM");

    const again = await storeHistoricalMessage({ channel: "WHATSAPP", externalEventId: externalId, threadId: conv.externalThreadId!, contactName: "Status Patient", contactHandle: conv.contactHandle!, body: "Your code is 482913", timestamp: m.createdAt });
    expect(again).toBe(false);
    expect(await prisma.message.findUniqueOrThrow({ where: { id: m.id } })).toMatchObject({ body: "Message deleted from CRM", attachments: null, kind: "TEXT", externalId });
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "conversation.message.delete", entityId: m.id } });
    expect(JSON.stringify(log)).not.toContain("482913");
  });
});
