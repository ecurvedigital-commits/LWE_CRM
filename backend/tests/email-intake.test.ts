import { readFileSync } from "node:fs";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A fake mailbox: `mails` maps uid → raw message, `promo` lists the uids Gmail files under Promotions / Social.
const box = vi.hoisted(() => ({ mails: new Map<number, string>(), promo: [] as number[] }));
vi.mock("imapflow", () => ({
  ImapFlow: class {
    async connect() {}
    async logout() {}
    close() {}
    async list() { return []; }
    async mailboxOpen() { return { uidValidity: 1n, uidNext: Math.max(1, ...box.mails.keys()) + 1 }; }
    async search(q: { gmailraw?: string }) { return q.gmailraw?.includes("category:promotions") ? box.promo : [...box.mails.keys()]; }
    async *fetch(range: string) { for (const uid of range.split(",").map(Number)) yield { uid, source: Buffer.from(box.mails.get(uid)!) }; }
  },
}));

const { pollImapInbox } = await import("../src/integrations/email-imap.js");
const { prisma } = await import("../src/config/prisma.js");
const { importFormLeadEmail, storeHistoricalMessage } = await import("../src/services/integration.service.js");
const { app, userWithToken } = await import("./helpers.js");

const OWN = "lwe.inbox@gmail.com";
let uid = 1;
const mail = (h: Record<string, string>, body: string) => {
  uid++;
  const head = { To: OWN, "Message-ID": `<intake-${uid}-${Math.random().toString(36).slice(2)}@x>`, Date: "Fri, 25 Dec 2026 10:00:00 +0000", "Content-Type": "text/plain; charset=utf-8", ...h };
  box.mails.set(uid, `${Object.entries(head).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n${body}`);
  return uid;
};
const poll = () => pollImapInbox({ address: OWN, appPassword: "x" }, { uidValidity: "1", lastUid: 1 });
const phone = () => `+97150${Math.floor(1e6 + Math.random() * 8e6)}`;

describe("reading the mailbox", () => {
  beforeEach(() => { box.mails.clear(); box.promo = []; uid = 1; });

  it("takes genuine mail from every Gmail tab and leaves advertising out", async () => {
    box.promo.push(mail({ From: "Amina <amina@gmail.com>", Subject: "Monthly dialysis cost" }, "Please share the cost."));
    mail({ From: "Support Team <hello@clinic-ng.com>", Subject: "Patient referral" }, "Sending a patient.");
    box.promo.push(mail({ From: "Shop <sales@shop.com>", Subject: "Big discounts" }, "Buy now"));
    mail({ From: "Tool <sam@tool.com>", Subject: "Product tips", "List-Unsubscribe": "<https://tool.com/u>" }, "Tips");
    mail({ From: "Google <no-reply@accounts.google.com>", Subject: "Security alert" }, "New sign-in");
    const r = await poll();
    expect(r.messages.map((m) => m.email)).toEqual(["amina@gmail.com", "hello@clinic-ng.com"]);
    expect(r.formLeads).toHaveLength(0);
  });

  it("reads website and Google Ads form mails without the [New Lead] subject", async () => {
    mail({ From: `WordPress <wordpress@lwe.example>`, Subject: "Contact form submission" }, "Name: Omar Ali\nEmail: omar@example.org\nPhone: +971 50 111 2222\nMessage: Heart surgery cost?");
    mail({ From: OWN, Subject: "Landing page enquiry" }, "Full Name: Sara Noor\nMobile: +880 1711 223344\nPage: https://lwe.example/?gclid=abc123");
    const r = await poll();
    expect(r.messages).toHaveLength(0);
    expect(r.formLeads).toMatchObject([
      { fullName: "Omar Ali", email: "omar@example.org", phone: "+971501112222" },
      { fullName: "Sara Noor", phone: "+8801711223344", sourceName: "Google Ads" },
    ]);
  });

  it("shows a form mail it cannot read as a message from the visitor in Reply-To", async () => {
    mail({ From: "Website <noreply@lwe.example>", "Reply-To": "Bilal <bilal@yahoo.com>", Subject: "Hello" }, "I need a hip replacement");
    expect((await poll()).messages).toMatchObject([{ email: "bilal@yahoo.com", contactName: "Bilal", direction: "INBOUND" }]);
  });

  it("never turns the CRM's own alerts, receipts or a partner's referral into a form lead", async () => {
    mail({ From: OWN, Subject: "LWE CRM alert – Omar (Website) LD-1" }, "*Name:* Omar\n*Phone:* +971501112222\n*Lead no.:* LD-1\n\n*Message:*\nHeart surgery");
    mail({ From: OWN, To: "admin@lwecrm.com", Subject: "Good morning – today at LWE" }, "Good morning – today at LWE");
    mail({ From: "Host <billing@host.com>", Subject: "Your receipt" }, "Name: Owner\nPhone: +919812345678\nTotal: 500");
    mail({ From: "Partner <partner@gmail.com>", Subject: "Patient details" }, "Patient Name: Zed\nPhone: +971501112223\nTreatment: Cardiology");
    const r = await poll();
    expect(r.formLeads).toHaveLength(0);
    expect(r.messages.map((m) => m.email)).toEqual(["partner@gmail.com"]);
  });
});

describe("enquiries in the inbox", () => {
  const google = (body: object) => request(app).post("/api/webhooks/google-ads").send({ google_key: "test-google-key", ...body });

  it("stores a Google Ads lead once, under WhatsApp when only a phone was given", async () => {
    const p = phone();
    const lead = { lead_id: `g-${p}`, campaign_id: 42, user_column_data: [{ column_id: "FULL_NAME", string_value: "Google Patient" }, { column_id: "PHONE_NUMBER", string_value: p }, { column_id: "which_treatment", column_name: "Which treatment?", string_value: "Knee" }] };
    expect((await google({ ...lead, google_key: "wrong" })).status).toBe(401);
    expect((await google({ ...lead, lead_id: "t", is_test: true })).body.data).toMatchObject({ test: true });
    expect((await google(lead)).status).toBe(200);
    expect((await google(lead)).body.data).toMatchObject({ duplicate: true });
    const rows = await prisma.lead.findMany({ where: { patient: { phone: p } }, include: { source: true, conversations: { include: { messages: true } } } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: "WEBSITE", enquiry: "Which treatment?: Knee", source: { name: "Google Ads" } });
    expect(rows[0].conversations).toMatchObject([{ channel: "WHATSAPP", externalThreadId: p.slice(1), lastInboundAt: null, unreadCount: 1 }]);
    expect(rows[0].conversations[0].messages[0].body).toContain("Google Ads enquiry form");
  });

  it("takes website and Google Ads leads with keys created in Settings", async () => {
    const { auth } = await userWithToken("SUPER_ADMIN");
    const site = (secret: string, body: object) => request(app).post(`/api/webhooks/website?secret=${secret}`).send(body);
    const p = phone();
    const form = { "your-name": "Form Plugin", "your-phone": p, "Your Message": "Cost of IVF?" };
    try {
      expect((await site("k".repeat(32), form)).status).toBe(503);
      const saved = await request(app).put("/api/channels/WEBSITE").set(auth).send({ credentials: { webhookSecret: "k".repeat(32), googleAdsKey: "settings-google-key" } });
      expect(saved.body.data.result).toMatchObject({ ok: true });
      expect(JSON.stringify(saved.body)).not.toContain("settings-google-key");
      expect((await site("wrong", form)).status).toBe(401);
      expect((await site("k".repeat(32), form)).status).toBe(200);
      expect(await prisma.lead.findFirst({ where: { patient: { phone: p } }, include: { patient: true } })).toMatchObject({ channel: "WEBSITE", enquiry: "Cost of IVF?", patient: { fullName: "Form Plugin" } });
      expect((await google({ lead_id: "t2", is_test: true })).status).toBe(401); // the key saved in Settings replaces the one in .env
      expect((await google({ lead_id: "t2", is_test: true, google_key: "settings-google-key" })).status).toBe(200);
      const conn = (await request(app).get("/api/channels").set(auth)).body.data.find((c: { channel: string }) => c.channel === "WEBSITE");
      expect(conn).toMatchObject({ status: "CONNECTED", intake: { website: { last30Days: expect.any(Number) } } });
      expect(conn.intake.website.lastAt).toBeTruthy();
    } finally {
      await prisma.channelConnection.updateMany({ where: { channel: "WEBSITE" }, data: { credentialsEncrypted: null } });
    }
  });

  it("removes only the CRM's own old reports from the inbox", async () => {
    const id = Math.random().toString(36).slice(2);
    const conv = (n: string, contactHandle: string, messages: [("INBOUND" | "OUTBOUND"), string][]) => prisma.conversation.create({
      data: { channel: "GMAIL", externalThreadId: `${id}-${n}`, contactName: n, contactHandle, messages: { create: messages.map(([direction, body]) => ({ direction, body, kind: "EMAIL" as const })) } },
    });
    const report = "End of day – LWE summary\n\n• New leads today: 1";
    await conv("admin", "admin@lwecrm.com", [["OUTBOUND", report], ["INBOUND", "Address not found"]]);
    await conv("owner", "owner@example.org", [["OUTBOUND", report]]);
    await conv("answered", "owner2@example.org", [["OUTBOUND", report], ["INBOUND", "Thanks, call them"]]);
    await conv("patient", "patient@example.org", [["OUTBOUND", "Good morning, your visa letter is ready"]]);
    await prisma.$executeRawUnsafe(readFileSync(new URL("../prisma/migrations/20261226090000_remove_crm_report_threads/migration.sql", import.meta.url), "utf8"));
    const left = await prisma.conversation.findMany({ where: { externalThreadId: { startsWith: id } }, select: { contactName: true }, orderBy: { contactName: "asc" } });
    expect(left.map((c) => c.contactName)).toEqual(["answered", "patient"]);
  });

  it("joins the second copy of the same form to the first lead", async () => {
    const p = phone();
    const email = `form${p.slice(4)}@example.org`;
    const l = (n: number) => ({ fullName: "Twice Sent", phone: p, email, enquiry: "Cost?", notes: "", externalRef: `email:<${n}${p}@x>`, source: { subject: "Enquiry", body: "Name: Twice Sent", timestamp: new Date() } });
    expect(await importFormLeadEmail(l(1))).toBe(true);
    expect(await importFormLeadEmail(l(2))).toBe(false);
    expect(await prisma.lead.count({ where: { patient: { phone: p } } })).toBe(1);
  });

  it("lists imported genuine mail that has no lead", async () => {
    const { auth } = await userWithToken("SUPER_ADMIN");
    const email = `old${Math.random().toString(36).slice(2)}@gmail.com`;
    const base = { channel: "GMAIL" as const, direction: "INBOUND" as const, threadId: `t-${email}`, contactName: "Old Mail", contactHandle: email, email, body: "Hi", historical: true };
    await storeHistoricalMessage({ ...base, externalEventId: `m-${email}`, timestamp: new Date("2026-12-01") });
    const listed = async () => (await request(app).get(`/api/conversations?channel=GMAIL&search=${email}`).set(auth)).body.data.length;
    expect(await listed()).toBe(1);
    await prisma.conversation.updateMany({ where: { contactHandle: email }, data: { lastInboundAt: null } });
    expect(await listed()).toBe(0);
    await storeHistoricalMessage({ ...base, externalEventId: `m-${email}`, timestamp: new Date("2026-12-01") }); // importing again
    expect(await listed()).toBe(1);
  });
});
