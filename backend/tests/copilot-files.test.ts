import fs from "node:fs";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Claude is a script (as in copilot.test.ts). Files, designs, templates and attachments in the CRM Assistant. */
type Step = { tools?: { name: string; input: Record<string, unknown> }[]; text?: string };
const script = vi.hoisted(() => ({ steps: [] as unknown[], seen: [] as { messages: { role: string; content: unknown }[] }[] }));
vi.mock("../src/services/ai-client.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/services/ai-client.service.js")>();
  return {
    ...real,
    aiModels: async () => ({ reply: "claude-sonnet-5-5", classify: "claude-haiku-5-5" }),
    callClaude: async (call: { messages: { role: string; content: unknown }[] }) => {
      script.seen.push(JSON.parse(JSON.stringify(call)));
      const step = (script.steps.shift() ?? { text: "ok" }) as Step;
      const usage = { inputTokens: 50, outputTokens: 10, costUsd: 0.0002 };
      if (step.tools) {
        const content = step.tools.map((t, i) => ({ type: "tool_use", id: `tu_${script.seen.length}_${i}`, name: t.name, input: t.input }));
        return { response: { model: "claude-sonnet-5-5", stop_reason: "tool_use", content }, usage };
      }
      return { response: { model: "claude-sonnet-5-5", stop_reason: "end_turn", content: [{ type: "text", text: step.text ?? "" }] }, usage };
    },
  };
});

const { prisma } = await import("../src/config/prisma.js");
const { adapters } = await import("../src/integrations/registry.js");
const { app, userWithToken, sourceId } = await import("./helpers.js");

// A real 1×1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");

let admin: Awaited<ReturnType<typeof userWithToken>>;
let other: Awaited<ReturnType<typeof userWithToken>>;
const outbox = { sent: [] as { channel: string; body: string; files: { name: string; mimeType: string; url?: string }[] }[] };
const SENDING = ["WHATSAPP", "GMAIL", "INSTAGRAM"] as const;
let saved: { channel: string; status: string }[] = [];

beforeAll(async () => {
  admin = await userWithToken("ADMIN");
  other = await userWithToken("ADMIN");
  saved = await prisma.channelConnection.findMany({ where: { channel: { in: [...SENDING] } }, select: { channel: true, status: true } });
  for (const channel of SENDING) {
    await prisma.channelConnection.upsert({ where: { channel }, update: { status: "CONNECTED" }, create: { channel, status: "CONNECTED" } });
    vi.spyOn(adapters[channel]! as { send: (...a: any[]) => Promise<unknown> }, "send").mockImplementation(async (_c: unknown, _t: unknown, body: string, files?: { name: string; mimeType: string; url?: string }[]) => {
      outbox.sent.push({ channel, body, files: (files ?? []).map((f) => ({ name: f.name, mimeType: f.mimeType, url: f.url })) });
      return { externalId: `test-${Math.random().toString(36).slice(2)}` };
    });
  }
});
afterAll(async () => {
  vi.restoreAllMocks();
  for (const channel of SENDING) {
    const before = saved.find((c) => c.channel === channel);
    if (before) await prisma.channelConnection.update({ where: { channel }, data: { status: before.status as "CONNECTED" } });
    else await prisma.channelConnection.delete({ where: { channel } }).catch(() => undefined);
  }
});
beforeEach(() => { script.steps = []; script.seen = []; outbox.sent = []; });

const uid = () => Math.random().toString(36).slice(2, 8);
async function makeLead() {
  const patient = await prisma.patient.create({ data: { code: `PT-CF-${uid()}`, fullName: `Files Patient ${uid()}`, phone: `+9715${Math.floor(1e7 + Math.random() * 8e7)}`, email: `files-${uid()}@example.com` } });
  return prisma.lead.create({ data: { code: `LD-CF-${uid()}`, patientId: patient.id, channel: "WHATSAPP", sourceId: await sourceId(), ownerId: admin.user.id, status: "CONTACTED" }, include: { patient: true } });
}
const uploadFile = (who: { auth: Record<string, string> }, buf: Buffer, name: string, type: string) =>
  request(app).post("/api/copilot/files").set(who.auth).attach("files", buf, { filename: name, contentType: type });
const chat = (who: { auth: Record<string, string> }, body: Record<string, unknown>) => request(app).post("/api/copilot/chat").set(who.auth).send(body);
const lastUserBlocks = () => {
  const msgs = script.seen[script.seen.length - 1].messages;
  return [...msgs].reverse().find((m) => m.role === "user")!.content as { type: string; text?: string; source?: { media_type: string } }[];
};

describe("files in the CRM Assistant", () => {
  it("sends an uploaded image and PDF to Claude, shows them in the chat, and keeps them private", async () => {
    const img = await uploadFile(admin, PNG, "passport.png", "image/png");
    expect(img.status).toBe(200);
    const pdf = await uploadFile(admin, PDF, "estimate.pdf", "application/pdf");
    script.steps = [{ text: "I can see the passport photo and the estimate." }];
    const r = await chat(admin, { message: "What is in these?", fileIds: [img.body.data[0].id, pdf.body.data[0].id] });
    expect(r.status).toBe(200);
    const blocks = lastUserBlocks();
    expect(blocks.some((b) => b.type === "image" && b.source?.media_type === "image/png")).toBe(true);
    expect(blocks.some((b) => b.type === "document")).toBe(true);
    expect(blocks.some((b) => b.text?.startsWith("<crm-file") && b.text.includes('readable="yes"'))).toBe(true);
    const files = r.body.data.items.filter((i: { role: string }) => i.role === "file");
    expect(files.map((f: { file: { name: string } }) => f.file.name)).toEqual(["passport.png", "estimate.pdf"]);

    // The stored history keeps only the tag, not the file's bytes.
    const stored = await prisma.copilotChat.findUniqueOrThrow({ where: { id: r.body.data.id } });
    expect(JSON.stringify(stored.messages)).not.toContain(PNG.toString("base64").slice(0, 30));

    expect((await request(app).get(`/api/copilot/files/${img.body.data[0].id}`).set(admin.auth)).status).toBe(200);
    expect((await request(app).get(`/api/copilot/files/${img.body.data[0].id}`).set(other.auth)).status).toBe(404);
    expect((await chat(other, { message: "hi", fileIds: [img.body.data[0].id] })).status).toBe(400);
  });

  it("rejects a file that is not what its name says", async () => {
    const r = await uploadFile(admin, Buffer.from("MZ not a png"), "photo.png", "image/png");
    expect(r.status).toBe(400);
  });

  it("makes a design, lets the browser render it, then sends it on WhatsApp after confirmation", async () => {
    const lead = await makeLead();
    script.steps = [
      { tools: [{ name: "create_design", input: { template: "advisory", headline: "OPD closed on 25 December", details: ["Reopens 26 Dec, 9 AM"], footer: "WhatsApp +91 90000 00000" } }] },
      { text: "Here is the design." },
    ];
    const first = await chat(admin, { message: "Make an OPD closure post" });
    expect(first.status).toBe(200);
    const design = first.body.data.items.find((i: { role: string }) => i.role === "design");
    expect(design.file).toMatchObject({ kind: "DESIGN", ready: false, spec: { template: "advisory", headline: "OPD closed on 25 December", brand: expect.any(String) } });
    const chatId = first.body.data.id;

    script.steps = [{ tools: [{ name: "send_message", input: { leads: [lead.code], channel: "WHATSAPP", message: "Dear {firstName}, please note our OPD timings.", attachments: [design.file.id], sendAt: ["now"] } }] }];
    const proposal = await chat(admin, { message: `Send it to ${lead.code}`, chatId });
    expect(proposal.body.data.pending.summary).toContain("Attachments:");

    // Confirming before the browser rendered it is refused, nothing is sent.
    script.steps = [{ text: "Waiting for the design." }];
    await request(app).post(`/api/copilot/chats/${chatId}/confirm`).set(admin.auth).send({ approve: true });
    expect(outbox.sent).toHaveLength(0);

    const rendered = await request(app).post(`/api/copilot/files/${design.file.id}/render`).set(admin.auth).attach("file", PNG, { filename: "design.png", contentType: "image/png" });
    expect(rendered.status).toBe(200);
    expect(rendered.body.data.ready).toBe(true);

    script.steps = [{ tools: [{ name: "send_message", input: { leads: [lead.code], channel: "WHATSAPP", message: "Dear {firstName}, please note our OPD timings.", attachments: [design.file.id], sendAt: ["now"] } }] }];
    await chat(admin, { message: "Send it now", chatId });
    script.steps = [{ text: "Sent." }];
    const done = await request(app).post(`/api/copilot/chats/${chatId}/confirm`).set(admin.auth).send({ approve: true });
    expect(done.status).toBe(200);
    expect(outbox.sent).toHaveLength(1);
    expect(outbox.sent[0]).toMatchObject({ channel: "WHATSAPP", body: `Dear ${lead.patient.fullName.split(" ")[0]}, please note our OPD timings.` });
    expect(outbox.sent[0].files[0].mimeType).toBe("image/png");
    // The sent file is filed in the patient's documents.
    expect(await prisma.patientDocument.count({ where: { patientId: lead.patientId, mimeType: "image/png" } })).toBe(1);
  });

  it("puts text on the user's own uploaded image (custom_background)", async () => {
    const bg = await uploadFile(admin, PNG, "diwali-poster.png", "image/png");
    script.steps = [{ tools: [{ name: "create_design", input: { template: "custom_background", backgroundFile: bg.body.data[0].id, headline: "Happy Diwali", textPosition: "bottom", textColor: "light" } }] }, { text: "Done." }];
    const r = await chat(admin, { message: "Write Happy Diwali on my poster", fileIds: [bg.body.data[0].id] });
    const design = r.body.data.items.find((i: { role: string }) => i.role === "design");
    expect(design.file.spec).toMatchObject({ template: "custom_background", backgroundFile: bg.body.data[0].id });
  });

  it("sends a saved text template by email, filled in per lead", async () => {
    const lead = await makeLead();
    const tpl = await prisma.messageTemplate.create({
      data: { name: `Report reminder ${uid()}`, purpose: "FOLLOW_UP", channel: "GMAIL", language: "en", versions: { create: { version: 1, body: "Dear {firstName}, please share your latest reports. Team LWE" } } },
    });
    script.steps = [{ tools: [{ name: "list_templates", input: { channel: "GMAIL" } }] }, { tools: [{ name: "send_message", input: { leads: [lead.code], channel: "GMAIL", template: tpl.id, sendAt: ["now"] } }] }];
    const proposal = await chat(admin, { message: "Send the report reminder template" });
    const listed = JSON.stringify(script.seen[1].messages);
    expect(listed).toContain(tpl.name);
    expect(proposal.body.data.pending.summary).toContain(`Template: ${tpl.name}`);
    script.steps = [{ text: "Sent." }];
    await request(app).post(`/api/copilot/chats/${proposal.body.data.id}/confirm`).set(admin.auth).send({ approve: true });
    expect(outbox.sent[0]).toMatchObject({ channel: "GMAIL", body: `Dear ${lead.patient.fullName.split(" ")[0]}, please share your latest reports. Team LWE` });
  });

  it("refuses files a channel cannot take (two files on WhatsApp, a PDF on Instagram)", async () => {
    const lead = await makeLead();
    const a = await uploadFile(admin, PDF, "a.pdf", "application/pdf");
    const b = await uploadFile(admin, PDF, "b.pdf", "application/pdf");
    script.steps = [{ tools: [{ name: "send_message", input: { leads: [lead.code], channel: "WHATSAPP", message: "Files", attachments: [a.body.data[0].id, b.body.data[0].id], sendAt: ["now"] } }] }, { text: "WhatsApp takes one file." }];
    const r = await chat(admin, { message: "send both" });
    expect(r.body.data.pending).toBeNull();
    expect(JSON.stringify(script.seen[1].messages)).toContain("WhatsApp sends one file per message");
  });

  it("deleting a chat removes its files", async () => {
    const f = await uploadFile(admin, PNG, "tmp.png", "image/png");
    script.steps = [{ text: "Got it." }];
    const r = await chat(admin, { message: "look", fileIds: [f.body.data[0].id] });
    const row = await prisma.assistantFile.findUniqueOrThrow({ where: { id: f.body.data[0].id } });
    await request(app).delete(`/api/copilot/chats/${r.body.data.id}`).set(admin.auth);
    expect(await prisma.assistantFile.findUnique({ where: { id: row.id } })).toBeNull();
    const { uploadDir } = await import("../src/middleware/upload.js");
    await new Promise((ok) => setTimeout(ok, 50));
    expect(fs.existsSync(`${uploadDir}/${row.storageKey}`)).toBe(false);
  });
});

describe("Instagram attachments go by a signed link", () => {
  it("serves the file at the signed link and refuses a tampered one", async () => {
    const { signedFileUrl } = await import("../src/services/assistant-files.service.js");
    const { uploadDir } = await import("../src/middleware/upload.js");
    const key = `ig-test-${uid()}.png`;
    fs.writeFileSync(`${uploadDir}/${key}`, PNG);
    const url = signedFileUrl({ path: `${uploadDir}/${key}`, name: "x.png", mimeType: "image/png", size: PNG.length });
    const pathPart = new URL(url).pathname;
    const ok = await request(app).get(pathPart);
    expect(ok.status).toBe(200);
    expect(ok.headers["content-type"]).toContain("image/png");
    const bad = await request(app).get(pathPart.replace(/.$/, (c) => (c === "a" ? "b" : "a")));
    expect(bad.status).toBe(404);
    fs.rmSync(`${uploadDir}/${key}`);
  });
});
