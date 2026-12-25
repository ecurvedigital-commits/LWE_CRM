import request from "supertest";
import { beforeAll, expect, it, vi } from "vitest";

const meta = vi.hoisted(() => ({ calls: 0, gone: false }));
vi.mock("../src/integrations/whatsapp.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/integrations/whatsapp.js")>()),
  fetchWhatsAppMedia: async () => {
    meta.calls++;
    if (meta.gone) throw new Error("Meta media download failed (404)");
    return { buffer: Buffer.from("photo-bytes"), mimeType: "image/jpeg" };
  },
}));
vi.mock("../src/services/integration.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/integration.service.js")>()),
  getCredentials: async () => ({ creds: { accessToken: "x", phoneNumberId: "1" } }),
}));

const { prisma } = await import("../src/config/prisma.js");
const { processInboundMessage } = await import("../src/services/integration.service.js");
const { processDueJobs } = await import("../src/services/job-queue.service.js");
const { scanWhatsAppMedia } = await import("../src/services/whatsapp-media.service.js");
const { app, userWithToken } = await import("./helpers.js");

const uid = () => Math.random().toString(36).slice(2, 10);
beforeAll(async () => { await prisma.job.updateMany({ where: { status: "QUEUED" }, data: { status: "CANCELLED" } }); });

it("keeps its own copy of a WhatsApp photo, so it opens after Meta has deleted it", async () => {
  const admin = await userWithToken("ADMIN");
  const phone = `9714${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
  const photo = async (mediaId: string) => {
    const id = `wamid.${uid()}`;
    await processInboundMessage({ channel: "WHATSAPP", externalEventId: id, threadId: phone, contactName: "Photo Sender", phone: `+${phone}`, body: "[image]", kind: "MEDIA", attachments: [{ name: "image", mimeType: "image/jpeg", providerMediaId: mediaId }], timestamp: new Date() });
    return request(app).get(`/api/channels/whatsapp/messages/${id}/media/${mediaId}`).set(admin.auth);
  };
  const saved = `m-${uid()}`;
  meta.gone = false;
  const first = await photo(saved);
  expect(first.status).toBe(200);
  expect(first.headers["content-type"]).toBe("image/jpeg");

  // Never opened by staff: the background job keeps the copy.
  const unopened = `m-${uid()}`;
  const id = `wamid.${uid()}`;
  await processInboundMessage({ channel: "WHATSAPP", externalEventId: id, threadId: phone, contactName: "Photo Sender", phone: `+${phone}`, body: "[image]", kind: "MEDIA", attachments: [{ name: "image", mimeType: "image/jpeg", providerMediaId: unopened }], timestamp: new Date() });
  expect(await scanWhatsAppMedia()).toBeGreaterThan(0);
  expect(await scanWhatsAppMedia()).toBe(0);
  for (let i = 0; i < 10 && (await processDueJobs(50)) > 0; i++) { /* run the queue */ }

  meta.gone = true;
  const calls = meta.calls;
  const later = await request(app).get(`/api/channels/whatsapp/messages/${id}/media/${unopened}`).set(admin.auth);
  expect(later.status).toBe(200);
  expect(Buffer.from(later.body).toString()).toBe("photo-bytes");
  expect(meta.calls).toBe(calls);

  const lost = await photo(`m-${uid()}`);
  expect(lost.status).toBe(400);
  expect(lost.body.error.message).toContain("7 days");
});
