import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Follow-up attachments, and messages the patient asked for ("message me in two days"). Claude is a script. */
const script = vi.hoisted(() => ({ tools: [] as { name: string; input: Record<string, unknown> }[], prompt: "" }));
vi.mock("../src/services/ai-client.service.js", async (orig) => ({
  ...(await orig<typeof import("../src/services/ai-client.service.js")>()),
  aiConfigured: async () => true,
  callClaude: async (call: { tools?: unknown[]; messages: unknown[] }) => {
    const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
    if (!call.tools) {
      const a = { language: "en", intent: "GENERAL_QUESTION", urgency: "LOW", stage: "CONTACTED", summary: "Asks to be messaged later.", confidence: 0.9, interested: false, handoff_reasons: [], contact_name: null, company_name: null, low_risk_question: true };
      return { response: { model: "m", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(a) }] }, usage };
    }
    script.prompt = JSON.stringify(call.messages[0]);
    const tools = [...script.tools, { name: "submit_reply", input: { body: "Sure, we will message you then.", language: "en", risk_level: "LOW", knowledge_ids: [] } }];
    return { response: { model: "m", stop_reason: "tool_use", content: tools.map((t, i) => ({ type: "tool_use", id: `t${i}`, ...t })) }, usage };
  },
}));
const template = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => ({ externalId: `wamid.${Math.random()}` })));
vi.mock("../src/integrations/whatsapp.js", async (orig) => ({ ...(await orig<typeof import("../src/integrations/whatsapp.js")>()), sendWhatsAppTemplate: template }));

const { prisma } = await import("../src/config/prisma.js");
const { adapters } = await import("../src/integrations/registry.js");
const { registerAiJobs } = await import("../src/services/ai-assistant.service.js");
const { updateAiSettings } = await import("../src/services/ai-settings.service.js");
const { ensureAutomationDefaults } = await import("../src/services/automation/rules.js");
const { localDateKey, zonedParts, zonedToUtc } = await import("../src/services/automation/conditions.js");
const { planFollowUps, ensureDefaultRules } = await import("../src/services/followup-engine.service.js");
const { sendDueAutoMessages, sendFollowUpMessage } = await import("../src/services/followup-message.service.js");
const { processInboundMessage } = await import("../src/services/integration.service.js");
const { processDueJobs } = await import("../src/services/job-queue.service.js");
const { app, userWithToken } = await import("./helpers.js");

const DAY = 86_400_000;
const TZ = "Africa/Nairobi";
const uid = () => Math.random().toString(36).slice(2, 10);
const phoneNo = () => `2547${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
const CHANNELS = ["GMAIL", "WHATSAPP"] as const;
const sent: { channel: string; body: string; files: string[] }[] = [];
const before = new Map<string, string | undefined>();
let admin: Awaited<ReturnType<typeof userWithToken>>;

const drain = async () => { for (let i = 0; i < 10 && (await processDueJobs(50)) > 0; i++) { /* next */ } };
const say = (phone: string, body: string) => processInboundMessage({ channel: "WHATSAPP", externalEventId: `wamid.${uid()}`, threadId: phone, contactName: "Later Test", contactHandle: `+${phone}`, phone: `+${phone}`, body, timestamp: new Date() });
async function makeLead(aiMode: "AUTO" | "DRAFT" = "AUTO") {
  const phone = phoneNo();
  const patient = await prisma.patient.create({ data: { code: `PT-F${uid()}`, fullName: "Later Test", phone: `+${phone}`, whatsappNumber: `+${phone}`, email: `later.${uid()}@test.local`, country: "Kenya" } });
  const lead = await prisma.lead.create({ data: { code: `LD-F${uid()}`, patientId: patient.id, channel: "WHATSAPP", status: "CONTACTED", aiMode, ownerId: admin.user.id } });
  const conv = await prisma.conversation.create({ data: { channel: "WHATSAPP", externalThreadId: phone, patientId: patient.id, leadId: lead.id, contactName: patient.fullName, contactHandle: `+${phone}` } });
  return { phone, patient, lead, conv };
}
const inDays = (n: number) => localDateKey(new Date(Date.now() + n * DAY), TZ);
const schedule = (date: string, time = "") => ({ name: "schedule_message", input: { date, time, message: "Hello, writing as you asked." } });
const requests = (leadId: string) => prisma.followUp.findMany({ where: { leadId, source: "PATIENT" } });

beforeAll(async () => {
  registerAiJobs();
  admin = await userWithToken("ADMIN");
  await ensureAutomationDefaults();
  await ensureDefaultRules();
  for (const channel of CHANNELS) {
    before.set(channel, (await prisma.channelConnection.findUnique({ where: { channel } }))?.status);
    await prisma.channelConnection.upsert({ where: { channel }, update: { status: "CONNECTED" }, create: { channel, status: "CONNECTED" } });
    vi.spyOn(adapters[channel]! as { send: (...a: any[]) => Promise<unknown> }, "send").mockImplementation(async (_c: unknown, _t: unknown, body: string, files?: { name: string }[]) => {
      sent.push({ channel, body, files: (files ?? []).map((f) => f.name) });
      return { externalId: uid() };
    });
  }
});
beforeEach(async () => {
  await prisma.job.updateMany({ where: { status: "QUEUED" }, data: { status: "CANCELLED" } });
  await prisma.followUp.updateMany({ where: { status: "PENDING" }, data: { status: "CANCELLED" } });
  await updateAiSettings({ globalPause: false, dryRun: false, sendWindowStart: 0, sendWindowEnd: 24 }, admin.user.id);
  sent.length = 0; template.mockClear(); script.tools = [];
});
afterAll(async () => {
  vi.restoreAllMocks();
  await updateAiSettings({ dryRun: true }, admin.user.id);
  await prisma.messageTemplate.updateMany({ where: { automationKey: "requested_message" }, data: { metaStatus: "NOT_SUBMITTED", metaTemplateName: null } });
  for (const channel of CHANNELS) await prisma.channelConnection.update({ where: { channel }, data: { status: (before.get(channel) ?? "NOT_CONFIGURED") as "CONNECTED" } });
});

describe("messages the patient asked for", () => {
  it("turns a wall-clock time into the right moment, across daylight saving", () => {
    expect(zonedToUtc("2026-12-27", 10 * 60, "Asia/Kolkata").toISOString()).toBe("2026-12-27T04:30:00.000Z");
    expect(zonedToUtc("2026-07-01", 9 * 60, "Europe/London").toISOString()).toBe("2026-07-01T08:00:00.000Z");
  });

  it("schedules the message, keeps it when the patient replies again, and moves it when they change the day", async () => {
    const { lead, phone } = await makeLead();
    script.tools = [schedule(inDays(2), "10:30")];
    await say(phone, "I am busy, message me after 2 days at 10:30");
    await drain();
    expect(script.prompt).toContain(`${inDays(0)}`);
    let [fu, ...rest] = await requests(lead.id);
    expect(rest).toHaveLength(0);
    expect(fu).toMatchObject({ status: "PENDING", autoSend: true, sendChannel: "WHATSAPP", message: "Hello, writing as you asked." });
    expect(localDateKey(fu.dueAt, TZ)).toBe(inDays(2));
    expect(zonedParts(fu.dueAt, TZ).minutes).toBe(630);

    script.tools = [];
    await say(phone, "ok thanks");
    await drain();
    expect((await requests(lead.id))[0].status).toBe("PENDING");

    script.tools = [schedule(inDays(3))];
    await say(phone, "make it 3 days");
    await drain();
    [fu, ...rest] = await requests(lead.id);
    expect(rest).toHaveLength(0);
    expect(localDateKey(fu.dueAt, TZ)).toBe(inDays(3));

    script.tools = [{ name: "cancel_scheduled_message", input: { reason: "No longer wanted" } }];
    await say(phone, "no need to message me later");
    await drain();
    expect((await requests(lead.id))[0].status).toBe("CANCELLED");
  });

  it("refuses a past date, and only makes a staff reminder when the AI may not answer by itself", async () => {
    const past = await makeLead();
    script.tools = [schedule("2020-01-01", "10:00")];
    await say(past.phone, "message me later");
    await drain();
    expect(await requests(past.lead.id)).toHaveLength(0);

    const draft = await makeLead("DRAFT");
    script.tools = [schedule(inDays(2))];
    await say(draft.phone, "message me in 2 days");
    await drain();
    expect((await requests(draft.lead.id))[0]).toMatchObject({ autoSend: false, status: "PENDING" });
  });

  it("days later uses the approved template, and reports the reason instead of a false 'sent' without one", async () => {
    const { lead, conv } = await makeLead();
    await prisma.conversation.update({ where: { id: conv.id }, data: { lastInboundAt: new Date(Date.now() - 2 * DAY) } });
    const make = (source: string) => prisma.followUp.create({ data: { leadId: lead.id, dueAt: new Date(Date.now() - 1000), autoSend: true, sendChannel: "WHATSAPP", message: "Hi", source } });
    const first = await make("PATIENT");
    await sendDueAutoMessages();
    const failed = await prisma.followUp.findUniqueOrThrow({ where: { id: first.id } });
    expect(failed).toMatchObject({ status: "PENDING", autoSendAttempts: 1 });
    expect(failed.autoSendError).toContain("template approved by Meta");
    expect(sent).toHaveLength(0);

    await prisma.messageTemplate.updateMany({ where: { automationKey: "requested_message", channel: "WHATSAPP" }, data: { active: true, metaStatus: "APPROVED", metaTemplateName: "requested_message" } });
    expect((await sendFollowUpMessage(first.id, null)).ok).toBe(true);
    expect(template).toHaveBeenCalledTimes(1);
    // A staff-written text is never swapped for a template.
    expect((await sendFollowUpMessage((await make("MANUAL")).id, null)).ok).toBe(false);
    expect(template).toHaveBeenCalledTimes(1);
  });

  it("holds back routine follow-ups while the patient's own time is pending, and sends nothing in dry run", async () => {
    const a = await makeLead();
    const b = await makeLead();
    for (const { conv } of [a, b]) {
      await prisma.message.create({ data: { conversationId: conv.id, direction: "INBOUND", body: "Hi", status: "RECEIVED", createdAt: new Date(Date.now() - 1.2 * DAY) } });
      await prisma.message.create({ data: { conversationId: conv.id, direction: "OUTBOUND", body: "Sure", status: "SENT", createdAt: new Date(Date.now() - 1.1 * DAY) } });
    }
    const fu = await prisma.followUp.create({ data: { leadId: a.lead.id, dueAt: new Date(Date.now() + DAY), autoSend: true, sendChannel: "WHATSAPP", message: "Hi", source: "PATIENT" } });
    await planFollowUps();
    const routine = (leadId: string) => prisma.job.count({ where: { type: "fu.send", payload: { path: ["leadId"], equals: leadId } } });
    expect(await routine(a.lead.id)).toBe(0);
    expect(await routine(b.lead.id)).toBe(1);

    await updateAiSettings({ dryRun: true }, admin.user.id);
    await prisma.followUp.update({ where: { id: fu.id }, data: { dueAt: new Date() } });
    await sendDueAutoMessages();
    expect(await prisma.followUp.findUniqueOrThrow({ where: { id: fu.id } })).toMatchObject({ status: "COMPLETED", autoSentAt: null });
    expect(sent).toHaveLength(0);
  });
});

describe("follow-up attachments", () => {
  const upload = (user: typeof admin, name: string) => request(app).post("/api/followups/files").set(user.auth).attach("files", Buffer.from("%PDF-1.4 test"), { filename: name, contentType: "application/pdf" });

  it("uploads, schedules, edits and sends files with a follow-up", async () => {
    const { lead, conv } = await makeLead();
    const [a, b] = [(await upload(admin, "plan.pdf").expect(201)).body.data[0], (await upload(admin, "visa.pdf").expect(201)).body.data[0]];
    const dueAt = new Date(Date.now() + DAY).toISOString();
    const res = await request(app).post("/api/followups").set(admin.auth).send({ leadId: lead.id, autoSend: true, schedule: [
      { dueAt, sendChannel: "GMAIL", message: "Files", attachments: [a.id, b.id] },
      { dueAt: new Date(Date.now() + 2 * DAY).toISOString(), sendChannel: "WHATSAPP", attachments: [a.id] },
    ] }).expect(201);
    const [mail, wa] = res.body.data;
    expect(mail.attachments.map((x: { name: string }) => x.name)).toEqual(["plan.pdf", "visa.pdf"]);

    // Changing only the time keeps the files; removing one keeps the other.
    const moved = await request(app).put(`/api/followups/${mail.id}`).set(admin.auth).send({ dueAt: new Date(Date.now() + 3 * DAY).toISOString() }).expect(200);
    expect(moved.body.data.attachments).toHaveLength(2);
    const fewer = await request(app).put(`/api/followups/${mail.id}`).set(admin.auth).send({ attachments: [b.id] }).expect(200);
    expect(fewer.body.data.attachments.map((x: { name: string }) => x.name)).toEqual(["visa.pdf"]);

    await request(app).post(`/api/followups/${mail.id}/send-now`).set(admin.auth).expect(200);
    await prisma.conversation.update({ where: { id: conv.id }, data: { lastInboundAt: new Date() } });
    await request(app).post(`/api/followups/${wa.id}/send-now`).set(admin.auth).expect(200);
    expect(sent.map((s) => [s.channel, s.files])).toEqual([["GMAIL", ["visa.pdf"]], ["WHATSAPP", ["plan.pdf"]]]);
  });

  it("rejects too many WhatsApp files, other people's files and empty messages", async () => {
    const { lead } = await makeLead();
    const ids = [(await upload(admin, "a.pdf")).body.data[0].id, (await upload(admin, "b.pdf")).body.data[0].id];
    const other = await userWithToken("ADMIN");
    const post = (user: typeof admin, body: Record<string, unknown>) => request(app).post("/api/followups").set(user.auth).send({ leadId: lead.id, autoSend: true, sendChannel: "WHATSAPP", dueAt: new Date(Date.now() + DAY).toISOString(), ...body });
    await post(admin, { message: "Hi", attachments: ids }).expect(400);
    await post(other, { message: "Hi", attachments: [ids[0]] }).expect(400);
    await post(admin, {}).expect(422);
  });
});
