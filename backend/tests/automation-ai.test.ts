import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Claude is mocked: each feature is recognised by its system prompt and gets a fixed, schema-valid answer.
const script = vi.hoisted(() => ({
  extraction: {} as Record<string, unknown>,
  calls: [] as string[],
  configured: true,
  mode: "ok" as "ok" | "refuse" | "garbage",
}));
vi.mock("../src/services/ai-client.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/services/ai-client.service.js")>();
  return {
    ...real,
    aiConfigured: async () => script.configured,
    callClaude: async (call: { system: string }) => {
      const usage = { inputTokens: 100, outputTokens: 20, costUsd: 0.0002 };
      const reply = (obj: unknown) => ({ response: { model: "claude-haiku-5-5", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(obj) }] }, usage });
      if (call.system.includes("extract the enquiry details")) {
        script.calls.push("extract");
        if (script.mode === "refuse") throw new real.AiRefusalError("declined");
        if (script.mode === "garbage") return reply({ unexpected: true });
        return reply(script.extraction);
      }
      if (call.system.includes("suggest 2 or 3 alternative replies")) {
        script.calls.push("suggest");
        return reply({ suggestions: [{ text: "Hello, thank you for your message. Could you share your latest reports?", tone: "friendly" }, { text: "Thanks! Please send your reports.", tone: "concise" }] });
      }
      if (call.system.includes("written part of a treatment plan")) {
        script.calls.push("plan");
        return reply({ overview: "The surgeon replaces the worn knee joint surfaces.", expected_stay_days: 10, documents_needed: ["Recent X-ray"], inclusions: ["Surgeon fees"], exclusions: ["Flights"] });
      }
      throw new Error(`Unexpected Claude call: ${call.system.slice(0, 60)}`);
    },
  };
});

const { prisma } = await import("../src/config/prisma.js");
const { flushAutomationEvents } = await import("../src/services/automation/index.js");
const { updateAutomationSettings, clearAutomationSettingsCache } = await import("../src/services/automation/settings.js");
const { updateAiSettings } = await import("../src/services/ai-settings.service.js");
const { processInboundMessage } = await import("../src/services/integration.service.js");
const { processDueJobs } = await import("../src/services/job-queue.service.js");
const { app, sourceId, userWithToken } = await import("./helpers.js");

const uid = () => Math.random().toString(36).slice(2, 10);
const phoneNo = () => `9715${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
const baseExtraction = {
  treatment: null, treatment_sought_text: null, patient_age: null, gender: null, country: null, city: null, preferred_hospital: null, preferred_doctor: null,
  preferred_city: null, budget_amount: null, budget_currency: null, treatment_timing: null, attendants: null, reports_available: null,
  needs_invitation_letter: null, has_passport: null, language: null, urgency: null, intent_score: 50, score_reason: "Asked about treatment.",
};

async function settle() {
  for (let i = 0; i < 10; i++) {
    await flushAutomationEvents();
    if ((await processDueJobs(50)) === 0) break;
  }
  await flushAutomationEvents();
}
/** Makes queued jobs due now (welcome, contact ask and AI extraction wait a little in production). */
const dueNow = (leadId: string) => prisma.job.updateMany({ where: { status: "QUEUED", entityId: leadId }, data: { runAt: new Date() } });

let admin: Awaited<ReturnType<typeof userWithToken>>;
let treatmentName: string;

beforeAll(async () => {
  admin = await userWithToken("ADMIN");
  await updateAiSettings({ globalPause: false, dryRun: true, sendWindowStart: 0, sendWindowEnd: 24 }, admin.user.id);
  await updateAutomationSettings({ officeHours: { timezone: "Asia/Kolkata", days: [0, 1, 2, 3, 4, 5, 6], start: "00:00", end: "23:59", holidays: [] }, welcome: { delaySeconds: 0 } }, admin.user.id);
  clearAutomationSettingsCache();
  treatmentName = `Knee Replacement ${uid()}`;
  await prisma.treatment.create({ data: { name: treatmentName, category: "Orthopedics", avgCostInr: 300000 } });
});
afterAll(async () => {
  await prisma.automationSettings.deleteMany({});
  clearAutomationSettingsCache();
});
beforeEach(() => { script.mode = "ok"; script.configured = true; script.calls = []; script.extraction = { ...baseExtraction }; });

async function whatsappLead(text: string) {
  const phone = phoneNo();
  await processInboundMessage({ channel: "WHATSAPP", externalEventId: `wamid.${uid()}`, threadId: phone, contactName: "Omar Test", contactHandle: `+${phone}`, phone: `+${phone}`, body: text, timestamp: new Date() });
  await flushAutomationEvents();
  return prisma.lead.findFirstOrThrow({ where: { patient: { phone: `+${phone}` } }, include: { patient: true } });
}

describe("AI extraction and scoring", () => {
  it("fills empty details, keeps what a person entered, and scores the lead", async () => {
    const lead = await whatsappLead(`I need a ${treatmentName}, I am in Nairobi, Kenya and want to come next month`);
    await prisma.patient.update({ where: { id: lead.patientId }, data: { city: "Mombasa" } }); // entered by staff
    script.extraction = { ...baseExtraction, treatment: treatmentName, country: "Kenya", city: "Nairobi", language: "en", treatment_timing: "as soon as possible", reports_available: true, intent_score: 90, score_reason: "Clear treatment and timing." };

    const res = await request(app).post(`/api/leads/${lead.id}/ai-analyze`).set(admin.auth).expect(200);
    expect(res.body.data.leadTier).toBeDefined();
    const after = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, include: { patient: true, treatment: true } });
    expect(after.treatment?.name).toBe(treatmentName);
    expect(after.patient.country).toBe("Kenya");
    expect(after.patient.city).toBe("Mombasa"); // never overwritten
    const fields = (after.aiExtracted as { fields: Record<string, { source: string }> }).fields;
    expect(fields.city.source).toBe("HUMAN");
    expect(fields.treatmentId.source).toBe("AI");
    expect(after.leadScore).toBeGreaterThan(0);
    expect(after.leadScoreReason).toMatch(/Clear treatment/);
  });

  it("raises priority for hot leads only when a person has not chosen it", async () => {
    const lead = await whatsappLead("Hello");
    await prisma.patientDocument.create({ data: { patientId: lead.patientId, leadId: lead.id, type: "MEDICAL_REPORT", fileName: "mri.pdf", mimeType: "application/pdf", sizeBytes: 10, storageKey: `test-${uid()}.pdf` } });
    script.extraction = { ...baseExtraction, treatment: treatmentName, country: "Kenya", treatment_timing: "asap", reports_available: true, budget_amount: 5000, budget_currency: "USD", intent_score: 100, score_reason: "Ready to travel." };
    await request(app).post(`/api/leads/${lead.id}/ai-analyze`).set(admin.auth).expect(200);
    const hot = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(hot.leadTier).toBe("HOT");
    expect(hot.priority).toBe("HIGH");

    // Staff set it to LOW: the next analysis leaves it alone.
    await prisma.lead.update({ where: { id: lead.id }, data: { priority: "LOW" } });
    await request(app).post(`/api/leads/${lead.id}/ai-analyze`).set(admin.auth).expect(200);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).priority).toBe("LOW");
  });

  it("scores with rules only when Claude is not connected", async () => {
    const lead = await whatsappLead("Hi there");
    script.configured = false;
    await request(app).post(`/api/leads/${lead.id}/ai-analyze`).set(admin.auth).expect(200);
    const after = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(after.leadScore).not.toBeNull();
    expect(script.calls).toHaveLength(0);
    const run = await prisma.automationRun.findFirst({ where: { leadId: lead.id, trigger: "MANUAL" }, orderBy: { createdAt: "desc" } });
    expect(run?.summary).toMatch(/not connected/);
  });

  it("changes nothing when Claude declines or returns something unusable", async () => {
    const lead = await whatsappLead("Hello again");
    script.mode = "refuse";
    const declined = await request(app).post(`/api/leads/${lead.id}/ai-analyze`).set(admin.auth).expect(200);
    expect(declined.body.data.result.filled).toEqual([]);
    const run = await prisma.automationRun.findFirst({ where: { leadId: lead.id, trigger: "MANUAL" }, orderBy: { createdAt: "desc" } });
    expect(run?.summary).toMatch(/declined/);

    script.mode = "garbage";
    const before = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, include: { patient: true } });
    const bad = await request(app).post(`/api/leads/${lead.id}/ai-analyze`).set(admin.auth);
    expect(bad.status).toBe(502);
    const after = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, include: { patient: true } });
    expect(after.patient.country).toBe(before.patient.country);
    expect(after.treatmentId).toBe(before.treatmentId);
  });

  it("queues one debounced analysis per lead per hour", async () => {
    const lead = await whatsappLead("First message");
    const phone = lead.patient.phone!.slice(1);
    await processInboundMessage({ channel: "WHATSAPP", externalEventId: `wamid.${uid()}`, threadId: phone, contactName: "Omar Test", contactHandle: `+${phone}`, phone: `+${phone}`, body: "Second", timestamp: new Date() });
    await flushAutomationEvents();
    expect(await prisma.job.count({ where: { type: "auto.ai_extract", entityId: lead.id } })).toBe(1);
    await dueNow(lead.id);
    script.extraction = { ...baseExtraction, country: "Oman" };
    await settle();
    expect((await prisma.patient.findUniqueOrThrow({ where: { id: lead.patientId } })).country).toBe("Oman");
  });
});

describe("missing contact", () => {
  async function instagramLead() {
    const psid = `ig${uid()}`;
    await processInboundMessage({ channel: "INSTAGRAM", externalEventId: `ig.${uid()}`, threadId: psid, contactName: "Lina Test", contactHandle: psid, body: "Hi, I want details about knee surgery", timestamp: new Date() });
    await flushAutomationEvents();
    const conv = await prisma.conversation.findFirstOrThrow({ where: { channel: "INSTAGRAM", externalThreadId: psid } });
    return { psid, lead: await prisma.lead.findUniqueOrThrow({ where: { id: conv.leadId! }, include: { patient: true } }) };
  }
  const reply = (psid: string, body: string) => processInboundMessage({ channel: "INSTAGRAM", externalEventId: `ig.${uid()}`, threadId: psid, contactName: "Lina Test", contactHandle: psid, body, timestamp: new Date() });

  it("asks for a WhatsApp number and saves the one in the reply", async () => {
    const { psid, lead } = await instagramLead();
    await dueNow(lead.id);
    await settle();
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).contactRequestedAt).not.toBeNull();
    const number = `+9715${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
    await reply(psid, `Sure, it is ${number.slice(0, 4)} ${number.slice(4, 7)} ${number.slice(7)}`);
    await flushAutomationEvents();
    expect((await prisma.patient.findUniqueOrThrow({ where: { id: lead.patientId } })).whatsappNumber).toBe(number);
  });

  it("asks a person before merging when the number belongs to another patient", async () => {
    const existing = await request(app).post("/api/leads").set(admin.auth).send({ patient: { fullName: "Existing Patient", phone: `+${phoneNo()}`, country: "UAE" }, sourceId: await sourceId() }).expect(201);
    const existingPatient = await prisma.patient.findUniqueOrThrow({ where: { id: existing.body.data.patientId } });
    const { psid, lead } = await instagramLead();
    await prisma.lead.update({ where: { id: lead.id }, data: { contactRequestedAt: new Date() } });
    await reply(psid, `My WhatsApp: ${existingPatient.phone}`);
    await flushAutomationEvents();

    expect((await prisma.patient.findUniqueOrThrow({ where: { id: lead.patientId } })).whatsappNumber).toBeNull(); // nothing merged yet
    const approval = await prisma.automationApproval.findFirstOrThrow({ where: { kind: "PATIENT_MERGE", entityId: lead.patientId, status: "PENDING" } });
    const listed = await request(app).get("/api/automations/approvals").set(admin.auth).expect(200);
    const row = listed.body.data.find((a: { id: string }) => a.id === approval.id);
    expect(JSON.stringify(row)).not.toContain(existingPatient.phone!); // phone is masked, secret not returned
    expect(row.secretPayload).toBeUndefined();

    await request(app).post(`/api/automations/approvals/${approval.id}/approve`).set(admin.auth).send({}).expect(200);
    expect(await prisma.patient.findUnique({ where: { id: lead.patientId } })).toBeNull();
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).patientId).toBe(existingPatient.id);
    expect(await prisma.conversation.count({ where: { channel: "INSTAGRAM", externalThreadId: psid, patientId: existingPatient.id } })).toBe(1);
  });
});

describe("reply suggestions and plan drafts", () => {
  it("suggests 2–3 replies that only fill the composer", async () => {
    const lead = await whatsappLead("Can you help me?");
    const conv = await prisma.conversation.findFirstOrThrow({ where: { leadId: lead.id } });
    const before = await prisma.message.count({ where: { conversationId: conv.id } });
    const res = await request(app).post(`/api/conversations/${conv.id}/ai-suggestions`).set(admin.auth).send({ language: "en" }).expect(200);
    expect(res.body.data.suggestions.length).toBeGreaterThanOrEqual(2);
    expect(await prisma.message.count({ where: { conversationId: conv.id } })).toBe(before); // nothing sent
  });

  it("drafts tiered plans with prices from code, never shared", async () => {
    const t = await prisma.treatment.findUniqueOrThrow({ where: { name: treatmentName } });
    const std = await prisma.hospital.create({ data: { name: `Std ${uid()}`, city: "Delhi", tier: "STANDARD", treatments: { connect: { id: t.id } } } });
    const prem = await prisma.hospital.create({ data: { name: `Prem ${uid()}`, city: "Gurugram", tier: "PREMIUM", treatments: { connect: { id: t.id } } } });
    const res = await request(app).post("/api/leads").set(admin.auth).send({ patient: { fullName: "Plan Draft", phone: `+${phoneNo()}`, country: "Iraq" }, sourceId: await sourceId(), treatmentId: t.id }).expect(201);
    const leadId = res.body.data.id as string;

    const draft = await request(app).post(`/api/leads/${leadId}/treatment-plans/ai-draft`).set(admin.auth).send({ tiers: ["STANDARD", "PREMIUM"], hospitalIds: [std.id, prem.id] });
    expect(draft.status).toBe(201);
    const plans = draft.body.data.plans as { status: string; tier: string; hospitalId: string; estimatedCostInr: string; aiGenerated: boolean; publicTokenHash?: string }[];
    expect(plans).toHaveLength(2);
    expect(plans.every((p) => p.status === "DRAFT" && p.aiGenerated)).toBe(true);
    expect(plans.find((p) => p.tier === "STANDARD")?.hospitalId).toBe(std.id);
    expect(Number(plans.find((p) => p.tier === "STANDARD")?.estimatedCostInr)).toBe(300000);
    expect(Number(plans.find((p) => p.tier === "PREMIUM")?.estimatedCostInr)).toBe(375000);
    expect(plans[0].publicTokenHash).toBeUndefined();
    await flushAutomationEvents();
    expect(await prisma.job.count({ where: { type: "auto.tp_followup", payload: { path: ["leadId"], equals: leadId } } })).toBe(0);
  });

  it("uses an approved price from the knowledge base before the treatment average", async () => {
    const t = await prisma.treatment.findUniqueOrThrow({ where: { name: treatmentName } });
    await prisma.knowledgeItem.create({ data: { category: "PRICE", title: `${treatmentName} package`, content: "Package price from ₹2,50,000 per knee.", approved: true } });
    const res = await request(app).post("/api/leads").set(admin.auth).send({ patient: { fullName: "KB Price", phone: `+${phoneNo()}`, country: "Iraq" }, sourceId: await sourceId(), treatmentId: t.id }).expect(201);
    script.configured = false; // also checks the fixed outline without Claude
    const draft = await request(app).post(`/api/leads/${res.body.data.id}/treatment-plans/ai-draft`).set(admin.auth).send({ tiers: ["STANDARD"] }).expect(201);
    expect(Number(draft.body.data.plans[0].estimatedCostInr)).toBe(250000);
    expect(draft.body.data.note).toMatch(/not connected/);
  });
});

describe("CRM Assistant chat history", () => {
  it("pages, clears only the user's own chats, and hides other users' chats", async () => {
    const me = await userWithToken("SALES_EXECUTIVE");
    const other = await userWithToken("SALES_EXECUTIVE");
    for (let i = 0; i < 3; i++) await prisma.copilotChat.create({ data: { userId: me.user.id, title: i === 0 ? null : `Chat ${i}`, messages: [{ role: "user", content: `Question ${i}` }] } });
    const theirs = await prisma.copilotChat.create({ data: { userId: other.user.id, title: "Theirs" } });

    const page1 = await request(app).get("/api/copilot/chats?limit=2").set(me.auth).expect(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.meta.nextCursor).toBeTruthy();
    const page2 = await request(app).get(`/api/copilot/chats?limit=2&cursor=${page1.body.meta.nextCursor}`).set(me.auth).expect(200);
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.meta.nextCursor).toBeNull();
    expect([...page1.body.data, ...page2.body.data].some((c: { title: string }) => c.title === "Question 0")).toBe(true);

    await request(app).get(`/api/copilot/chats/${theirs.id}`).set(me.auth).expect(404);
    await request(app).delete(`/api/copilot/chats/${theirs.id}`).set(me.auth).expect(404);
    const cleared = await request(app).delete("/api/copilot/chats").set(me.auth).expect(200);
    expect(cleared.body.data.deleted).toBe(3);
    expect(await prisma.copilotChat.count({ where: { userId: me.user.id } })).toBe(0);
    expect(await prisma.copilotChat.count({ where: { id: theirs.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "copilot.history_clear", userId: me.user.id } })).toBe(1);
  });

  it("refuses users without the assistant permission", async () => {
    const role = await prisma.role.create({ data: { key: `NO_AI_${uid()}`.toUpperCase(), name: `No AI ${uid()}`, level: 1 } });
    const u = await userWithToken(role.key);
    await request(app).get("/api/copilot/chats").set(u.auth).expect(403);
    await request(app).delete("/api/copilot/chats").set(u.auth).expect(403);
  });
});
