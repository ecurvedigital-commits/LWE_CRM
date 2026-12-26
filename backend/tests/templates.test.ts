import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Templates per channel, translated into the patient's language, and managed through the CRM Assistant. */
const claude = vi.hoisted(() => ({ steps: [] as unknown[], translate: (s: string) => s, translations: 0 }));
vi.mock("../src/services/ai-client.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/services/ai-client.service.js")>();
  const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
  return {
    ...real,
    aiConfigured: async () => true,
    aiModels: async () => ({ reply: "claude-sonnet-5-5", classify: "claude-haiku-5-5" }),
    callClaude: async (call: { feature: string; messages: { content: string }[] }) => {
      if (call.feature === "template") {
        claude.translations++;
        const body = /<template>\n([\s\S]*)\n<\/template>/.exec(call.messages[0].content)![1];
        return { usage, response: { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ body: claude.translate(body) }) }] } };
      }
      const step = (claude.steps.shift() ?? { text: "ok" }) as { tool?: string; input?: unknown; text?: string };
      return { usage, response: { model: "x", stop_reason: step.tool ? "tool_use" : "end_turn", content: step.tool ? [{ type: "tool_use", id: `tu_${Math.random()}`, name: step.tool, input: step.input }] : [{ type: "text", text: step.text }] } };
    },
  };
});

const { prisma } = await import("../src/config/prisma.js");
const { app, userWithToken } = await import("./helpers.js");
const { ensureAutomationDefaults } = await import("../src/services/automation/rules.js");
const { TOUCHPOINTS, TOUCHPOINT_CHANNELS } = await import("../src/services/automation/touchpoints.js");
const { localised } = await import("../src/services/template-language.service.js");
const { pickAutomationTemplate, updateTemplate } = await import("../src/services/template.service.js");

const uid = () => Math.random().toString(36).slice(2, 10);
let admin: Awaited<ReturnType<typeof userWithToken>>;
let exec: Awaited<ReturnType<typeof userWithToken>>;
const clean = () => prisma.messageTemplate.deleteMany({ where: { translatedFromId: { not: null } } });
beforeAll(async () => {
  admin = await userWithToken("ADMIN");
  exec = await userWithToken("SALES_EXECUTIVE");
  await ensureAutomationDefaults();
  await clean();
});
beforeEach(() => { claude.steps = []; claude.translations = 0; claude.translate = (s) => s.replace("Hello", "নমস্কার"); });
afterAll(clean);

describe("templates", () => {
  it("has every message for every channel, each saying what it is for", async () => {
    const res = await request(app).get("/api/ai/templates").set(admin.auth).expect(200);
    for (const t of TOUCHPOINTS) for (const channel of TOUCHPOINT_CHANNELS) {
      const row = res.body.data.find((x: { automationKey: string; channel: string; language: string }) => x.automationKey === t.key && x.channel === channel && x.language === "en");
      expect(row, `${t.key} ${channel}`).toMatchObject({ usedWhen: t.when, languageLabel: "English" });
    }
    expect(res.body.data.some((x: { automationKey: string }) => ["off_hours_reply", "wish_birthday"].includes(x.automationKey))).toBe(false);
  });

  it("translates once, reuses it, and follows later edits", async () => {
    const source = (await pickAutomationTemplate("low_rating_apology", "INSTAGRAM", "bn", false))!;
    const first = await localised(source, "bn");
    expect(first.body).toMatch(/^নমস্কার \{firstName\}/);
    const again = await localised((await pickAutomationTemplate("low_rating_apology", "INSTAGRAM", "bn", false))!, "bn");
    expect(again.template.id).toBe(first.template.id);
    expect(claude.translations).toBe(1);

    const original = source.body;
    await updateTemplate(source.template.id, { body: "Hello {firstName}, sorry. We will call you." }, admin.user.id);
    const updated = await localised((await pickAutomationTemplate("low_rating_apology", "INSTAGRAM", "bn", false))!, "bn");
    expect(updated.template.id).toBe(first.template.id);
    expect(updated.body).toBe("নমস্কার {firstName}, sorry. We will call you.");
    await updateTemplate(source.template.id, { body: original }, admin.user.id);
  });

  it("keeps a translation that staff corrected", async () => {
    const made = await localised((await pickAutomationTemplate("low_rating_apology", "FACEBOOK", "mr", false))!, "mr");
    await updateTemplate(made.template.id, { body: "नमस्कार {firstName}, क्षमस्व." }, admin.user.id);
    await prisma.messageTemplate.update({ where: { id: made.template.id }, data: { translatedFromVersion: 0 } });
    const kept = await localised((await pickAutomationTemplate("low_rating_apology", "FACEBOOK", "mr", false))!, "mr");
    expect(kept.body).toBe("नमस्कार {firstName}, क्षमस्व.");
  });

  it("sends the English text when a translation loses a placeholder", async () => {
    claude.translate = () => "Broken";
    const source = (await pickAutomationTemplate("low_rating_apology", "GMAIL", "ta", false))!;
    expect((await localised(source, "ta")).template.id).toBe(source.template.id);
  });
});

describe("CRM Assistant", () => {
  const chat = (who: typeof admin, message: string) => request(app).post("/api/copilot/chat").set(who.auth).send({ message });
  const confirm = (id: string) => request(app).post(`/api/copilot/chats/${id}/confirm`).set(admin.auth).send({ approve: true });

  it("creates a template for several channels and edits it after confirmation", async () => {
    const name = `Visa letter ${uid()}`;
    claude.steps = [{ tool: "create_template", input: { name, purpose: "TRAVEL", channels: ["WHATSAPP", "GMAIL"], language: "Bengali", body: "Hello {firstName}, your visa letter is ready." } }];
    const p = await chat(admin, "make a visa letter template");
    expect(p.body.data.pending.summary).toContain("WhatsApp, Email");
    expect(await prisma.messageTemplate.count({ where: { name: { startsWith: name } } })).toBe(0);
    await confirm(p.body.data.id);
    const rows = await prisma.messageTemplate.findMany({ where: { name: { startsWith: name } } });
    expect(rows.map((r) => [r.channel, r.language]).sort()).toEqual([["GMAIL", "bn"], ["WHATSAPP", "bn"]]);

    claude.steps = [{ tool: "update_template", input: { template: rows[0].id, body: "Dear {firstName}, your letter is ready." } }];
    const e = await chat(admin, "make it shorter");
    expect(e.body.data.pending.summary).toContain("Old text:");
    await confirm(e.body.data.id);
    expect((await prisma.messageTemplate.findUniqueOrThrow({ where: { id: rows[0].id } })).currentVersion).toBe(2);
    await prisma.messageTemplate.deleteMany({ where: { name: { startsWith: name } } });
  });

  it("lets every staff role manage templates, but not the other AI settings", async () => {
    const name = `Exec ${uid()}`;
    claude.steps = [{ tool: "create_template", input: { name, purpose: "TRAVEL", channels: ["GMAIL"], language: "en", body: "Hello" } }];
    expect((await chat(exec, "make a template")).body.data.pending.summary).toContain(name);
    for (const role of ["SALES_DIRECTOR", "SALES_MANAGER", "SALES_EXECUTIVE", "PATIENT_COORDINATOR"]) {
      const who = await userWithToken(role as "ADMIN");
      await request(app).post("/api/ai/templates").set(who.auth).send({ name: `${role} ${uid()}`, purpose: "TRAVEL", channel: "GMAIL", language: "en", body: "Hello" }).expect(201);
      await request(app).patch("/api/ai/settings").set(who.auth).send({ globalPause: true }).expect(403);
    }
  });

  it("refuses when an admin took the permission away", async () => {
    const link = await prisma.rolePermission.findFirstOrThrow({ where: { role: { key: "SALES_EXECUTIVE" }, permission: { key: "templates.manage" } } });
    await prisma.rolePermission.deleteMany({ where: { roleId: link.roleId, permissionId: link.permissionId } });
    try {
      await request(app).post("/api/ai/templates").set(exec.auth).send({ name: `No ${uid()}`, purpose: "TRAVEL", channel: "GMAIL", language: "en", body: "Hello" }).expect(403);
      claude.steps = [{ tool: "create_template", input: { name: `No ${uid()}`, purpose: "TRAVEL", channels: ["GMAIL"], language: "en", body: "Hello" } }];
      expect((await chat(exec, "make a template")).body.data?.pending ?? null).toBeNull();
    } finally {
      await prisma.rolePermission.create({ data: { roleId: link.roleId, permissionId: link.permissionId } });
    }
  });
});
