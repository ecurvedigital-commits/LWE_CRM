import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/config/prisma.js";
import { isFormLeadSubject } from "../src/integrations/form-lead-email.js";
import { adapters } from "../src/integrations/registry.js";
import { sendDigest } from "../src/services/automation/workflows/retention.js";
import { flushAutomationEvents } from "../src/services/automation/index.js";
import { clearAutomationSettingsCache, updateAutomationSettings } from "../src/services/automation/settings.js";
import { updateAiSettings } from "../src/services/ai-settings.service.js";
import { processInboundMessage } from "../src/services/integration.service.js";
import { processDueJobs } from "../src/services/job-queue.service.js";
import { app, userWithToken } from "./helpers.js";

const template = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ externalId: "wamid.t" })));
vi.mock("../src/integrations/whatsapp.js", async (orig) => ({ ...(await orig<typeof import("../src/integrations/whatsapp.js")>()), sendWhatsAppTemplate: template }));

// No DNS in tests: only this made-up domain counts as "not a real mailbox".
vi.mock("../src/utils/mail-domain.js", () => ({ canReceiveMail: async (e: string) => !e.endsWith("@no-such-domain.test") }));

const uid = () => Math.random().toString(36).slice(2, 10);
const phoneNo = () => `9197${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
const OWNER = "9876501234";
const CHANNELS = ["GMAIL", "WHATSAPP"] as const;
const sent: { channel: string; to: string; subject?: string | null; body: string; html?: string }[] = [];
const before = new Map<string, string | undefined>();
let admin: Awaited<ReturnType<typeof userWithToken>>;

async function settle() {
  for (let i = 0; i < 10; i++) {
    await flushAutomationEvents();
    if ((await processDueJobs(50)) === 0) break;
  }
  await flushAutomationEvents();
}
async function inbound(phone: string, body = "Need a knee\nreplacement quote") {
  const r = await processInboundMessage({ channel: "WHATSAPP", externalEventId: `wamid.${uid()}`, threadId: phone, contactName: "Alert Patient", contactHandle: `+${phone}`, phone: `+${phone}`, body, timestamp: new Date() });
  await settle();
  return prisma.lead.findUniqueOrThrow({ where: { id: (await prisma.conversation.findUniqueOrThrow({ where: { id: r.conversationId! } })).leadId! } });
}
const alertRuns = (leadId: string) => prisma.automationRun.findMany({ where: { leadId, idempotencyKey: { startsWith: "auto:lead_alert:" } } });
const configure = (leadAlert: Record<string, unknown>) => updateAutomationSettings({ leadAlert }, admin.user.id);

beforeAll(async () => {
  admin = await userWithToken("ADMIN");
  await updateAiSettings({ globalPause: false, dryRun: true }, admin.user.id);
  for (const channel of CHANNELS) {
    before.set(channel, (await prisma.channelConnection.findUnique({ where: { channel } }))?.status);
    await prisma.channelConnection.upsert({ where: { channel }, update: { status: "CONNECTED" }, create: { channel, status: "CONNECTED" } });
    vi.spyOn(adapters[channel]! as { send: (...a: any[]) => Promise<unknown> }, "send").mockImplementation(async (_c: unknown, t: { contactHandle: string; subject?: string; html?: string }, body: string) => {
      sent.push({ channel, to: t.contactHandle, subject: t.subject, body, html: t.html });
      return { externalId: uid() };
    });
  }
});
beforeEach(() => { sent.length = 0; template.mockClear(); });
afterAll(async () => {
  vi.restoreAllMocks();
  for (const channel of CHANNELS) await prisma.channelConnection.update({ where: { channel }, data: { status: (before.get(channel) ?? "NOT_CONFIGURED") as "CONNECTED" } });
  await prisma.automationSettings.deleteMany({});
  clearAutomationSettingsCache();
});

describe("new-lead alerts", () => {
  it("emails and WhatsApps a new lead once, even in dry run", async () => {
    const cfg = await configure({ emails: ["Owner@Example.com"], whatsappNumbers: [OWNER], whatsappTemplate: "new_lead_alert" });
    expect(cfg.leadAlert.whatsappNumbers).toEqual([`+91${OWNER}`]);
    const phone = phoneNo();
    const lead = await inbound(phone);
    await inbound(phone, "Any update?");

    const mails = sent.filter((s) => s.to === "owner@example.com");
    expect(mails).toHaveLength(1);
    expect(mails[0].body).toContain(phone);
    expect(mails[0].body).toContain("knee");
    // The alert must never be read back as a website lead.
    expect(isFormLeadSubject(mails[0].subject)).toBe(false);
    expect(template).toHaveBeenCalledTimes(1);
    expect(template.mock.calls[0][1]).toBe(`+91${OWNER}`);
    expect(template.mock.calls[0][2]).toMatchObject({ name: "new_lead_alert", params: ["Alert Patient", `+${phone}`, expect.any(String), "Need a knee replacement quote", lead.code] });
    expect((await alertRuns(lead.id)).map((r) => r.status)).toEqual(["SUCCESS", "SUCCESS"]);
  });

  it("without a template, uses WhatsApp only inside the 24-hour window and says why otherwise", async () => {
    await configure({ emails: ["owner@example.com"], whatsappNumbers: [OWNER], whatsappTemplate: "" });
    const closed = await inbound(phoneNo());
    expect((await alertRuns(closed.id)).find((r) => r.status === "FAILED")?.summary).toContain("approved template");
    expect(sent.filter((s) => s.channel === "GMAIL" && s.to === "owner@example.com")).toHaveLength(1);

    // The owner writes to the business number: that opens the window and does not alert them about themselves.
    const own = await inbound(`91${OWNER}`, "Hi");
    expect(await alertRuns(own.id)).toHaveLength(0);
    sent.length = 0;
    await inbound(phoneNo());
    expect(sent.filter((s) => s.channel === "WHATSAPP" && s.to === `+91${OWNER}`)).toHaveLength(1);
  });

  it("emails the daily report as HTML to the owner and never to a login that is not a mailbox", async () => {
    await prisma.user.update({ where: { id: admin.user.id }, data: { email: `login-${uid()}@no-such-domain.test` } });
    await updateAutomationSettings({ digest: { extraEmails: ["report@example.com"], recipientUserIds: [admin.user.id] }, leadAlert: { emails: [], whatsappNumbers: [] } }, admin.user.id);
    const lead = await inbound(phoneNo(), "<b>Knee</b>");
    await prisma.patient.update({ where: { id: lead.patientId }, data: { fullName: "Eve <script>" } });
    await prisma.followUp.create({ data: { leadId: lead.id, dueAt: new Date(Date.now() - 60 * 86_400_000 * 50), title: "Call about reports" } });
    sent.length = 0;
    const out = await sendDigest("evening", `test:digest:${uid()}`);
    expect(sent.map((s) => s.to)).toEqual(["report@example.com"]);
    expect(out.emails).toBe(1);
    expect(out.notes.join()).toContain("no real mailbox");
    expect(sent[0].subject).toMatch(/^LWE CRM report – /);
    expect(sent[0].html).toContain("Eve &lt;script&gt;");
    expect(sent[0].html).not.toContain("<script>");
    expect(sent[0].html).toContain("Call about reports");
    expect(out.activity.find((a) => a.label === "WhatsApp messages received")!.value).toBeGreaterThan(0);
    if (process.env.DIGEST_HTML) (await import("node:fs")).writeFileSync(process.env.DIGEST_HTML, sent[0].html!);

    // One owner email and number for everything: outside the 24-hour window WhatsApp gets the template, inside it the full report.
    const far = `98${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
    await updateAutomationSettings({ digest: { extraEmails: [], whatsappTemplate: "daily_report" }, leadAlert: { emails: ["owner@example.com"], whatsappNumbers: [far] } }, admin.user.id);
    await prisma.leadActivity.create({ data: { leadId: lead.id, type: "STATUS_CHANGED", fromStatus: "NEW_LEAD", toStatus: "TP_SHARED", description: "x" } });
    sent.length = 0; template.mockClear();
    const both = await sendDigest("evening", `test:digest:${uid()}`);
    expect(both).toMatchObject({ emails: 1, whatsapp: 1 });
    expect(both.deals).toContainEqual(expect.objectContaining({ code: lead.code, from: "New lead", to: "Treatment plan shared" }));
    const params = (template.mock.calls[0][2] as { params: string[] }).params;
    expect(params).toHaveLength(5);
    expect(params.every((v) => v && !/\n/.test(v))).toBe(true);
    await inbound(`91${far}`, "Hi");
    sent.length = 0; template.mockClear();
    await sendDigest("evening", `test:digest:${uid()}`);
    expect(template).not.toHaveBeenCalled();
    expect(sent.find((s) => s.channel === "WHATSAPP" && s.to === `+91${far}`)?.body).toContain("*Deals and status changes");
    await updateAutomationSettings({ digest: { extraEmails: [], recipientUserIds: [], whatsappTemplate: "" }, leadAlert: { emails: [], whatsappNumbers: [] } }, admin.user.id);
  });

  it("falls back to the daily report's addresses, can be switched off, and has an admin-only test", async () => {
    await updateAutomationSettings({ digest: { extraEmails: ["report@example.com"] }, leadAlert: { emails: [], whatsappNumbers: [] } }, admin.user.id);
    await inbound(phoneNo());
    expect(sent.filter((s) => s.to === "report@example.com")).toHaveLength(1);
    const res = await request(app).post("/api/automations/lead-alert/test").set(admin.auth).expect(200);
    expect(res.body.data).toEqual([{ via: "EMAIL", to: "report@example.com", ok: true }]);
    await request(app).post("/api/automations/lead-alert/test").set((await userWithToken("SALES_EXECUTIVE")).auth).expect(403);

    await configure({ enabled: false });
    expect(await alertRuns((await inbound(phoneNo())).id)).toHaveLength(0);
    await expect(configure({ whatsappNumbers: ["12"] })).rejects.toThrow();
  });
});
