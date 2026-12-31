import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/config/prisma.js";
import { ensureAutomationDefaults } from "../src/services/automation/rules.js";
import { patientLanguage } from "../src/services/template-language.service.js";
import { pickAutomationTemplate } from "../src/services/template.service.js";
import { app, sourceId, userWithToken } from "./helpers.js";

const uid = () => Math.random().toString(36).slice(2, 10);
const ago = (min: number) => new Date(Date.now() - min * 60_000);
let admin: Awaited<ReturnType<typeof userWithToken>>;
beforeAll(async () => { admin = await userWithToken("ADMIN"); await ensureAutomationDefaults(); });

describe("inbox order", () => {
  const tag = `order-${uid()}`;
  const make = (n: string, unreadCount: number, minutes: number) => prisma.conversation.create({ data: { channel: "WHATSAPP", externalThreadId: `${tag}-${n}`, contactName: `${tag} ${n}`, unreadCount, lastMessageAt: ago(minutes), lastInboundAt: ago(minutes) } });
  const names = async (q: object) => { const r = await request(app).get("/api/conversations").query({ search: tag, ...q }).set(admin.auth).expect(200); return { names: r.body.data.map((c: { contactName: string }) => c.contactName.split(" ")[1]) as string[], meta: r.body.meta }; };
  beforeAll(async () => { await make("read-new", 0, 5); await make("unread-old", 2, 60 * 24 * 9); await make("read-old", 0, 90); await make("unread-new", 1, 60); await make("read-mid", 0, 30); });
  afterAll(() => prisma.conversation.deleteMany({ where: { externalThreadId: { startsWith: tag } } }));

  it("puts unread chats first, however old, then the newest", async () => {
    expect((await names({ pageSize: 100 })).names).toEqual(["unread-new", "unread-old", "read-new", "read-mid", "read-old"]);
  });
  it("keeps that order over pages, without repeats or gaps", async () => {
    const pages = [];
    for (const page of [1, 2, 3, 4]) pages.push(await names({ page, pageSize: 2 }));
    expect(pages.map((p) => p.names)).toEqual([["unread-new", "unread-old"], ["read-new", "read-mid"], ["read-old"], []]);
    expect(pages[0].meta).toMatchObject({ total: 5, totalPages: 3 });
    expect((await names({ page: 1, pageSize: 3 })).names).toEqual(["unread-new", "unread-old", "read-new"]);
  });
  it("still filters unread, and a chat drops down once it is opened", async () => {
    expect((await names({ unread: true, pageSize: 100 })).names).toEqual(["unread-new", "unread-old"]);
    const c = await prisma.conversation.findFirstOrThrow({ where: { externalThreadId: `${tag}-unread-old` } });
    await request(app).get(`/api/conversations/${c.id}/messages`).set(admin.auth).expect(200);
    expect((await names({ pageSize: 100 })).names).toEqual(["unread-new", "read-new", "read-mid", "read-old", "unread-old"]);
  });
});

describe("language of a patient", () => {
  it("follows the latest messages on the channel, then other channels, then the record, then the enquiry", async () => {
    const res = await request(app).post("/api/leads").set(admin.auth).send({ patient: { fullName: "Language Test", phone: `+9196${Math.floor(1e7 + Math.random() * 8e7)}`, country: "India" }, sourceId: await sourceId() }).expect(201);
    const leadId = res.body.data.id as string;
    await prisma.lead.update({ where: { id: leadId }, data: { enquiry: "mujhe ghutne ka ilaaj karwana hai" } });
    expect(await patientLanguage(leadId, null, "WHATSAPP")).toBe("hi-latn");
    expect(await patientLanguage(leadId, "bn", "WHATSAPP")).toBe("bn");
    const say = async (channel: "WHATSAPP" | "GMAIL", body: string, min: number) => {
      const conv = await prisma.conversation.upsert({ where: { channel_externalThreadId: { channel, externalThreadId: `lang-${leadId}` } }, update: {}, create: { channel, externalThreadId: `lang-${leadId}`, contactName: "L", leadId } });
      return prisma.message.create({ data: { conversationId: conv.id, direction: "INBOUND", body, createdAt: ago(min) } });
    };
    await say("GMAIL", "I would like to know the cost of the surgery", 1);
    expect(await patientLanguage(leadId, "bn", "WHATSAPP")).toBe("en");
    await say("WHATSAPP", "kitna kharcha hoga?", 60);
    await say("WHATSAPP", "ok", 50); // says nothing about the language
    expect(await patientLanguage(leadId, "bn", "WHATSAPP")).toBe("hi-latn");
    expect(await patientLanguage(leadId, "bn", "GMAIL")).toBe("en");
    // What the AI read in a message is trusted over the word lists.
    const m = await say("WHATSAPP", "Bonjour, je voudrais un devis", 10);
    await prisma.aiAnalysis.create({ data: { messageId: m.id, leadId, conversationId: m.conversationId, language: "fr", intent: "x", urgency: "LOW", stage: "CONTACTED", summary: "x", confidence: 1, model: "test" } });
    expect(await patientLanguage(leadId, "bn", "WHATSAPP")).toBe("fr");
  });

  it("never picks Meta-approved text in another language for English", async () => {
    const t = await prisma.messageTemplate.create({ data: { name: `hinglish_${uid()}`, purpose: "WELCOME", channel: "WHATSAPP", language: "hi-latn", automationKey: "welcome_cab", metaStatus: "APPROVED", metaTemplateName: "x", versions: { create: { version: 1, body: "Hello {firstName}, kaise madad karein?" } } } });
    expect(await pickAutomationTemplate("welcome_cab", "WHATSAPP", "en", true)).toBeNull();
    expect((await pickAutomationTemplate("welcome_cab", "WHATSAPP", "hi-latn", true))?.template.id).toBe(t.id);
    await prisma.messageTemplate.delete({ where: { id: t.id } });
  });
});

describe("greeting of templates already in the database", () => {
  it("replaces only a leading Namaste, keeps staff edits, and leaves text Meta has alone", async () => {
    const find = (key: string, channel: "WHATSAPP" | "INSTAGRAM") => prisma.messageTemplate.findFirstOrThrow({ where: { automationKey: key, channel, language: "en" }, include: { versions: true } });
    const body = async (id: string) => { const t = await prisma.messageTemplate.findUniqueOrThrow({ where: { id }, include: { versions: true } }); return t.versions.find((v) => v.version === t.currentVersion)!; };
    const edit = async (id: string, text: string) => prisma.messageTemplate.update({ where: { id }, data: { currentVersion: 50, versions: { create: { version: 50, body: text, createdById: admin.user.id } } } });
    const [ig, wa, other] = [await find("feedback_request", "INSTAGRAM"), await find("feedback_request", "WHATSAPP"), await find("review_invite", "INSTAGRAM")];
    await edit(ig.id, "namaste {firstName}, our own words. Namaste!");
    await edit(wa.id, "Namaste {firstName}, approved words.");
    await prisma.messageTemplate.update({ where: { id: wa.id }, data: { metaStatus: "APPROVED", metaTemplateName: "feedback" } });
    await edit(other.id, "Dear {firstName}, Namaste from us.");
    await ensureAutomationDefaults();
    await ensureAutomationDefaults();
    expect(await body(ig.id)).toMatchObject({ version: 51, body: "Hello {firstName}, our own words. Namaste!", createdById: admin.user.id });
    expect((await body(wa.id)).body).toBe("Namaste {firstName}, approved words.");
    expect((await body(other.id)).body).toBe("Dear {firstName}, Namaste from us.");
    await prisma.messageTemplate.deleteMany({ where: { id: { in: [ig.id, wa.id, other.id] } } });
    await ensureAutomationDefaults();
  });
});
