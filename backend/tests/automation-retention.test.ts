import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/config/prisma.js";
import { uploadDir } from "../src/middleware/upload.js";
import { flushAutomationEvents } from "../src/services/automation/index.js";
import { clearAutomationSettingsCache, updateAutomationSettings } from "../src/services/automation/settings.js";
import { invalidateRules } from "../src/services/automation/rules.js";
import { buildDigest, scanFeedback, scanWishes, sendDigest } from "../src/services/automation/workflows/retention.js";
import { zonedParts } from "../src/services/automation/conditions.js";
import { updateAiSettings } from "../src/services/ai-settings.service.js";
import { processInboundMessage } from "../src/services/integration.service.js";
import { processDueJobs } from "../src/services/job-queue.service.js";
import { app, userWithToken } from "./helpers.js";

/** Phase 4: feedback, referrals, greetings, digest and documents read by AI (Claude is replaced by a script). */

const script: { parse: unknown; calls: number } = { parse: null, calls: 0 };
vi.mock("../src/services/ai-client.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/services/ai-client.service.js")>();
  return {
    ...real,
    aiConfigured: async () => true,
    callClaude: async (call: { system: string }) => {
      const usage = { inputTokens: 100, outputTokens: 20, costUsd: 0.001 };
      if (call.system.includes("so staff can file them")) {
        script.calls++;
        return { response: { model: "claude-sonnet-5-5", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(script.parse) }] }, usage };
      }
      throw new real.AiRefusalError("not scripted");
    },
  };
});

const uid = () => Math.random().toString(36).slice(2, 10);
const phoneNo = () => `9195${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
const DAY = 86_400_000;

async function settle() {
  for (let i = 0; i < 10; i++) {
    await flushAutomationEvents();
    if ((await processDueJobs(50)) === 0) break;
  }
  await flushAutomationEvents();
}
const inbound = (phone: string, body: string) =>
  processInboundMessage({ channel: "WHATSAPP", externalEventId: `wamid.${uid()}`, threadId: phone, contactName: "Grace Test", contactHandle: `+${phone}`, phone: `+${phone}`, body, timestamp: new Date() });

let admin: Awaited<ReturnType<typeof userWithToken>>;
let exec: Awaited<ReturnType<typeof userWithToken>>;

async function newLead(body = "Hello, I need a hip replacement") {
  const phone = phoneNo();
  await inbound(phone, body);
  await settle();
  const lead = await prisma.lead.findFirstOrThrow({ where: { patient: { phone: { contains: phone.slice(-10) } } }, orderBy: { createdAt: "desc" } });
  await prisma.patient.update({ where: { id: lead.patientId }, data: { messagingConsent: "OPTED_IN", country: "Kenya" } });
  return prisma.lead.update({ where: { id: lead.id }, data: { ownerId: admin.user.id }, include: { patient: true } });
}

/** A discharged visit whose feedback request is due; returns the token from the dry-run message. */
async function feedbackToken() {
  const lead = await newLead();
  const a = await prisma.patientArrival.create({ data: { leadId: lead.id, patientId: lead.patientId, status: "DISCHARGED", expectedArrivalDate: new Date(Date.now() - 10 * DAY), dischargedAt: new Date(Date.now() - 4 * DAY) } });
  await scanFeedback();
  await settle();
  const run = await prisma.automationRun.findUniqueOrThrow({ where: { idempotencyKey: `auto:feedback:${a.id}` } });
  expect(run.status).toBe("DRY_RUN");
  const token = /\/p\/feedback\/([A-Za-z0-9_-]+)/.exec(JSON.stringify(run.details))?.[1];
  expect(token).toBeTruthy();
  return { lead, arrival: a, token: token! };
}

beforeAll(async () => {
  admin = await userWithToken("ADMIN");
  exec = await userWithToken("SALES_EXECUTIVE");
  await updateAiSettings({ globalPause: false, dryRun: true, sendWindowStart: 0, sendWindowEnd: 24 }, admin.user.id);
  await updateAutomationSettings({
    officeHours: { timezone: "Asia/Kolkata", days: [0, 1, 2, 3, 4, 5, 6], start: "00:00", end: "23:59", holidays: [] }, welcome: { enabled: false },
    feedback: { enabled: true, sendDaysAfterDischarge: 3, googleReviewUrl: "https://g.page/r/lwe-test/review" },
    referral: { enabled: true, delayDays: 0, offerText: "They get a free airport pickup." },
  }, admin.user.id);
  clearAutomationSettingsCache();
  invalidateRules();
});
afterAll(async () => {
  await prisma.automationSettings.deleteMany({});
  clearAutomationSettingsCache();
});

describe("feedback", () => {
  it("asks once, shows a minimal public page and accepts one answer", async () => {
    const { lead, token } = await feedbackToken();
    await scanFeedback();
    await settle();
    expect(await prisma.patientFeedback.count({ where: { leadId: lead.id } })).toBe(1);

    const page = await request(app).get(`/api/public/feedback/${token}`).expect(200);
    expect(page.headers["cache-control"]).toContain("no-store");
    expect(page.body.data).toMatchObject({ firstName: "Grace", submitted: false });
    expect(JSON.stringify(page.body)).not.toContain(lead.patient.phone!);

    await request(app).post(`/api/public/feedback/${token}`).send({ rating: 5, comment: "Very caring team" }).expect(200);
    await request(app).post(`/api/public/feedback/${token}`).send({ rating: 1 }).expect(409);
    await request(app).get("/api/public/feedback/not-a-real-token-at-all-123").expect(404);
    await settle();

    const fb = await prisma.patientFeedback.findFirstOrThrow({ where: { leadId: lead.id } });
    expect(fb).toMatchObject({ status: "SUBMITTED", rating: 5 });
    const review = await prisma.automationRun.findUnique({ where: { idempotencyKey: `auto:feedback:review:${fb.id}` } });
    expect(review?.status).toBe("DRY_RUN");
    expect(JSON.stringify(review?.details)).toContain("https://g.page/r/lwe-test/review");
    // 5★ → referral code and offer.
    const fresh = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(fresh.referralCode).toMatch(/^LWEREF-[A-Z2-9]{5}$/);
    const offer = await prisma.automationRun.findUnique({ where: { idempotencyKey: `auto:referral:${lead.id}` } });
    expect(offer?.status).toBe("DRY_RUN");
    expect(JSON.stringify(offer?.details)).toContain(fresh.referralCode!);

    const list = await request(app).get(`/api/leads/${lead.id}/feedback`).set(admin.auth).expect(200);
    expect(list.body.data[0].rating).toBe(5);
  });

  it("turns a low rating into a sensitive case with an urgent call and an apology", async () => {
    const { lead, token } = await feedbackToken();
    await request(app).post(`/api/public/feedback/${token}`).send({ rating: 2, comment: "Nobody picked us up" }).expect(200);
    await settle();
    const fresh = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(fresh.sensitiveCase).toBe(true);
    const task = await prisma.followUp.findFirst({ where: { leadId: lead.id, priority: "URGENT", category: "CALL_PATIENT" } });
    expect(task?.title).toContain("2★");
    const fb = await prisma.patientFeedback.findFirstOrThrow({ where: { leadId: lead.id } });
    expect(fb.escalatedAt).not.toBeNull();
    expect((await prisma.automationRun.findUnique({ where: { idempotencyKey: `auto:feedback:apology:${fb.id}` } }))?.status).toBe("DRY_RUN");
    expect(await prisma.automationRun.findUnique({ where: { idempotencyKey: `auto:feedback:review:${fb.id}` } })).toBeNull();
  });

  it("links a new enquiry that quotes a referral code", async () => {
    const referrer = await newLead();
    await prisma.lead.update({ where: { id: referrer.id }, data: { referralCode: "LWEREF-TEST2" } });
    const lead = await newLead("Hi, my cousin gave me the code lweref-test2, I need knee surgery");
    const fresh = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(fresh.referredByLeadId).toBe(referrer.id);
  });
});

describe("greetings", () => {
  it("wishes opted-in patients on their birthday and skips sensitive cases", async () => {
    await updateAutomationSettings({ wishes: { birthday: true } }, admin.user.id);
    clearAutomationSettingsCache();
    const today = zonedParts(new Date(), "Asia/Kolkata");
    const dob = new Date(Date.UTC(1980, today.month - 1, today.day));
    const happy = await newLead();
    const sensitive = await newLead();
    await prisma.patient.updateMany({ where: { id: { in: [happy.patientId, sensitive.patientId] } }, data: { dateOfBirth: dob } });
    await prisma.lead.update({ where: { id: sensitive.id }, data: { sensitiveCase: true } });
    await scanWishes();
    await settle();
    const run = await prisma.automationRun.findUnique({ where: { idempotencyKey: `auto:wish:birthday:${happy.patientId}:${today.year}` } });
    expect(run?.status).toBe("DRY_RUN");
    expect(await prisma.job.count({ where: { idempotencyKey: `auto:wish:birthday:${sensitive.patientId}:${today.year}` } })).toBe(0);
  });

  it("sends festival greetings only to the listed countries", async () => {
    const today = zonedParts(new Date(), "Asia/Kolkata");
    await updateAutomationSettings({ wishes: { festivals: true, festivalCalendar: [{ date: today.dateKey, name: `Test Festival ${uid()}`, countries: ["Kenya"] }] } }, admin.user.id);
    clearAutomationSettingsCache();
    const kenya = await newLead();
    const other = await newLead();
    await prisma.patient.update({ where: { id: other.patientId }, data: { country: "Oman" } });
    await scanWishes();
    expect(await prisma.job.count({ where: { type: "auto.wish", idempotencyKey: { startsWith: `auto:wish:festival:${today.dateKey}:` }, payload: { path: ["leadId"], equals: kenya.id } } })).toBe(1);
    expect(await prisma.job.count({ where: { type: "auto.wish", payload: { path: ["leadId"], equals: other.id } } })).toBe(0);
    await updateAutomationSettings({ wishes: { festivals: false, birthday: false } }, admin.user.id);
    clearAutomationSettingsCache();
  });
});

describe("digest", () => {
  it("sends the digest in-app on demand and is limited to managers of automations", async () => {
    const res = await request(app).post("/api/automations/digest/send-now").set(admin.auth).send({ kind: "morning" }).expect(200);
    expect(res.body.data.lines.length).toBeGreaterThan(3);
    expect(res.body.data.inApp).toBeGreaterThan(0);
    expect(await prisma.notification.count({ where: { userId: admin.user.id, type: "automation.digest" } })).toBeGreaterThan(0);
    await request(app).post("/api/automations/digest/send-now").set(exec.auth).send({ kind: "evening" }).expect(403);
  });

  it("lists today's leads by source and status, and emails the owner's extra address", async () => {
    const r = await processInboundMessage({ channel: "WHATSAPP", externalEventId: `wamid.${uid()}`, threadId: phoneNo(), contactName: "Digest Patient", contactHandle: `+${phoneNo()}`, phone: `+${phoneNo()}`, body: "Hi", timestamp: new Date() });
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: (await prisma.conversation.findUniqueOrThrow({ where: { id: r.conversationId! } })).leadId! } });

    const d = await buildDigest("evening");
    expect(d.leadReport.total).toBeGreaterThanOrEqual(1);
    expect(d.leadReport.leads.map((l) => l.code)).toContain(lead.code);
    expect(d.leadReport.bySource.reduce((n, s) => n + s.value, 0)).toBe(d.leadReport.total);
    expect(d.leadReport.byStatus.reduce((n, s) => n + s.value, 0)).toBe(d.leadReport.total);
    expect(d.text).toContain("Today's new leads");
    expect(d.text).toContain(`${lead.code} · Digest Patient`);
    // Yesterday's report in the morning does not include a lead created today.
    expect((await buildDigest("morning")).leadReport.leads.map((l) => l.code)).not.toContain(lead.code);

    await expect(updateAutomationSettings({ digest: { extraEmails: ["not-an-email"] } }, admin.user.id)).rejects.toThrow();
    await updateAutomationSettings({ digest: { extraEmails: ["Owner@Example.com"], channels: ["IN_APP"] } }, admin.user.id);
    try {
      const out = await sendDigest("evening", `test:digest:${uid()}`);
      // Gmail is not connected in tests, so the owner email is skipped and the reason is recorded.
      expect(out.notes).toContain("email skipped: Gmail is not connected");
    } finally {
      await updateAutomationSettings({ digest: { extraEmails: [], channels: ["EMAIL", "IN_APP"] } }, admin.user.id);
    }
  });
});

describe("documents read by AI", () => {
  async function docFor(lead: { id: string; patientId: string }, mimeType = "image/png", type: "OTHER" | "MEDICAL_REPORT" = "OTHER") {
    const storageKey = `test-${uid()}.${mimeType === "application/pdf" ? "pdf" : "png"}`;
    fs.writeFileSync(path.join(uploadDir, storageKey), Buffer.from("89504e470d0a1a0a", "hex"));
    return prisma.patientDocument.create({ data: { patientId: lead.patientId, leadId: lead.id, type, fileName: "scan.png", storageKey, mimeType, sizeBytes: 8 } });
  }
  const parse = (over: Record<string, unknown>) => ({ document_kind: "OTHER", confidence: 0.9, payment: null, identity: null, visit: null, insurance: null, report: null, ...over });

  it("is off until an admin turns it on", async () => {
    const lead = await newLead();
    const doc = await docFor(lead);
    await request(app).post(`/api/documents/${doc.id}/ai-parse`).set(admin.auth).expect(409);
    await updateAutomationSettings({ ai: { documentParsing: true } }, admin.user.id);
    clearAutomationSettingsCache();
  });

  it("suggests passport details with the number masked, and applies them on approval", async () => {
    const lead = await newLead();
    const doc = await docFor(lead);
    script.parse = parse({ document_kind: "PASSPORT", identity: { full_name: "Grace Test", document_number: "A1234 5678", nationality: "Kenya", date_of_birth: "1980-04-02", expiry_date: "2031-01-01" } });
    const res = await request(app).post(`/api/documents/${doc.id}/ai-parse`).set(admin.auth).expect(200);
    expect(res.body.data.approvals.map((a: { kind: string }) => a.kind).sort()).toEqual(["DOCUMENT_TYPE", "PASSPORT_SUGGESTION"]);
    const approval = await prisma.automationApproval.findFirstOrThrow({ where: { kind: "PASSPORT_SUGGESTION", entityId: doc.id } });
    expect(JSON.stringify(approval.payload)).not.toContain("12345678");
    expect(JSON.stringify(approval.payload)).toContain("5678");
    // Nothing changed yet.
    expect((await prisma.patient.findUniqueOrThrow({ where: { id: lead.patientId } })).passportNumber).toBeNull();
    await request(app).post(`/api/automations/approvals/${approval.id}/approve`).set(admin.auth).send({}).expect(200);
    const p = await prisma.patient.findUniqueOrThrow({ where: { id: lead.patientId } });
    expect(p.passportNumber).toBe("A12345678");
    expect(p.dateOfBirth?.toISOString().slice(0, 10)).toBe("1980-04-02");
  });

  it("records a payment from a payment slip only after approval", async () => {
    const lead = await newLead();
    const doc = await docFor(lead, "application/pdf");
    script.parse = parse({ document_kind: "PAYMENT_SLIP", payment: { amount: 125000, currency: "INR", date: "2026-12-20", reference: "UTR998877", method: "WIRE" } });
    await request(app).post(`/api/documents/${doc.id}/ai-parse`).set(admin.auth).expect(200);
    expect(await prisma.payment.count({ where: { leadId: lead.id } })).toBe(0);
    const approval = await prisma.automationApproval.findFirstOrThrow({ where: { kind: "PAYMENT_SUGGESTION", entityId: doc.id } });
    await request(app).post(`/api/automations/approvals/${approval.id}/approve`).set(admin.auth).send({}).expect(200);
    const pay = await prisma.payment.findFirstOrThrow({ where: { leadId: lead.id } });
    expect(Number(pay.amount)).toBe(125000);
    expect(pay.reference).toBe("UTR998877");
    expect(pay.receiptNo).toMatch(/^RC-/);
  });

  it("only files medical reports, and never transcribes voice notes", async () => {
    const lead = await newLead();
    const doc = await docFor(lead);
    script.parse = parse({ document_kind: "MEDICAL_REPORT", report: { report_date: "2026-11-02", report_kind: "Blood test", issued_by: "City Lab" } });
    const res = await request(app).post(`/api/documents/${doc.id}/ai-parse`).set(admin.auth).expect(200);
    expect(res.body.data.approvals.map((a: { kind: string }) => a.kind)).toEqual(["DOCUMENT_TYPE"]);
    expect(res.body.data.report).toMatchObject({ report_kind: "Blood test" });

    const conv = await prisma.conversation.findFirstOrThrow({ where: { leadId: lead.id } });
    const msg = await prisma.message.create({ data: { conversationId: conv.id, direction: "INBOUND", kind: "MEDIA", body: "[voice note]", status: "RECEIVED", attachments: [{ name: "voice.ogg", mimeType: "audio/ogg", providerMediaId: "m1" }] } });
    const calls = script.calls;
    const v = await request(app).post(`/api/conversations/${conv.id}/messages/${msg.id}/ai-parse`).set(admin.auth).send({}).expect(200);
    expect(v.body.data).toMatchObject({ transcribed: false });
    expect(script.calls).toBe(calls);
    await request(app).post(`/api/documents/${doc.id}/ai-parse`).set(exec.auth).expect(404);
  });
});
