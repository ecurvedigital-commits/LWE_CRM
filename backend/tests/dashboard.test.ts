import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/config/prisma.js";
import { app, userWithToken } from "./helpers.js";

/** Inserts leads at fixed future dates so the dashboard maths can be checked exactly. */
let admin: Awaited<ReturnType<typeof userWithToken>>;
beforeAll(async () => {
  admin = await userWithToken("SUPER_ADMIN");
  const p = await prisma.patient.create({ data: { code: "PT-T-DASH", fullName: "Dash Patient", country: "Kenya" } });
  const rows = [
    ["WHATSAPP", "2030-02-10", "NEW_LEAD", 100000], ["WHATSAPP", "2030-02-11", "TREATMENT_DONE", 200000], ["INSTAGRAM", "2030-02-12", "DROPPED", 300000],
    ["FACEBOOK", "2030-02-13", "CONTACTED", 400000], ["GMAIL", "2030-01-05", "CONTACTED", 50000], ["PHONE", "2030-01-06", "NEW_LEAD", 50000],
  ] as const;
  let i = 0;
  for (const [channel, date, status, value] of rows) {
    const createdAt = new Date(`${date}T10:00:00Z`);
    await prisma.lead.create({ data: { code: `LD-T-D${i++}`, patientId: p.id, channel, status, estimatedValueInr: value, createdAt, firstResponseAt: new Date(createdAt.getTime() + 60_000) } });
  }
});

describe("dashboard calculations", () => {
  it("computes month KPIs from records", async () => {
    const res = await request(app).get("/api/dashboard/overview?month=2030-02").set(admin.auth);
    const d = res.body.data;
    expect(d.totalLeads.value).toBe(4);
    expect(d.totalLeads.previous).toBe(2);
    expect(d.totalLeads.growthPct).toBe(100);
    expect(d.metaInstagram).toMatchObject({ value: 2, meta: 1, instagram: 1 });
    expect(d.whatsappGmailPhone).toMatchObject({ value: 2, whatsapp: 2, gmail: 0, phone: 0 });
    expect(d.pipelineRevenue.valueInr).toBe(700000); // the dropped lead is excluded
    expect(d.pipelineRevenue.conversionPct).toBe(25);
    expect(d.pipelineRevenue.avgResponseSeconds).toBe(60);
  });

  it("returns the stacked monthly series and channel attribution", async () => {
    const m = await request(app).get("/api/dashboard/monthly-leads?month=2030-02&months=2").set(admin.auth);
    expect(m.body.data.map((x: { key: string; total: number }) => [x.key, x.total])).toEqual([["2030-01", 2], ["2030-02", 4]]);
    expect(m.body.data[1].channels.WHATSAPP).toBe(2);
    const a = await request(app).get("/api/dashboard/channel-attribution?month=2030-02").set(admin.auth);
    expect(a.body.data.total).toBe(4);
    expect(a.body.data.topChannel.channel).toBe("WHATSAPP");
    expect(a.body.data.channels.find((c: { channel: string }) => c.channel === "WHATSAPP").sharePct).toBe(50);
  });

  it("serves every report and exports Excel", async () => {
    for (const r of ["overview", "channels", "countries", "treatments", "employees", "campaigns", "monthly"]) {
      const res = await request(app).get(`/api/reports/${r}?from=2030-01-01&to=2030-02-28&year=2030`).set(admin.auth);
      expect(res.status, r).toBe(200);
    }
    const o = await request(app).get("/api/reports/overview?from=2030-01-01&to=2030-02-28").set(admin.auth);
    expect(o.body.data.totalLeads).toBe(6);
    expect(o.body.data.treatmentDone).toBe(1);
    const x = await request(app).get("/api/reports/channels?from=2030-01-01&to=2030-02-28&format=xlsx").set(admin.auth);
    expect(x.headers["content-type"]).toMatch(/spreadsheetml/);
  });
});
