import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/config/prisma.js";
import { realtime } from "../src/realtime/socket.js";
import { applyStatusUpdates } from "../src/services/integration.service.js";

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
