import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** The monthly CRM report: scheduled once on the 1st, previewed and sent by hand. No real email is sent. */
const mail = vi.hoisted(() => ({ connected: true, sent: [] as { to: string; subject: string; body: string; html?: string; extras?: { autoSubmitted?: boolean } }[], failFor: "" }));
vi.mock("../src/services/integration.service.js", async (original) => {
  const real = await original<typeof import("../src/services/integration.service.js")>();
  return { ...real, isConnected: async (c: Parameters<typeof real.isConnected>[0]) => (c === "GMAIL" ? mail.connected : real.isConnected(c)), getCredentials: async () => ({ creds: { address: "care@example.com" } }) };
});
vi.mock("../src/services/automation/workflows/retention.js", async (original) => ({
  ...(await original<typeof import("../src/services/automation/workflows/retention.js")>()),
  sendStaffEmail: async (to: string, subject: string, body: string, html?: string, extras?: { autoSubmitted?: boolean }) => {
    if (to === mail.failFor) throw new Error("Mailbox does not exist");
    mail.sent.push({ to, subject, body, html, extras });
  },
}));

const { prisma } = await import("../src/config/prisma.js");
const { app, sourceId, userWithToken } = await import("./helpers.js");
const { clearAutomationSettingsCache, updateAutomationSettings } = await import("../src/services/automation/settings.js");
const { monthlyReportNow, scanMonthlyReport, sendScheduledReport } = await import("../src/services/automation/workflows/monthly-report.js");

let admin: Awaited<ReturnType<typeof userWithToken>>;
let exec: Awaited<ReturnType<typeof userWithToken>>;
const jobs = () => prisma.job.findMany({ where: { type: "auto.monthly_report" }, orderBy: { idempotencyKey: "asc" } });
const set = async (v: object) => { await updateAutomationSettings({ officeHours: { timezone: "Asia/Kolkata" }, monthlyReport: v } as never, admin.user.id); clearAutomationSettingsCache(); };

beforeAll(async () => {
  admin = await userWithToken("ADMIN");
  exec = await userWithToken("SALES_EXECUTIVE");
  await set({ enabled: true, time: "09:00", emails: ["a@example.com", "b@example.com"] });
});
beforeEach(async () => { mail.sent = []; mail.failFor = ""; mail.connected = true; await prisma.job.deleteMany({ where: { type: "auto.monthly_report" } }); });
afterAll(async () => {
  await prisma.job.deleteMany({ where: { type: "auto.monthly_report" } });
  await prisma.automationSettings.deleteMany({});
  clearAutomationSettingsCache();
});

describe("monthly report: schedule", () => {
  it("runs once on the 1st between the set time and 12 hours later", async () => {
    for (const no of ["2026-12-31T04:00:00Z", "2027-01-02T04:00:00Z", "2027-01-01T03:29:00Z", "2027-01-01T15:31:00Z"]) expect(await scanMonthlyReport(new Date(no)), no).toEqual({ queued: 0 });
    expect(await scanMonthlyReport(new Date("2027-01-01T03:30:00Z"))).toEqual({ queued: 2 });
    // A restart or a later scan the same day adds nothing.
    expect(await scanMonthlyReport(new Date("2027-01-01T03:40:00Z"))).toEqual({ queued: 0 });
    expect(await scanMonthlyReport(new Date("2027-01-01T14:00:00Z"))).toEqual({ queued: 0 });
    const queued = await jobs();
    expect(queued.map((j) => j.idempotencyKey)).toEqual(["daily:owner_monthly_report:2027-01-01:a@example.com", "daily:owner_monthly_report:2027-01-01:b@example.com"]);
    expect(queued[0].payload).toMatchObject({ month: "2026-12", to: "a@example.com" });
  });

  it("does not run when it is switched off", async () => {
    await set({ enabled: false });
    expect(await scanMonthlyReport(new Date("2027-01-01T03:30:00Z"))).toEqual({ queued: 0 });
    await set({ enabled: true });
  });

  it("emails the report, marked as automatic, and records a failure with its reason", async () => {
    const job = { month: "2026-11", to: "a@example.com", until: new Date(Date.now() + 3_600_000).toISOString() };
    await sendScheduledReport(job, { id: "x", idempotencyKey: "test:monthly:1" });
    expect(mail.sent[0]).toMatchObject({ to: "a@example.com", subject: "LWE CRM report – November 2026", extras: { autoSubmitted: true } });
    expect(mail.sent[0].html).toMatch(/\/reports/);
    mail.failFor = "b@example.com";
    await expect(sendScheduledReport({ ...job, to: "b@example.com" }, { id: "y", idempotencyKey: "test:monthly:2" })).rejects.toThrow(/Mailbox does not exist/);
    expect(await prisma.automationRun.findUnique({ where: { idempotencyKey: "test:monthly:2" } })).toMatchObject({ status: "FAILED", error: "Delivery uncertain: Mailbox does not exist" });
  });
});

describe("monthly report: by hand", () => {
  const send = (who: typeof admin, body: object) => request(app).post("/api/automations/monthly-report/send-now").set(who.auth).send(body);

  it("previews without sending", async () => {
    const res = await send(admin, { preview: true, month: "2026-02" }).expect(200);
    expect(res.body.data).toMatchObject({ month: "2026-02", label: "February 2026", preview: true, recipients: ["a@example.com", "b@example.com"] });
    expect(res.body.data.text).toMatch(/^Enquiries: /m);
    expect(mail.sent).toHaveLength(0);
  });

  it("reports each address honestly and is audited", async () => {
    mail.failFor = "b@example.com";
    const res = await send(admin, {}).expect(200);
    expect(res.body.data.results).toEqual([{ to: "a@example.com", ok: true }, { to: "b@example.com", ok: false, error: "Mailbox does not exist" }]);
    expect(await prisma.auditLog.count({ where: { action: "automation.monthly_report_send", userId: admin.user.id } })).toBe(1);
  });

  it("refuses people without the permission, bad months, the current month and a disconnected mailbox", async () => {
    await send(exec, { preview: true }).expect(403);
    await request(app).post("/api/automations/monthly-report/send-now").send({ preview: true }).expect(401);
    await send(admin, { month: "2026-13" }).expect(422);
    await send(admin, { month: "2999-01" }).expect(400);
    mail.connected = false;
    await send(admin, {}).expect(409);
  });

  it("counts the enquiries of that month in the office time zone", async () => {
    const total = (text: string) => Number(/^Enquiries: ([\d,]+)/m.exec(text)![1].replace(/,/g, ""));
    const before = await monthlyReportNow({ preview: true, month: "2026-03" });
    const lead = await request(app).post("/api/leads").set(admin.auth).send({ patient: { fullName: "Month Edge", phone: `+9197${Math.floor(1e7 + Math.random() * 8e7)}`, country: "India" }, sourceId: await sourceId() }).expect(201);
    const at = (iso: string) => prisma.lead.update({ where: { id: lead.body.data.id }, data: { createdAt: new Date(iso) } });
    const now = async () => total((await monthlyReportNow({ preview: true, month: "2026-03" }) as { text: string }).text);
    const base = total((before as { text: string }).text);
    await at("2026-02-28T18:30:00Z"); // 1 March 00:00 in India
    expect(await now()).toBe(base + 1);
    await at("2026-03-31T18:30:00Z"); // 1 April 00:00 in India
    expect(await now()).toBe(base);
  });
});
