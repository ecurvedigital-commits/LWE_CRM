import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/config/prisma.js";
import { uploadDir } from "../src/middleware/upload.js";
import { flushAutomationEvents } from "../src/services/automation/index.js";
import { clearAutomationSettingsCache, updateAutomationSettings } from "../src/services/automation/settings.js";
import { invalidateRules } from "../src/services/automation/rules.js";
import { scanPreVisit } from "../src/services/automation/workflows/care.js";
import { scanPartnerAlerts, scanPaymentReminders } from "../src/services/automation/workflows/accounts.js";
import { updateAiSettings } from "../src/services/ai-settings.service.js";
import { processInboundMessage } from "../src/services/integration.service.js";
import { processDueJobs } from "../src/services/job-queue.service.js";
import { app, userWithToken } from "./helpers.js";

/**
 * Phase 3: visits & care (checklist, reminders, check-ins, hospital requests, advisories) and accounts
 * (dues, payments, receipts, invoices, refunds, reminders, partner alerts). Patient messages run in dry-run;
 * Gmail sending is replaced by a fake that records the email.
 */

const sentEmails: { to?: string; subject?: string; files: number }[] = [];
vi.mock("../src/services/integration.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/services/integration.service.js")>();
  const { prisma: db } = await import("../src/config/prisma.js");
  return {
    ...real,
    isConnected: async (c: string) => c === "GMAIL" || (await real.isConnected(c as never)),
    sendViaChannel: async (user: { id: string } | null, conversationId: string, body: string, files?: unknown[], _refs?: unknown, email?: { to?: string; subject?: string }) => {
      sentEmails.push({ to: email?.to, subject: email?.subject, files: files?.length ?? 0 });
      return db.message.create({ data: { conversationId, direction: "OUTBOUND", kind: "EMAIL", body, status: "SENT", senderUserId: user?.id ?? null } });
    },
  };
});

const uid = () => Math.random().toString(36).slice(2, 10);
const phoneNo = () => `9197${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
const DAY = 86_400_000;

async function settle() {
  for (let i = 0; i < 10; i++) {
    await flushAutomationEvents();
    if ((await processDueJobs(50)) === 0) break;
  }
  await flushAutomationEvents();
}
const inbound = (phone: string, body: string) =>
  processInboundMessage({ channel: "WHATSAPP", externalEventId: `wamid.${uid()}`, threadId: phone, contactName: "Amina Test", contactHandle: `+${phone}`, phone: `+${phone}`, body, timestamp: new Date() });

let admin: Awaited<ReturnType<typeof userWithToken>>;
let admin2: Awaited<ReturnType<typeof userWithToken>>;
let exec: Awaited<ReturnType<typeof userWithToken>>;
let hospital: { id: string; email: string | null; city: string };

/** A WhatsApp lead (patient abroad, cardiac treatment) owned by the admin. */
async function newLead(opts: { country?: string; owner?: string } = {}) {
  const phone = phoneNo();
  await inbound(phone, "Hello, I need heart surgery details");
  await settle();
  const lead = await prisma.lead.findFirstOrThrow({ where: { patient: { phone: { contains: phone.slice(-10) } } }, orderBy: { createdAt: "desc" } });
  const treatment = await prisma.treatment.findFirst({ where: { category: "Cardiac" } });
  await prisma.patient.update({ where: { id: lead.patientId }, data: { country: opts.country ?? "Kenya", city: "Nairobi" } });
  return prisma.lead.update({ where: { id: lead.id }, data: { ownerId: opts.owner ?? admin.user.id, treatmentId: treatment?.id, hospitalId: hospital.id }, include: { patient: true } });
}

const createArrival = (leadId: string, body: Record<string, unknown>) =>
  request(app).post("/api/arrivals").set(admin.auth).send({ leadId, hospitalId: hospital.id, coordinatorId: admin.user.id, ...body });

beforeAll(async () => {
  admin = await userWithToken("ADMIN");
  admin2 = await userWithToken("ADMIN");
  exec = await userWithToken("SALES_EXECUTIVE");
  await updateAiSettings({ globalPause: false, dryRun: true, sendWindowStart: 0, sendWindowEnd: 24 }, admin.user.id);
  await updateAutomationSettings({ officeHours: { timezone: "Asia/Kolkata", days: [0, 1, 2, 3, 4, 5, 6], start: "00:00", end: "23:59", holidays: [] }, welcome: { enabled: false } }, admin.user.id);
  clearAutomationSettingsCache();
  invalidateRules();
  hospital = await prisma.hospital.create({ data: { name: `Care Test Hospital ${uid()}`, city: "Delhi", email: `desk-${uid()}@hospital.test`, contactPerson: "Dr Mehta" } });
});
afterAll(async () => {
  await prisma.automationSettings.deleteMany({});
  clearAutomationSettingsCache();
});

describe("visits: checklist", () => {
  it("creates the checklist once when a visit is confirmed", async () => {
    const lead = await newLead();
    const res = await createArrival(lead.id, { status: "CONFIRMED", expectedArrivalDate: new Date(Date.now() + 20 * DAY).toISOString(), attendants: 1 });
    expect(res.status).toBe(201);
    await settle();
    const tasks = await prisma.followUp.findMany({ where: { leadId: lead.id, source: "RULE", status: "PENDING" } });
    const titles = tasks.map((t) => t.title);
    expect(titles).toEqual(expect.arrayContaining([
      "Confirm the doctor appointment (date and time)", "Request the visa invitation letter from the hospital", "Arrange the pickup",
      "Collect fitness reports and the blood group", "Collect attendant details (1)", "Check whether an interpreter is needed",
    ]));
    expect(tasks.every((t) => t.assignedToId === admin.user.id)).toBe(true);
    const arrival = await prisma.patientArrival.findUniqueOrThrow({ where: { leadId: lead.id } });
    expect(arrival.checklistCreatedAt).not.toBeNull();

    // Back to expected and confirmed again: no second checklist.
    await request(app).put(`/api/arrivals/${arrival.id}`).set(admin.auth).send({ status: "EXPECTED" }).expect(200);
    await request(app).put(`/api/arrivals/${arrival.id}`).set(admin.auth).send({ status: "CONFIRMED" }).expect(200);
    await settle();
    expect(await prisma.followUp.count({ where: { leadId: lead.id, source: "RULE" } })).toBe(tasks.length);
  });

  it("leaves out travel items for a local patient", async () => {
    const lead = await newLead({ country: "India" });
    await prisma.patient.update({ where: { id: lead.patientId }, data: { city: "Delhi" } });
    await createArrival(lead.id, { status: "CONFIRMED", expectedArrivalDate: new Date(Date.now() + 20 * DAY).toISOString() }).expect(201);
    await settle();
    const titles = (await prisma.followUp.findMany({ where: { leadId: lead.id, source: "RULE" } })).map((t) => t.title);
    expect(titles).not.toContain("Arrange the pickup");
    expect(titles).not.toContain("Request the visa invitation letter from the hospital");
  });
});

describe("visits: reminders", () => {
  it("sends the day-before reminder and asks for missing pickup details", async () => {
    const lead = await newLead();
    await createArrival(lead.id, { status: "CONFIRMED", expectedArrivalDate: new Date(Date.now() + DAY + 60_000).toISOString(), pickupArranged: true, pickupDriverName: "Raj" }).expect(201);
    await settle();
    await scanPreVisit();
    await settle();
    const arrival = await prisma.patientArrival.findUniqueOrThrow({ where: { leadId: lead.id } });
    const runs = await prisma.automationRun.findMany({ where: { entityId: arrival.id, idempotencyKey: { startsWith: "auto:previsit:" } } });
    expect(runs.map((r) => r.status)).toEqual(["DRY_RUN"]);
    expect(runs[0].idempotencyKey).toMatch(/:t1$/);
    const urgent = await prisma.followUp.findFirst({ where: { leadId: lead.id, category: "AIRPORT_PICKUP", priority: "URGENT" } });
    expect(urgent?.title).toBe("Pickup details missing for tomorrow's visit");
  });

  it("adds the pickup message when all pickup details are filled in", async () => {
    const lead = await newLead();
    await createArrival(lead.id, {
      status: "CONFIRMED", expectedArrivalDate: new Date(Date.now() + DAY + 60_000).toISOString(), pickupArranged: true,
      pickupDriverName: "Raj", pickupDriverPhone: "+919800000000", pickupVehicleNumber: "DL 1C 1234", pickupPoint: "Terminal 3", pickupTime: new Date(Date.now() + DAY).toISOString(),
    }).expect(201);
    await settle();
    await scanPreVisit();
    await settle();
    const arrival = await prisma.patientArrival.findUniqueOrThrow({ where: { leadId: lead.id } });
    const keys = (await prisma.automationRun.findMany({ where: { entityId: arrival.id, idempotencyKey: { startsWith: "auto:previsit:" } } })).map((r) => r.idempotencyKey);
    expect(keys.some((k) => k?.endsWith(":t1:pickup"))).toBe(true);
    expect(await prisma.followUp.count({ where: { leadId: lead.id, category: "AIRPORT_PICKUP", priority: "URGENT" } })).toBe(0);
  });

  it("skips a reminder planned for a date that changed", async () => {
    const lead = await newLead();
    const res = await createArrival(lead.id, { status: "CONFIRMED", expectedArrivalDate: new Date(Date.now() + 3 * DAY + 60_000).toISOString() }).expect(201);
    await settle();
    await scanPreVisit();
    await request(app).put(`/api/arrivals/${res.body.data.id}`).set(admin.auth).send({ expectedArrivalDate: new Date(Date.now() + 10 * DAY).toISOString() }).expect(200);
    await settle();
    const run = await prisma.automationRun.findFirst({ where: { entityId: res.body.data.id, idempotencyKey: { startsWith: "auto:previsit:" } } });
    expect(run?.status).toBe("SKIPPED");
    expect(run?.reason).toBe("RESCHEDULED");
  });
});

describe("care: check-ins", () => {
  it("plans the stay check-in on admission and the post-discharge ones on discharge", async () => {
    const lead = await newLead();
    const res = await createArrival(lead.id, { status: "ARRIVED", expectedArrivalDate: new Date().toISOString() }).expect(201);
    const id = res.body.data.id;
    await request(app).put(`/api/arrivals/${id}`).set(admin.auth).send({ status: "ADMITTED" }).expect(200);
    await flushAutomationEvents();
    const stay = await prisma.job.findFirst({ where: { entityId: id, type: "auto.care_checkin", idempotencyKey: { startsWith: `auto:care:stay:${id}` } } });
    expect(stay?.status).toBe("QUEUED");

    await request(app).put(`/api/arrivals/${id}`).set(admin.auth).send({ status: "DISCHARGED" }).expect(200);
    await flushAutomationEvents();
    const after = await prisma.job.findMany({ where: { entityId: id, type: "auto.care_checkin" } });
    expect(after.find((j) => j.id === stay!.id)?.status).toBe("CANCELLED");
    expect(after.filter((j) => j.idempotencyKey.startsWith(`auto:care:discharge:${id}`) && j.status === "QUEUED")).toHaveLength(3);
    const arrival = await prisma.patientArrival.findUniqueOrThrow({ where: { id } });
    expect(arrival.dischargedAt).not.toBeNull();
  });

  it("hands a worrying reply during the stay to the coordinator without replying", async () => {
    const lead = await newLead();
    await createArrival(lead.id, { status: "ADMITTED", expectedArrivalDate: new Date().toISOString() }).expect(201);
    await settle();
    const phone = lead.patient.phone!.replace(/^\+/, "");
    const before = await prisma.message.count({ where: { conversation: { leadId: lead.id }, direction: "OUTBOUND" } });
    await inbound(phone, "My father has a fever and a lot of pain since morning");
    await settle();
    const task = await prisma.followUp.findFirst({ where: { leadId: lead.id, category: "CALL_PATIENT", priority: "URGENT" } });
    expect(task?.title).toContain("worrying reply");
    expect(await prisma.message.count({ where: { conversation: { leadId: lead.id }, direction: "OUTBOUND", automationSource: { not: null } } })).toBe(before);
  });
});

describe("hospital requests", () => {
  async function reportFor(lead: { id: string; patientId: string }) {
    const storageKey = `test-${uid()}.pdf`;
    fs.writeFileSync(path.join(uploadDir, storageKey), "%PDF-1.4 test");
    return prisma.patientDocument.create({ data: { patientId: lead.patientId, leadId: lead.id, type: "MEDICAL_REPORT", fileName: "echo.pdf", storageKey, mimeType: "application/pdf", sizeBytes: 13 } });
  }

  it("needs approval before medical reports go to a hospital, then emails them", async () => {
    const lead = await newLead();
    const doc = await reportFor(lead);
    const res = await request(app).post(`/api/leads/${lead.id}/hospital-requests`).set(admin.auth).send({ kind: "OPINION_ESTIMATE", hospitalId: hospital.id, documentIds: [doc.id] });
    expect(res.status).toBe(201);
    expect(res.body.data.subject).toContain(lead.code);
    expect(res.body.data.body).not.toContain(lead.patient.phone!);
    const sent = await request(app).post(`/api/hospital-requests/${res.body.data.id}/send`).set(admin.auth).expect(200);
    expect(sent.body.data.status).toBe("PENDING_APPROVAL");
    expect(sentEmails.some((e) => e.subject === res.body.data.subject)).toBe(false);

    await request(app).post(`/api/automations/approvals/${sent.body.data.approvalId}/approve`).set(admin.auth).send({}).expect(200);
    const row = await prisma.hospitalRequest.findUniqueOrThrow({ where: { id: res.body.data.id } });
    expect(row.status).toBe("SENT");
    expect(row.requestedAt).not.toBeNull();
    expect(sentEmails.find((e) => e.subject === row.subject)).toMatchObject({ to: hospital.email, files: 1 });
    // The hospital thread is not linked to the patient (patient automations never use it).
    const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: row.conversationId! } });
    expect(conv.patientId).toBeNull();
    expect(conv.leadId).toBeNull();
  });

  it("marks the invitation letter requested and links the hospital's reply without creating a patient", async () => {
    const lead = await newLead();
    const res = await request(app).post(`/api/leads/${lead.id}/hospital-requests`).set(admin.auth).send({ kind: "VISA_INVITATION", hospitalId: hospital.id }).expect(201);
    const sent = await request(app).post(`/api/hospital-requests/${res.body.data.id}/send`).set(admin.auth).expect(200);
    expect(sent.body.data.status).toBe("SENT");
    const vil = await prisma.visaInvitationLetter.findFirstOrThrow({ where: { leadId: lead.id } });
    expect(vil.status).toBe("REQUESTED");
    expect(vil.requestedAt).not.toBeNull();

    const patients = await prisma.patient.count();
    const leads = await prisma.lead.count();
    const r = await processInboundMessage({
      channel: "GMAIL", externalEventId: `gm-${uid()}`, threadId: `thread-${uid()}`, contactName: "Hospital desk", contactHandle: hospital.email!, email: hospital.email!,
      subject: `Re: ${res.body.data.subject}`, body: "Please find the invitation letter attached.", kind: "EMAIL", timestamp: new Date(),
    });
    expect(await prisma.patient.count()).toBe(patients);
    expect(await prisma.lead.count()).toBe(leads);
    const row = await prisma.hospitalRequest.findUniqueOrThrow({ where: { id: res.body.data.id } });
    expect(row.status).toBe("RESPONDED");
    expect(row.conversationId).toBe(r.conversationId);
  });

  it("keeps other owners' leads private", async () => {
    const lead = await newLead();
    await request(app).get(`/api/leads/${lead.id}/hospital-requests`).set(exec.auth).expect(404);
  });
});

describe("patient advisories", () => {
  it("previews, then queues one message per patient", async () => {
    const h = await prisma.hospital.create({ data: { name: `Advisory Hospital ${uid()}`, city: "Pune" } });
    const leads = [];
    for (let i = 0; i < 2; i++) {
      const l = await newLead();
      await prisma.lead.update({ where: { id: l.id }, data: { hospitalId: h.id } });
      await request(app).post("/api/arrivals").set(admin.auth).send({ leadId: l.id, hospitalId: h.id, status: "EXPECTED", expectedArrivalDate: new Date(Date.now() + 15 * DAY).toISOString() }).expect(201);
      leads.push(l);
    }
    await prisma.patient.update({ where: { id: leads[1].patientId }, data: { messagingConsent: "OPTED_OUT" } });
    const text = "The OPD at the hospital is closed on Monday for maintenance.";
    const dry = await request(app).post("/api/automations/broadcast").set(admin.auth).send({ text, filters: { hospitalId: h.id } }).expect(200);
    expect(dry.body.data).toMatchObject({ dryRun: true, matched: 2, recipients: 1, skipped: { OPTED_OUT: 1 } });
    expect(dry.body.data.samples[0].text).toContain(text);

    const real = await request(app).post("/api/automations/broadcast").set(admin.auth).send({ text, dryRun: false, filters: { hospitalId: h.id } }).expect(200);
    expect(real.body.data.status).toBe("QUEUED");
    const jobs = await prisma.job.findMany({ where: { type: "auto.advisory", idempotencyKey: { startsWith: `auto:broadcast:${real.body.data.broadcastId}:` } } });
    expect(jobs).toHaveLength(1);
    await request(app).post("/api/automations/broadcast").set(exec.auth).send({ text, filters: {} }).expect(403);
  });

  it("needs a second person to approve an advisory to more than 50 patients", async () => {
    const h = await prisma.hospital.create({ data: { name: `Big Advisory Hospital ${uid()}`, city: "Pune" } });
    for (let i = 0; i < 51; i++) {
      const p = await prisma.patient.create({ data: { code: `PT-B${uid()}`, fullName: `Bulk Patient ${i}`, phone: `+9196${Math.floor(10_000_000 + Math.random() * 89_999_999)}`, messagingConsent: "OPTED_IN" } });
      const l = await prisma.lead.create({ data: { code: `LD-B${uid()}`, patientId: p.id, channel: "WHATSAPP", hospitalId: h.id } });
      await prisma.patientArrival.create({ data: { leadId: l.id, patientId: p.id, hospitalId: h.id, status: "CONFIRMED", expectedArrivalDate: new Date(Date.now() + 9 * DAY) } });
    }
    const res = await request(app).post("/api/automations/broadcast").set(admin.auth).send({ text: "Visiting hours change to 10:00–18:00 from Monday.", dryRun: false, filters: { hospitalId: h.id } }).expect(200);
    expect(res.body.data.status).toBe("PENDING_APPROVAL");
    await request(app).post(`/api/automations/approvals/${res.body.data.approvalId}/approve`).set(admin.auth).send({}).expect(403);
    const ok = await request(app).post(`/api/automations/approvals/${res.body.data.approvalId}/approve`).set(admin2.auth).send({}).expect(200);
    expect(ok.body.data.result.queued).toBe(51);
  });
});

describe("accounts", () => {
  it("tracks dues, numbers receipts and generates the receipt PDF", async () => {
    const lead = await newLead();
    const due = await request(app).post(`/api/leads/${lead.id}/payment-dues`).set(admin.auth).send({ label: "Surgery package", amount: 1000, currency: "INR", dueDate: new Date(Date.now() + 10 * DAY).toISOString() }).expect(201);
    const p1 = await request(app).post(`/api/leads/${lead.id}/payments`).set(admin.auth).send({ dueId: due.body.data.id, amount: 400, currency: "INR", method: "UPI", reference: "UTR123" }).expect(201);
    expect(p1.body.data.receiptNo).toMatch(/^RC-\d{6}$/);
    expect(p1.body.data.receiptDocumentId).toBeTruthy();
    const list = await request(app).get(`/api/leads/${lead.id}/payment-dues`).set(admin.auth).expect(200);
    expect(list.body.data.dues[0]).toMatchObject({ status: "PARTIALLY_PAID", paid: 400, balance: 600 });
    const pdf = await request(app).get(`/api/payments/${p1.body.data.id}/receipt`).set(admin.auth).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on("data", (d: Buffer) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); }).expect(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe("%PDF");
    await settle();
    const receiptRun = await prisma.automationRun.findUnique({ where: { idempotencyKey: `auto:pay:receipt:${p1.body.data.id}` } });
    expect(receiptRun?.status).toBe("DRY_RUN");
    await request(app).post(`/api/leads/${lead.id}/payments`).set(admin.auth).send({ dueId: due.body.data.id, amount: 5, currency: "USD", method: "CARD" }).expect(400);
  });

  it("queues the invoice for approval once company dues are paid, then issues it with a number", async () => {
    const lead = await newLead();
    const due = await request(app).post(`/api/leads/${lead.id}/payment-dues`).set(admin.auth).send({ label: "Consultation", amount: 5000, dueDate: new Date().toISOString() }).expect(201);
    await request(app).post(`/api/leads/${lead.id}/payments`).set(admin.auth).send({ dueId: due.body.data.id, amount: 5000, method: "WIRE" }).expect(201);
    await settle();
    const inv = await prisma.invoice.findFirstOrThrow({ where: { leadId: lead.id } });
    expect(inv.status).toBe("PENDING_APPROVAL");
    expect(inv.invoiceNo.startsWith("DRAFT-")).toBe(true);
    const approval = await prisma.automationApproval.findFirstOrThrow({ where: { kind: "INVOICE_ISSUE", entityId: inv.id, status: "PENDING" } });
    await request(app).post(`/api/invoices/${inv.id}/issue`).set(admin.auth).expect(409);
    await request(app).post(`/api/automations/approvals/${approval.id}/approve`).set(admin.auth).send({}).expect(200);
    const issued = await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect(issued.status).toBe("ISSUED");
    expect(issued.invoiceNo).toMatch(/^INV-\d{6}$/);
    expect(issued.documentId).toBeTruthy();
    await request(app).get(`/api/invoices/${inv.id}/pdf`).set(admin.auth).expect(200);
    // Paying again does not invoice the same dues twice.
    await settle();
    expect(await prisma.invoice.count({ where: { leadId: lead.id } })).toBe(1);
  });

  it("notifies the patient when a refund is processed", async () => {
    const lead = await newLead();
    const r = await request(app).post(`/api/leads/${lead.id}/payments`).set(admin.auth).send({ direction: "REFUND", amount: 2000, method: "WIRE" }).expect(201);
    expect(r.body.data.status).toBe("PENDING");
    await settle();
    expect(await prisma.automationRun.findUnique({ where: { idempotencyKey: `auto:refund:${r.body.data.id}` } })).toBeNull();
    await request(app).patch(`/api/payments/${r.body.data.id}`).set(admin.auth).send({ status: "PROCESSED", reference: "SWIFT-9" }).expect(200);
    await settle();
    const run = await prisma.automationRun.findUnique({ where: { idempotencyKey: `auto:refund:${r.body.data.id}` } });
    expect(run?.status).toBe("DRY_RUN");
    expect(JSON.stringify(run?.details)).toContain("SWIFT-9");
  });

  it("reminds the patient before a due date and alerts accounts about partner entries", async () => {
    const lead = await newLead();
    const in3 = new Date(Date.now() + 3 * DAY);
    const due = await request(app).post(`/api/leads/${lead.id}/payment-dues`).set(admin.auth).send({ label: "Balance", amount: 9000, dueDate: in3.toISOString().slice(0, 10) }).expect(201);
    await scanPaymentReminders();
    await settle();
    const run = await prisma.automationRun.findFirst({ where: { entityId: due.body.data.id, idempotencyKey: { startsWith: "auto:pay:remind:" } } });
    expect(run?.status).toBe("DRY_RUN");
    expect(JSON.stringify(run?.details)).toContain("9,000");

    const entry = await request(app).post("/api/partner-ledger").set(admin.auth).send({ kind: "VENDOR_PAYABLE", vendorName: "City Cabs", description: "Airport transfers", amount: 3500, dueDate: new Date(Date.now() + DAY).toISOString().slice(0, 10) }).expect(201);
    await scanPartnerAlerts();
    await settle();
    expect(await prisma.notification.count({ where: { userId: admin.user.id, type: "accounts.partner", body: { contains: "City Cabs" } } })).toBe(1);
    await scanPartnerAlerts();
    await settle();
    expect(await prisma.notification.count({ where: { userId: admin.user.id, type: "accounts.partner", body: { contains: "City Cabs" } } })).toBe(1);
    await request(app).patch(`/api/partner-ledger/${entry.body.data.id}`).set(admin.auth).send({ status: "SETTLED" }).expect(200);
  });

  it("is limited to accounts permissions", async () => {
    const lead = await newLead({ owner: exec.user.id });
    await request(app).get(`/api/leads/${lead.id}/payment-dues`).set(exec.auth).expect(403);
    await request(app).get("/api/partner-ledger").set(exec.auth).expect(403);
  });
});
