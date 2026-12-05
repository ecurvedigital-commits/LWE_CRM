import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/config/prisma.js";
import { app, sourceId, userWithToken } from "./helpers.js";

let admin: Awaited<ReturnType<typeof userWithToken>>;
let exec: Awaited<ReturnType<typeof userWithToken>>;
let exec2: Awaited<ReturnType<typeof userWithToken>>;
let wa: string;

beforeAll(async () => {
  admin = await userWithToken("ADMIN");
  exec = await userWithToken("SALES_EXECUTIVE");
  exec2 = await userWithToken("SALES_EXECUTIVE");
  wa = await sourceId("WhatsApp");
});

const newLead = (phone: string, extra: Record<string, unknown> = {}) => ({ patient: { fullName: "Maria Test", phone, country: "Mozambique" }, sourceId: wa, estimatedValueInr: 450000, ...extra });

describe("leads", () => {
  it("creates a lead with a patient and an activity", async () => {
    const res = await request(app).post("/api/leads").set(admin.auth).send(newLead("+258 84 000 0001"));
    expect(res.status).toBe(201);
    expect(res.body.data.code).toMatch(/^LD-\d{6}$/);
    expect(res.body.data.channel).toBe("WHATSAPP");
    expect(res.body.data.patient.phone).toBe("+258840000001");
    const acts = await request(app).get(`/api/leads/${res.body.data.id}/activities`).set(admin.auth);
    expect(acts.body.data[0].type).toBe("CREATED");
  });

  it("reuses the existing patient and blocks a duplicate open lead", async () => {
    await request(app).post("/api/leads").set(admin.auth).send(newLead("+258840000002")).expect(201);
    const dupe = await request(app).post("/api/leads").set(admin.auth).send(newLead("00258 84 000 0002"));
    expect(dupe.status).toBe(409);
    expect(dupe.body.error.details.code).toMatch(/^LD-/);
    const forced = await request(app).post("/api/leads").set(admin.auth).send({ ...newLead("+258840000002"), allowDuplicate: true });
    expect(forced.status).toBe(201);
    expect(await prisma.patient.count({ where: { phone: "+258840000002" } })).toBe(1);
  });

  it("requires a lead source and a valid phone", async () => {
    expect((await request(app).post("/api/leads").set(admin.auth).send({ patient: { fullName: "X Y", phone: "+258840000003" } })).status).toBe(422);
    expect((await request(app).post("/api/leads").set(admin.auth).send(newLead("abc"))).status).toBe(400);
  });

  it("records status history, sets first response and creates an arrival", async () => {
    const { body } = await request(app).post("/api/leads").set(admin.auth).send(newLead("+258840000004"));
    const id = body.data.id;
    const r = await request(app).patch(`/api/leads/${id}/status`).set(admin.auth).send({ status: "ARRIVAL" });
    expect(r.status).toBe(200);
    expect(r.body.data.firstResponseAt).toBeTruthy();
    expect(r.body.data.convertedAt).toBeTruthy();
    expect(await prisma.patientArrival.count({ where: { leadId: id } })).toBe(1);
    const hist = await prisma.leadActivity.findFirst({ where: { leadId: id, type: "STATUS_CHANGED" } });
    expect(hist?.fromStatus).toBe("NEW_LEAD");
    expect(hist?.toStatus).toBe("ARRIVAL");
  });

  it("requires a reason to drop a lead", async () => {
    const { body } = await request(app).post("/api/leads").set(admin.auth).send(newLead("+258840000005"));
    expect((await request(app).patch(`/api/leads/${body.data.id}/status`).set(admin.auth).send({ status: "DROPPED" })).status).toBe(400);
    expect((await request(app).patch(`/api/leads/${body.data.id}/status`).set(admin.auth).send({ status: "DROPPED", lostReason: "Cost too high" })).status).toBe(200);
  });

  it("scopes executives to their own leads", async () => {
    const mine = await request(app).post("/api/leads").set(exec.auth).send(newLead("+258840000006"));
    expect(mine.body.data.ownerId).toBe(exec.user.id);
    const other = await request(app).post("/api/leads").set(admin.auth).send(newLead("+258840000007", { ownerId: exec2.user.id }));
    const list = await request(app).get("/api/leads?pageSize=200").set(exec.auth);
    expect(list.body.data.length).toBeGreaterThan(0);
    expect(list.body.data.every((l: { ownerId: string }) => l.ownerId === exec.user.id)).toBe(true);
    expect((await request(app).get(`/api/leads/${other.body.data.id}`).set(exec.auth)).status).toBe(404);
    expect((await request(app).patch(`/api/leads/${other.body.data.id}/status`).set(exec.auth).send({ status: "CONTACTED" })).status).toBe(404);
  });

  it("enforces permissions on the backend", async () => {
    const { body } = await request(app).post("/api/leads").set(exec.auth).send(newLead("+258840000008"));
    expect((await request(app).delete(`/api/leads/${body.data.id}`).set(exec.auth)).status).toBe(403);
    expect((await request(app).post(`/api/leads/${body.data.id}/assign`).set(exec.auth).send({ ownerId: exec2.user.id })).status).toBe(403);
    expect((await request(app).get("/api/leads?format=csv").set(exec.auth)).status).toBe(403);
    expect((await request(app).get("/api/reports/overview").set(exec.auth)).status).toBe(403);
    expect((await request(app).post("/api/users").set(exec.auth).send({})).status).toBe(403);
  });

  it("assigns, soft-deletes and audits", async () => {
    const { body } = await request(app).post("/api/leads").set(admin.auth).send(newLead("+258840000009"));
    const a = await request(app).post(`/api/leads/${body.data.id}/assign`).set(admin.auth).send({ ownerId: exec.user.id });
    expect(a.body.data.owner.id).toBe(exec.user.id);
    expect(await prisma.notification.count({ where: { userId: exec.user.id, type: "lead.assigned" } })).toBeGreaterThan(0);
    await request(app).delete(`/api/leads/${body.data.id}`).set(admin.auth).expect(200);
    expect((await request(app).get(`/api/leads/${body.data.id}`).set(admin.auth)).status).toBe(404);
    expect(await prisma.auditLog.count({ where: { action: "lead.delete", entityId: body.data.id } })).toBe(1);
  });

  it("filters, sorts, paginates and exports", async () => {
    const res = await request(app).get("/api/leads?page=1&pageSize=2&sortBy=patientName&sortDir=asc&status=NEW_LEAD,CONTACTED").set(admin.auth);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeLessThanOrEqual(2);
    expect(res.body.meta).toMatchObject({ page: 1, pageSize: 2 });
    const csv = await request(app).get("/api/leads?format=csv").set(admin.auth);
    expect(csv.headers["content-type"]).toMatch(/text\/csv/);
    expect(csv.text).toContain("Lead ID");
    const summary = await request(app).get("/api/leads/summary").set(admin.auth);
    expect(summary.body.data.total).toBeGreaterThan(0);
  });

  it("keeps nextFollowUpAt in sync with follow-ups", async () => {
    const { body } = await request(app).post("/api/leads").set(admin.auth).send(newLead("+258840000010"));
    const due = new Date(Date.now() + 3600_000).toISOString();
    const fu = await request(app).post("/api/followups").set(admin.auth).send({ leadId: body.data.id, dueAt: due, type: "CALL" });
    expect(fu.status).toBe(201);
    let lead = await prisma.lead.findUniqueOrThrow({ where: { id: body.data.id } });
    expect(lead.nextFollowUpAt?.toISOString()).toBe(due);
    const later = new Date(Date.now() + 86400_000).toISOString();
    await request(app).patch(`/api/followups/${fu.body.data.id}/complete`).set(admin.auth).send({ outcome: "Spoke to patient", next: { dueAt: later, type: "WHATSAPP" } }).expect(200);
    lead = await prisma.lead.findUniqueOrThrow({ where: { id: body.data.id } });
    expect(lead.nextFollowUpAt?.toISOString()).toBe(later);
    const counts = await request(app).get("/api/followups/counts").set(admin.auth);
    expect(counts.body.data.completed).toBeGreaterThan(0);
  });

  it("saves each scheduled follow-up with its own type, channel and message", async () => {
    const lead = await request(app).post("/api/leads").set(admin.auth).send(newLead("+258840000011", {
      patient: { fullName: "Scheduled Follow-up Test", phone: "+258840000011", email: "scheduled-followup@example.test", country: "Mozambique" },
    }));
    expect(lead.status).toBe(201);
    const firstDueAt = new Date(Date.now() + 86400_000).toISOString();
    const secondDueAt = new Date(Date.now() + 2 * 86400_000).toISOString();

    const response = await request(app).post("/api/followups").set(admin.auth).send({
      leadId: lead.body.data.id,
      autoSend: true,
      schedule: [
        { dueAt: firstDueAt, type: "EMAIL", sendChannel: "GMAIL", message: "Email follow-up" },
        { dueAt: secondDueAt, type: "WHATSAPP", sendChannel: "WHATSAPP", message: "WhatsApp follow-up" },
      ],
    });

    expect(response.status).toBe(201);
    expect(response.body.data).toHaveLength(2);
    expect(response.body.data.map((row: { type: string; sendChannel: string; message: string }) => ({
      type: row.type,
      sendChannel: row.sendChannel,
      message: row.message,
    }))).toEqual([
      { type: "EMAIL", sendChannel: "GMAIL", message: "Email follow-up" },
      { type: "WHATSAPP", sendChannel: "WHATSAPP", message: "WhatsApp follow-up" },
    ]);
  });

  it("adds dates from the edit endpoint without replacing the existing follow-up", async () => {
    const lead = await request(app).post("/api/leads").set(admin.auth).send(newLead("+258840000012", {
      patient: { fullName: "Edited Follow-up Test", phone: "+258840000012", email: "edited-followup@example.test", country: "Mozambique" },
    }));
    expect(lead.status).toBe(201);
    const original = await request(app).post("/api/followups").set(admin.auth).send({
      leadId: lead.body.data.id,
      dueAt: new Date(Date.now() + 86400_000).toISOString(),
      type: "CALL",
    });
    expect(original.status).toBe(201);
    const currentDueAt = new Date(Date.now() + 2 * 86400_000).toISOString();
    const addedDueAt = new Date(Date.now() + 3 * 86400_000).toISOString();

    const response = await request(app).put(`/api/followups/${original.body.data.id}`).set(admin.auth).send({
      autoSend: true,
      schedule: [
        { dueAt: currentDueAt, type: "EMAIL", sendChannel: "GMAIL", message: "Updated email" },
        { dueAt: addedDueAt, type: "WHATSAPP", sendChannel: "WHATSAPP", message: "New WhatsApp follow-up" },
      ],
    });

    expect(response.status).toBe(200);
    expect(response.body.data.id).toBe(original.body.data.id);
    const saved = await prisma.followUp.findMany({ where: { leadId: lead.body.data.id }, orderBy: { dueAt: "asc" } });
    expect(saved).toHaveLength(2);
    expect(saved.map((row) => ({ type: row.type, sendChannel: row.sendChannel, message: row.message }))).toEqual([
      { type: "EMAIL", sendChannel: "GMAIL", message: "Updated email" },
      { type: "WHATSAPP", sendChannel: "WHATSAPP", message: "New WhatsApp follow-up" },
    ]);
  });
});
