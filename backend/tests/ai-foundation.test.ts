import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/config/prisma.js";
import { stageOf } from "../src/config/pipeline.js";
import { isStopMessage, messagingDecision } from "../src/services/consent.service.js";
import { sendDueAutoMessages, sendFollowUpMessage } from "../src/services/followup-message.service.js";
import { processInboundMessage } from "../src/services/integration.service.js";
import {
  UncertainOutcomeError, claimJobs, enqueueJob, processDueJobs, recoverStaleJobs, registerJobHandler, retryDelayMs,
} from "../src/services/job-queue.service.js";
import { syncNewPermissions } from "../src/services/permission-sync.service.js";
import { app, userWithToken } from "./helpers.js";

let admin: Awaited<ReturnType<typeof userWithToken>>;
let exec: Awaited<ReturnType<typeof userWithToken>>;

beforeAll(async () => {
  admin = await userWithToken("ADMIN");
  exec = await userWithToken("SALES_EXECUTIVE");
});

const uid = () => Math.random().toString(36).slice(2, 10);
const inbound = (phone: string, body: string) => ({
  channel: "WHATSAPP" as const, externalEventId: `wamid.${uid()}`, threadId: phone, contactName: "Amina Test",
  contactHandle: `+${phone}`, phone: `+${phone}`, body, timestamp: new Date(),
});

describe("job queue: no duplicate work", () => {
  it("creates one job per idempotency key, however often it is enqueued", async () => {
    const key = `test:dup:${uid()}`;
    const results = await Promise.all(Array.from({ length: 5 }, () => enqueueJob("test.noop", { n: 1 }, { idempotencyKey: key })));
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.job.id)).size).toBe(1);
    expect(await prisma.job.count({ where: { idempotencyKey: key } })).toBe(1);
  });

  it("never gives the same job to two workers claiming at the same time", async () => {
    // Jobs left over from other test files would use up the claims below.
    await prisma.job.updateMany({ where: { status: "QUEUED" }, data: { status: "CANCELLED" } });
    const type = `test.claim.${uid()}`;
    for (let i = 0; i < 6; i++) await enqueueJob(type, { i }, { idempotencyKey: `${type}:${i}` });
    const [a, b, c] = await Promise.all([claimJobs(4), claimJobs(4), claimJobs(4)]);
    const mine = [...a, ...b, ...c].filter((j) => j.type === type).map((j) => j.id);
    expect(mine).toHaveLength(6);
    expect(new Set(mine).size).toBe(6);
    await prisma.job.updateMany({ where: { type }, data: { status: "CANCELLED" } });
  });

  it("runs a send exactly once, even when the same send is requested again after it finished", async () => {
    const type = `test.send.${uid()}`;
    let sends = 0;
    registerJobHandler(type, { crashSafe: false, run: async () => { sends++; return { ok: true }; } });
    const key = `${type}:lead-1:followup-day-3`;
    await enqueueJob(type, {}, { idempotencyKey: key });
    await processDueJobs(50);
    await enqueueJob(type, {}, { idempotencyKey: key }); // retry / restart / double click
    await processDueJobs(50);
    expect(sends).toBe(1);
    expect((await prisma.job.findUniqueOrThrow({ where: { idempotencyKey: key } })).status).toBe("SUCCEEDED");
  });

  it("retries a failed job with backoff and fails it after the last attempt", async () => {
    const type = `test.fail.${uid()}`;
    registerJobHandler(type, { crashSafe: true, run: async () => { throw new Error("provider down"); } });
    const { job } = await enqueueJob(type, {}, { idempotencyKey: `${type}:1`, maxAttempts: 2 });
    await processDueJobs(50);
    let row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe("QUEUED");
    expect(row.attempts).toBe(1);
    expect(row.runAt.getTime()).toBeGreaterThan(Date.now() + retryDelayMs(1) - 5_000);
    await prisma.job.update({ where: { id: job.id }, data: { runAt: new Date() } });
    await processDueJobs(50);
    row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe("FAILED");
    expect(row.lastError).toBe("provider down");
  });

  it("never retries a send whose outcome is uncertain", async () => {
    const type = `test.uncertain.${uid()}`;
    let calls = 0;
    registerJobHandler(type, { crashSafe: false, run: async () => { calls++; throw new UncertainOutcomeError("timed out after sending"); } });
    const { job } = await enqueueJob(type, {}, { idempotencyKey: `${type}:1` });
    await processDueJobs(50);
    await processDueJobs(50);
    expect(calls).toBe(1);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("NEEDS_REVIEW");
  });

  it("after a restart, sends left running go to review while crash-safe jobs are retried", async () => {
    const sendType = `test.stale.send.${uid()}`;
    const readType = `test.stale.read.${uid()}`;
    registerJobHandler(sendType, { crashSafe: false, run: async () => undefined });
    registerJobHandler(readType, { crashSafe: true, run: async () => undefined });
    const longAgo = new Date(Date.now() - 60 * 60_000);
    const send = await prisma.job.create({ data: { type: sendType, payload: {}, idempotencyKey: `${sendType}:1`, status: "RUNNING", attempts: 1, lockedAt: longAgo, lockedBy: "old-worker" } });
    const read = await prisma.job.create({ data: { type: readType, payload: {}, idempotencyKey: `${readType}:1`, status: "RUNNING", attempts: 1, lockedAt: longAgo, lockedBy: "old-worker" } });
    await recoverStaleJobs();
    expect((await prisma.job.findUniqueOrThrow({ where: { id: send.id } })).status).toBe("NEEDS_REVIEW");
    expect((await prisma.job.findUniqueOrThrow({ where: { id: read.id } })).status).toBe("QUEUED");
  });

  it("lets an admin retry or cancel a job that needs review, and nobody else", async () => {
    const type = `test.resolve.${uid()}`;
    const job = await prisma.job.create({ data: { type, payload: {}, idempotencyKey: `${type}:1`, status: "NEEDS_REVIEW", attempts: 1 } });
    expect((await request(app).post(`/api/ai/jobs/${job.id}/resolve`).set(exec.auth).send({ action: "cancel" })).status).toBe(403);
    const res = await request(app).post(`/api/ai/jobs/${job.id}/resolve`).set(admin.auth).send({ action: "cancel" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("CANCELLED");
    expect(await prisma.auditLog.count({ where: { action: "ai.job.cancel", entityId: job.id } })).toBe(1);
  });
});

describe("opt-out", () => {
  it("recognises STOP and its equivalents, but not sentences that contain stop", () => {
    for (const s of ["STOP", "stop", " Stop. ", "STOP!", "Unsubscribe", "opt out", "стоп", "توقف", "बंद करो"]) expect(isStopMessage(s), s).toBe(true);
    for (const s of ["please stop calling tomorrow", "stop by the clinic", "stopped", "", "Can I stop my medicine?"]) expect(isStopMessage(s), s).toBe(false);
  });

  it("a STOP message opts the patient out permanently and cancels pending automatic messages and jobs", async () => {
    const phone = `9715${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`;
    const first = await processInboundMessage(inbound(phone, "Hello, I need knee replacement"));
    const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: first.conversationId! }, include: { lead: true } });
    const lead = conv.lead!;
    expect(conv.lastInboundAt).not.toBeNull();
    const auto = await prisma.followUp.create({ data: { leadId: lead.id, dueAt: new Date(Date.now() + 86_400_000), autoSend: true, sendChannel: "WHATSAPP", message: "Following up" } });
    const job = await enqueueJob("ai.send", { patientId: conv.patientId }, { idempotencyKey: `test:optout:${uid()}`, runAt: new Date(Date.now() + 86_400_000) });

    await processInboundMessage(inbound(phone, "STOP"));

    const patient = await prisma.patient.findUniqueOrThrow({ where: { id: conv.patientId! } });
    expect(patient.messagingConsent).toBe("OPTED_OUT");
    expect(patient.consentSource).toContain("STOP");
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("OPTED_OUT");
    expect((await prisma.followUp.findUniqueOrThrow({ where: { id: auto.id } })).status).toBe("CANCELLED");
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.job.id } })).status).toBe("CANCELLED");

    // A later "START" does not opt them back in: only an admin can.
    await processInboundMessage(inbound(phone, "START"));
    expect((await prisma.patient.findUniqueOrThrow({ where: { id: patient.id } })).messagingConsent).toBe("OPTED_OUT");
  });

  it("does not move a patient already in treatment out of their journey, but still stops messages", async () => {
    const phone = `9715${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`;
    const first = await processInboundMessage(inbound(phone, "Hi"));
    const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: first.conversationId! } });
    await prisma.lead.update({ where: { id: conv.leadId! }, data: { status: "TREATMENT_IN_PROGRESS" } });
    await processInboundMessage(inbound(phone, "stop"));
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: conv.leadId! } })).status).toBe("TREATMENT_IN_PROGRESS");
    expect((await prisma.patient.findUniqueOrThrow({ where: { id: conv.patientId! } })).messagingConsent).toBe("OPTED_OUT");
  });

  it("blocks a scheduled follow-up message to an opted-out patient", async () => {
    const phone = `9715${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`;
    const first = await processInboundMessage(inbound(phone, "Hi"));
    const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: first.conversationId! } });
    await prisma.patient.update({ where: { id: conv.patientId! }, data: { messagingConsent: "OPTED_OUT" } });
    const fu = await prisma.followUp.create({ data: { leadId: conv.leadId!, dueAt: new Date(), autoSend: true, sendChannel: "WHATSAPP", message: "Hello again" } });
    await expect(sendFollowUpMessage(fu.id, null)).rejects.toThrow(/opted out/);
    expect((await prisma.followUp.findUniqueOrThrow({ where: { id: fu.id } })).status).toBe("CANCELLED");
    expect(await prisma.message.count({ where: { conversationId: conv.id, direction: "OUTBOUND" } })).toBe(0);
  });

  it("allows replies to contacts who wrote first, but outreach only with a recorded opt-in", () => {
    expect(messagingDecision("UNKNOWN", "REPLY").allowed).toBe(true);
    expect(messagingDecision("UNKNOWN", "OUTREACH").allowed).toBe(false);
    expect(messagingDecision("OPTED_IN", "OUTREACH").allowed).toBe(true);
    expect(messagingDecision("OPTED_OUT", "REPLY").allowed).toBe(false);
    expect(messagingDecision("OPTED_OUT", "OUTREACH").allowed).toBe(false);
  });

  it("only an admin can opt a patient back in after STOP, and every change is audited", async () => {
    const patient = await prisma.patient.create({ data: { code: `PT-T${uid()}`, fullName: "Opt Test", messagingConsent: "OPTED_OUT" } });
    const denied = await request(app).patch(`/api/patients/${patient.id}/consent`).set(exec.auth).send({ consent: "OPTED_IN", source: "Asked on the phone" });
    expect(denied.status).toBe(403);
    const okRes = await request(app).patch(`/api/patients/${patient.id}/consent`).set(admin.auth).send({ consent: "OPTED_IN", source: "Patient asked on the phone to resume" });
    expect(okRes.status).toBe(200);
    expect(okRes.body.data.messagingConsent).toBe("OPTED_IN");
    expect(await prisma.auditLog.count({ where: { action: "patient.consent.update", entityId: patient.id } })).toBe(1);
    expect((await request(app).patch(`/api/patients/${patient.id}/consent`).set(admin.auth).send({ consent: "OPTED_IN" })).status).toBe(422);
  });
});

describe("AI settings and access", () => {
  it("reports the Claude connection without exposing the key", async () => {
    const res = await request(app).get("/api/ai/status").set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ configured: false, connected: false, models: { reply: "claude-sonnet-5-5", classify: "claude-haiku-5-5" } });
    expect(JSON.stringify(res.body)).not.toMatch(/sk-ant/);
    expect((await request(app).get("/api/ai/status").set(exec.auth)).status).toBe(403);
  });

  it("starts in dry-run, and only admins can change the switches", async () => {
    const res = await request(app).get("/api/ai/settings").set(exec.auth);
    expect(res.status).toBe(200);
    expect(res.body.data.dryRun).toBe(true);
    expect((await request(app).patch("/api/ai/settings").set(exec.auth).send({ globalPause: true })).status).toBe(403);
    expect((await request(app).patch("/api/ai/settings").set(admin.auth).send({ unknown: true })).status).toBe(422);
  });

  it("the global pause stops automatic follow-up messages", async () => {
    const phone = `9715${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`;
    const first = await processInboundMessage(inbound(phone, "Hi"));
    const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: first.conversationId! } });
    const fu = await prisma.followUp.create({ data: { leadId: conv.leadId!, dueAt: new Date(Date.now() - 1000), autoSend: true, sendChannel: "WHATSAPP", message: "Hello" } });
    const paused = await request(app).patch("/api/ai/settings").set(admin.auth).send({ globalPause: true });
    expect(paused.status).toBe(200);
    try {
      expect(await sendDueAutoMessages()).toBe(0);
      expect((await prisma.followUp.findUniqueOrThrow({ where: { id: fu.id } })).autoSendAttempts).toBe(0);
    } finally {
      await request(app).patch("/api/ai/settings").set(admin.auth).send({ globalPause: false });
      await prisma.followUp.update({ where: { id: fu.id }, data: { status: "CANCELLED" } });
    }
    expect(await prisma.auditLog.count({ where: { action: "ai.settings.update" } })).toBeGreaterThanOrEqual(2);
  });

  it("new leads start in the AI reply mode chosen in Settings, and it can be applied to open leads", async () => {
    expect((await request(app).get("/api/ai/settings").set(admin.auth)).body.data.defaultLeadAiMode).toBe("AUTO"); // the default
    await request(app).patch("/api/ai/settings").set(admin.auth).send({ defaultLeadAiMode: "OFF" });
    expect((await request(app).patch("/api/ai/settings").set(admin.auth).send({ defaultLeadAiMode: "DRAFT" })).status).toBe(422); // no approval mode
    expect((await request(app).patch("/api/ai/settings").set(exec.auth).send({ defaultLeadAiMode: "AUTO" })).status).toBe(403);
    expect((await request(app).patch("/api/ai/settings").set(admin.auth).send({ defaultLeadAiMode: "FAST" })).status).toBe(422);

    const phone = () => `9716${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`;
    const leadOf = async (p: string) => {
      const r = await processInboundMessage(inbound(p, "Hello"));
      const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: r.conversationId! } });
      return prisma.lead.findUniqueOrThrow({ where: { id: conv.leadId! } });
    };
    const before = await leadOf(phone());
    expect(before.aiMode).toBe("OFF");
    await prisma.lead.update({ where: { id: before.id }, data: { aiMode: "DRAFT" } }); // an old lead from before approvals were removed
    const off = await leadOf(phone());
    await prisma.lead.update({ where: { id: off.id }, data: { aiMode: "OFF" } });
    const closed = await leadOf(phone());
    await prisma.lead.update({ where: { id: closed.id }, data: { status: "DROPPED", aiMode: "DRAFT" } });

    try {
      const set = await request(app).patch("/api/ai/settings").set(admin.auth).send({ defaultLeadAiMode: "AUTO" });
      expect(set.status).toBe(200);
      expect(set.body.data.defaultLeadAiMode).toBe("AUTO");
      expect((await leadOf(phone())).aiMode).toBe("AUTO");

      expect((await request(app).post("/api/ai/settings/apply-lead-mode").set(exec.auth).send({ mode: "AUTO" })).status).toBe(403);
      const applied = await request(app).post("/api/ai/settings/apply-lead-mode").set(admin.auth).send({ mode: "AUTO" });
      expect(applied.status).toBe(200);
      expect(applied.body.data.updated).toBeGreaterThanOrEqual(1);
      const modes = await prisma.lead.findMany({ where: { id: { in: [before.id, off.id, closed.id] } }, select: { id: true, aiMode: true } });
      const mode = (id: string) => modes.find((m) => m.id === id)!.aiMode;
      expect(mode(before.id)).toBe("AUTO");
      expect(mode(off.id)).toBe("OFF");
      expect(mode(closed.id)).toBe("DRAFT");
      expect(await prisma.auditLog.count({ where: { action: "ai.lead_mode.apply_open" } })).toBeGreaterThanOrEqual(1);
    } finally {
      await request(app).patch("/api/ai/settings").set(admin.auth).send({ defaultLeadAiMode: "AUTO" });
      await prisma.lead.updateMany({ where: { aiMode: "AUTO" }, data: { aiMode: "DRAFT" } });
    }
  });

  it("adds permissions from a code update to the default roles at startup, keeping admin changes", async () => {
    const perm = await prisma.permission.findUniqueOrThrow({ where: { key: "ai.review" } });
    await prisma.rolePermission.deleteMany({ where: { permissionId: perm.id } });
    await prisma.permission.delete({ where: { id: perm.id } });
    expect(await syncNewPermissions()).toEqual(["ai.review"]);
    const holders = await prisma.rolePermission.findMany({ where: { permission: { key: "ai.review" } }, include: { role: true } });
    expect(holders.map((h) => h.role.key).sort()).toEqual(["ADMIN", "SALES_DIRECTOR", "SALES_EXECUTIVE", "SALES_MANAGER", "SUPER_ADMIN"]);
    expect(await syncNewPermissions()).toEqual([]);
  });

  it("maps every lead status to one journey stage", () => {
    expect(stageOf("TP_SHARED").key).toBe("QUOTE_SENT");
    expect(stageOf("VIL_PENDING").key).toBe("VISA_TRAVEL");
    expect(stageOf("OPTED_OUT").key).toBe("OPTED_OUT");
  });
});
