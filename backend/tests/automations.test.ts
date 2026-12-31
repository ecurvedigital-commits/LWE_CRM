import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/config/prisma.js";
import { flushAutomationEvents } from "../src/services/automation/index.js";
import { clearAutomationSettingsCache, updateAutomationSettings } from "../src/services/automation/settings.js";
import { invalidateRules } from "../src/services/automation/rules.js";
import { updateAiSettings } from "../src/services/ai-settings.service.js";
import { processInboundMessage } from "../src/services/integration.service.js";
import { processDueJobs } from "../src/services/job-queue.service.js";
import { sendAutomated } from "../src/services/automation/send.js";
import { app, sourceId, userWithToken } from "./helpers.js";

const uid = () => Math.random().toString(36).slice(2, 10);
const phoneNo = () => `9198${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
const ALWAYS_OPEN = { timezone: "Asia/Kolkata", days: [0, 1, 2, 3, 4, 5, 6], start: "00:00", end: "23:59", holidays: [] };

/** Runs events and then every job that is due, until nothing is left. */
async function settle() {
  for (let i = 0; i < 10; i++) {
    await flushAutomationEvents();
    if ((await processDueJobs(50)) === 0) break;
  }
  await flushAutomationEvents();
}
const inbound = (phone: string, body: string) =>
  processInboundMessage({ channel: "WHATSAPP", externalEventId: `wamid.${uid()}`, threadId: phone, contactName: "Ravi Test", contactHandle: `+${phone}`, phone: `+${phone}`, body, timestamp: new Date() });
const leadForPhone = (phone: string) => prisma.lead.findFirstOrThrow({ where: { patient: { phone: { contains: phone.slice(-10) } } }, orderBy: { createdAt: "desc" } });

let admin: Awaited<ReturnType<typeof userWithToken>>;
let exec: Awaited<ReturnType<typeof userWithToken>>;

beforeAll(async () => {
  admin = await userWithToken("ADMIN");
  exec = await userWithToken("SALES_EXECUTIVE");
  await updateAiSettings({ globalPause: false, dryRun: true, sendWindowStart: 0, sendWindowEnd: 24 }, admin.user.id);
  await updateAutomationSettings({ officeHours: ALWAYS_OPEN, welcome: { delaySeconds: 0 } }, admin.user.id);
  clearAutomationSettingsCache();
  invalidateRules();
});
afterAll(async () => {
  await prisma.automationSettings.deleteMany({});
  clearAutomationSettingsCache();
});

describe("automations: access", () => {
  it("lets admins read the overview and blocks sales executives", async () => {
    const ok = await request(app).get("/api/automations/overview").set(admin.auth);
    expect(ok.status).toBe(200);
    expect(ok.body.success).toBe(true);
    await request(app).get("/api/automations/overview").set(exec.auth).expect(403);
    await request(app).patch("/api/automations/settings").set(exec.auth).send({ enabled: false }).expect(403);
  });

  it("lists the built-in rules and refuses to delete them", async () => {
    const res = await request(app).get("/api/automations/rules").set(admin.auth).expect(200);
    const welcome = res.body.data.find((r: { key: string }) => r.key === "welcome");
    expect(welcome?.isSystem).toBe(true);
    await request(app).delete(`/api/automations/rules/${welcome.id}`).set(admin.auth).expect(409);
  });

  it("saves settings and rejects invalid values", async () => {
    const res = await request(app).patch("/api/automations/settings").set(admin.auth).send({ rateLimits: { maxAutomatedPerPatientPer24h: 4 } });
    expect(res.status).toBe(200);
    expect(res.body.data.rateLimits.maxAutomatedPerPatientPer24h).toBe(4);
    await request(app).patch("/api/automations/settings").set(admin.auth).send({ rateLimits: { maxAutomatedPerPatientPer24h: 0 } }).expect(400);
  });
});

describe("automations: welcome", () => {
  it("welcomes a new WhatsApp enquiry once (dry run)", async () => {
    const phone = phoneNo();
    await inbound(phone, "Hello, I need knee replacement details");
    await settle();
    const lead = await leadForPhone(phone);
    const runs = await prisma.automationRun.findMany({ where: { leadId: lead.id, idempotencyKey: `auto:welcome:${lead.id}` } });
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("DRY_RUN");

    // A second message does not welcome again.
    await inbound(phone, "Any update?");
    await settle();
    expect(await prisma.job.count({ where: { type: "auto.welcome", idempotencyKey: `auto:welcome:${lead.id}` } })).toBe(1);
  });

  it("never tells a patient the team is offline; outside office hours it welcomes and creates a morning task", async () => {
    await updateAutomationSettings({ officeHours: { ...ALWAYS_OPEN, start: "00:00", end: "00:01" } }, admin.user.id);
    clearAutomationSettingsCache();
    try {
      const phone = phoneNo();
      await inbound(phone, "Hello, I need a heart checkup");
      await settle();
      const lead = await leadForPhone(phone);
      const run = await prisma.automationRun.findUniqueOrThrow({ where: { idempotencyKey: `auto:welcome:${lead.id}` } });
      expect(run.status).toBe("DRY_RUN");
      expect(JSON.stringify(run)).not.toMatch(/offline/i);
      expect(await prisma.followUp.count({ where: { leadId: lead.id, category: "CALL_PATIENT", status: "PENDING" } })).toBe(1);
    } finally {
      await updateAutomationSettings({ officeHours: ALWAYS_OPEN }, admin.user.id);
      clearAutomationSettingsCache();
    }
  });

  it("does not add a welcome when the AI has already answered", async () => {
    const phone = phoneNo();
    const { conversationId, leadId } = (await inbound(phone, "Hello, I need a heart checkup")) as { conversationId: string; leadId: string };
    await prisma.aiDraft.create({ data: { leadId, conversationId, kind: "reply", body: "Hi!", language: "en", riskLevel: "LOW", status: "SENT", autoSent: true, model: "test" } });
    await settle();
    const run = await prisma.automationRun.findUniqueOrThrow({ where: { idempotencyKey: `auto:welcome:${leadId}` } });
    expect(run).toMatchObject({ status: "SKIPPED", reason: "ALREADY_DONE" });
  });

  const welcomeRun = (id: string, suffix = "") => prisma.automationRun.findUnique({ where: { idempotencyKey: `auto:welcome:${id}${suffix}` } });

  it("leaves a bare greeting for a person, and welcomes once the patient says what they need", async () => {
    const phone = phoneNo();
    await inbound(phone, "Hello Priya ji");
    await settle();
    const lead = await leadForPhone(phone);
    expect(await welcomeRun(lead.id)).toMatchObject({ status: "SKIPPED", reason: "PERSONAL_GREETING", summary: "Personal greeting – left for admin to reply" });
    expect(await prisma.message.count({ where: { direction: "OUTBOUND", conversation: { leadId: lead.id } } })).toBe(0);
    await inbound(phone, "Good morning");
    await settle();
    expect(await welcomeRun(lead.id, ":after_greeting")).toBeNull();
    await inbound(phone, "I need a Dubai tourist visa, what is the cost?");
    await settle();
    const later = await welcomeRun(lead.id, ":after_greeting");
    expect(later?.status).toBe("DRY_RUN");
    expect(JSON.stringify(later?.details)).toMatch(/visa enquiry/);
  });

  it.each([["Dubai tourist visa cost?", /visa enquiry/, /treatment|reports|hotel|cab/i], ["Do you have a hotel near the hospital?", /check-in/, /medical reports/i], ["Are you open on Sunday?", /member of our team/, /medical reports/i], ["I need knee surgery details", /medical reports/, /passport/i]])("acknowledges only the topic: %s", async (text, has, hasNot) => {
    const phone = phoneNo();
    await inbound(phone, text);
    await settle();
    const preview = ((await welcomeRun((await leadForPhone(phone)).id))?.details as { preview: string }).preview;
    expect(preview).toMatch(has);
    expect(preview).not.toMatch(hasNot);
  });

  it("does not welcome leads created by staff", async () => {
    const res = await request(app).post("/api/leads").set(admin.auth).send({ patient: { fullName: "Staff Lead", phone: `+${phoneNo()}`, country: "India" }, sourceId: await sourceId() }).expect(201);
    await settle();
    expect(await prisma.job.count({ where: { type: "auto.welcome", entityId: res.body.data.id } })).toBe(0);
  });

  it("does nothing when the rule is turned off", async () => {
    const rule = await prisma.automationRule.findUniqueOrThrow({ where: { key: "welcome" } });
    await request(app).patch(`/api/automations/rules/${rule.id}`).set(admin.auth).send({ isActive: false }).expect(200);
    const phone = phoneNo();
    await inbound(phone, "Hi, I need a heart checkup");
    await settle();
    const lead = await leadForPhone(phone);
    const run = await prisma.automationRun.findUnique({ where: { idempotencyKey: `auto:welcome:${lead.id}` } });
    expect(run?.status).toBe("SKIPPED");
    expect(run?.reason).toBe("RULE_OFF");
    await request(app).patch(`/api/automations/rules/${rule.id}`).set(admin.auth).send({ isActive: true }).expect(200);
  });
});

describe("automations: status tasks and treatment plans", () => {
  async function staffLead() {
    const res = await request(app).post("/api/leads").set(admin.auth).send({ patient: { fullName: "Plan Patient", phone: `+${phoneNo()}`, country: "India" }, sourceId: await sourceId() }).expect(201);
    return res.body.data.id as string;
  }

  it("creates the next task when the status changes", async () => {
    const leadId = await staffLead();
    await request(app).patch(`/api/leads/${leadId}/status`).set(admin.auth).send({ status: "REPORTS_PENDING" }).expect(200);
    await settle();
    const tasks = await prisma.followUp.findMany({ where: { leadId, category: "COLLECT_REPORTS", status: "PENDING" } });
    expect(tasks).toHaveLength(1);
    // Repeating the same status does not duplicate the task.
    await request(app).patch(`/api/leads/${leadId}/status`).set(admin.auth).send({ status: "REPORTS_RECEIVED" }).expect(200);
    await request(app).patch(`/api/leads/${leadId}/status`).set(admin.auth).send({ status: "REPORTS_PENDING" }).expect(200);
    await settle();
    expect(await prisma.followUp.count({ where: { leadId, category: "COLLECT_REPORTS", status: "PENDING" } })).toBe(1);
  });

  it("queues plan follow-ups when shared and cancels them when accepted", async () => {
    const leadId = await staffLead();
    await request(app).patch(`/api/leads/${leadId}/status`).set(admin.auth).send({ status: "TP_SHARED" }).expect(200);
    const plan = await request(app).post(`/api/leads/${leadId}/treatment-plans`).set(admin.auth).send({ estimatedCostInr: 350000, details: "Knee replacement", status: "SHARED" });
    expect(plan.status).toBe(201);
    await flushAutomationEvents();
    const planId = plan.body.data.id as string;
    const queued = await prisma.job.findMany({ where: { entityType: "TreatmentPlan", entityId: planId, status: "QUEUED" } });
    expect(queued.filter((j) => j.type === "auto.tp_followup")).toHaveLength(3);
    expect(queued.some((j) => j.type === "auto.tp_expiry")).toBe(true);
    expect((await prisma.treatmentPlan.findUniqueOrThrow({ where: { id: planId } })).validUntil).not.toBeNull();

    await request(app).patch(`/api/treatment-plans/${planId}`).set(admin.auth).send({ status: "ACCEPTED" }).expect(200);
    await flushAutomationEvents();
    expect(await prisma.job.count({ where: { entityType: "TreatmentPlan", entityId: planId, status: "QUEUED" } })).toBe(0);
    const cancelled = await prisma.job.findFirst({ where: { entityType: "TreatmentPlan", entityId: planId, status: "CANCELLED" } });
    expect(cancelled?.cancelReason).toMatch(/accepted/i);
  });

  it("shares a public plan link that shows only patient-safe fields", async () => {
    const leadId = await staffLead();
    const plan = await request(app).post(`/api/leads/${leadId}/treatment-plans`).set(admin.auth).send({ estimatedCostInr: 120000, details: "Cataract surgery", status: "SHARED" }).expect(201);
    const planId = plan.body.data.id as string;
    const link = await request(app).post(`/api/treatment-plans/${planId}/public-link`).set(admin.auth).expect(200);
    const token = link.body.data.token as string;
    expect(link.body.data.path).toBe(`/p/plan/${token}`);
    const stored = await prisma.treatmentPlan.findUniqueOrThrow({ where: { id: planId } });
    expect(stored.publicTokenHash).not.toBe(token);

    const view = await request(app).get(`/api/public/plans/${token}`).expect(200);
    expect(view.headers["cache-control"]).toMatch(/no-store/);
    expect(JSON.stringify(view.body)).not.toMatch(/ownerId|phone|email|publicTokenHash/);
    await settle();
    const after = await prisma.treatmentPlan.findUniqueOrThrow({ where: { id: planId } });
    expect(after.viewCount).toBe(1);
    expect(after.firstViewedAt).not.toBeNull();
    expect(await prisma.automationRun.count({ where: { idempotencyKey: `auto:tp:${planId}:viewed` } })).toBe(1);

    await request(app).get("/api/public/plans/not-a-real-token-but-long-enough").expect(404);
  });
});

describe("automations: custom rules and lead controls", () => {
  it("creates, tests and deletes a custom rule", async () => {
    const created = await request(app).post("/api/automations/rules").set(admin.auth).send({
      name: "High value call", trigger: "LEAD_CREATED",
      conditions: { all: [{ field: "estimatedValueInr", op: "gte", value: 500000 }] },
      actions: [{ type: "CREATE_TASK", title: "Call high-value enquiry", dueInHours: 1, priority: "HIGH" }],
    });
    expect(created.status).toBe(201);
    expect(created.body.data.key).toMatch(/^custom_/);
    const leadRes = await request(app).post("/api/leads").set(admin.auth).send({ patient: { fullName: "Big Case", phone: `+${phoneNo()}`, country: "India" }, sourceId: await sourceId(), estimatedValueInr: 900000 }).expect(201);
    const test = await request(app).post(`/api/automations/rules/${created.body.data.id}/test`).set(admin.auth).send({ leadId: leadRes.body.data.id }).expect(200);
    expect(test.body.data.matches).toBe(true);
    await settle();
    expect(await prisma.followUp.count({ where: { leadId: leadRes.body.data.id, title: "Call high-value enquiry" } })).toBe(1);
    await request(app).delete(`/api/automations/rules/${created.body.data.id}`).set(admin.auth).expect(200);
  });

  it("toggles the sensitive-case flag and shows lead automations", async () => {
    const res = await request(app).post("/api/leads").set(admin.auth).send({ patient: { fullName: "Sensitive", phone: `+${phoneNo()}`, country: "India" }, sourceId: await sourceId() }).expect(201);
    const id = res.body.data.id as string;
    await request(app).patch(`/api/leads/${id}/sensitive-case`).set(admin.auth).send({ sensitiveCase: true, reason: "complaint" }).expect(200);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id } })).sensitiveCase).toBe(true);
    const autos = await request(app).get(`/api/leads/${id}/automations`).set(admin.auth).expect(200);
    expect(autos.body.success).toBe(true);
    await request(app).get(`/api/leads/${id}/automations`).set(exec.auth).expect(404);
  });
});

describe("automations: stopping", () => {
  async function planFor(phone: string) {
    await inbound(phone, "Hello, I need a quote");
    await settle();
    const lead = await leadForPhone(phone);
    await request(app).patch(`/api/leads/${lead.id}/status`).set(admin.auth).send({ status: "TP_SHARED" }).expect(200);
    const plan = await request(app).post(`/api/leads/${lead.id}/treatment-plans`).set(admin.auth).send({ estimatedCostInr: 200000, status: "SHARED" }).expect(201);
    await flushAutomationEvents();
    return { lead, planId: plan.body.data.id as string };
  }

  it("a patient reply cancels the plan follow-ups but keeps the expiry reminder", async () => {
    const phone = phoneNo();
    const { planId } = await planFor(phone);
    expect(await prisma.job.count({ where: { entityId: planId, type: "auto.tp_followup", status: "QUEUED" } })).toBe(3);
    await inbound(phone, "Thanks, I am reading it");
    await flushAutomationEvents();
    expect(await prisma.job.count({ where: { entityId: planId, type: "auto.tp_followup", status: "QUEUED" } })).toBe(0);
    expect(await prisma.job.count({ where: { entityId: planId, type: "auto.tp_expiry", status: "QUEUED" } })).toBe(1);
  });

  it("STOP cancels every queued automation and nothing is sent afterwards", async () => {
    const phone = phoneNo();
    const { lead } = await planFor(phone);
    await inbound(phone, "STOP");
    await flushAutomationEvents();
    expect(await prisma.job.count({ where: { type: { startsWith: "auto." }, status: "QUEUED", payload: { path: ["patientId"], equals: lead.patientId } } })).toBe(0);
    const r = await sendAutomated({ leadId: lead.id, key: "tp_followup_d1", ruleKey: "tp_followup", runKey: `test:stop:${lead.id}`, trigger: "MANUAL" });
    expect(r).toMatchObject({ status: "SKIPPED", reason: "OPTED_OUT" });
  });
});
