import request from "supertest";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Claude is replaced by a script: each call to callClaude takes the next step, which returns either tool calls or
 * text. No real API call is made. `script.seen` keeps every request so tests can check what Claude was sent.
 */
type Step = { tools?: { name: string; input: Record<string, unknown> }[]; text?: string } | "throw-not-configured";
const script = vi.hoisted(() => ({ steps: [] as unknown[], seen: [] as { messages: { role: string; content: unknown }[] }[] }));
vi.mock("../src/services/ai-client.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/services/ai-client.service.js")>();
  const { ApiError } = await import("../src/utils/errors.js");
  return {
    ...real,
    aiModels: async () => ({ reply: "claude-sonnet-5-5", classify: "claude-haiku-5-5" }),
    callClaude: async (call: { messages: { role: string; content: unknown }[] }) => {
      script.seen.push(JSON.parse(JSON.stringify(call)));
      const step = (script.steps.shift() ?? { text: "ok" }) as Step;
      if (step === "throw-not-configured") throw new ApiError(503, "The AI assistant is not connected", "AI_NOT_CONFIGURED");
      const usage = { inputTokens: 50, outputTokens: 10, costUsd: 0.0002 };
      if (step.tools) {
        const content = step.tools.map((t, i) => ({ type: "tool_use", id: `tu_${script.seen.length}_${i}`, name: t.name, input: t.input }));
        return { response: { model: "claude-sonnet-5-5", stop_reason: "tool_use", content }, usage };
      }
      return { response: { model: "claude-sonnet-5-5", stop_reason: "end_turn", content: [{ type: "text", text: step.text ?? "" }] }, usage };
    },
  };
});

const { prisma } = await import("../src/config/prisma.js");
const { app, userWithToken, sourceId } = await import("./helpers.js");

let admin: Awaited<ReturnType<typeof userWithToken>>;
let exec: Awaited<ReturnType<typeof userWithToken>>;
let other: Awaited<ReturnType<typeof userWithToken>>;

beforeAll(async () => {
  admin = await userWithToken("ADMIN");
  exec = await userWithToken("SALES_EXECUTIVE");
  other = await userWithToken("SALES_EXECUTIVE");
});
beforeEach(() => { script.steps = []; script.seen = []; });

const uid = () => Math.random().toString(36).slice(2, 8);
async function makeLead(ownerId: string | null, name = `Copilot Patient ${uid()}`) {
  const patient = await prisma.patient.create({ data: { code: `PT-CP-${uid()}`, fullName: name, phone: `+9715${Math.floor(1e7 + Math.random() * 8e7)}`, country: "UAE" } });
  return prisma.lead.create({ data: { code: `LD-CP-${uid()}`, patientId: patient.id, channel: "WHATSAPP", sourceId: await sourceId(), ownerId, status: "CONTACTED" }, include: { patient: true } });
}
const chat = (who: { auth: Record<string, string> }, message: string, chatId?: string) =>
  request(app).post("/api/copilot/chat").set(who.auth).send({ message, ...(chatId ? { chatId } : {}) });
const confirm = (who: { auth: Record<string, string> }, chatId: string, approve: boolean) =>
  request(app).post(`/api/copilot/chats/${chatId}/confirm`).set(who.auth).send({ approve });
/** The tool_result blocks in the last request Claude was sent. */
const lastResults = () => {
  const msgs = script.seen[script.seen.length - 1].messages;
  const last = msgs[msgs.length - 1].content as { type: string; content?: string; is_error?: boolean }[];
  return last.filter((b) => b.type === "tool_result").map((b) => ({ ...b, data: JSON.parse(b.content ?? "{}") }));
};

describe("CRM Assistant chat", () => {
  it("answers questions from CRM data through read tools, without asking for confirmation", async () => {
    const lead = await makeLead(exec.user.id);
    script.steps = [{ tools: [{ name: "search_leads", input: { query: lead.patient.fullName } }] }, { text: `Found [${lead.code}](/leads/${lead.id})` }];
    const res = await chat(exec, "find my patient");
    expect(res.status).toBe(200);
    expect(res.body.data.pending).toBeNull();
    expect(res.body.data.items.at(-1)).toMatchObject({ role: "assistant", text: expect.stringContaining(lead.code) });
    const [result] = lastResults();
    expect(result.data.data.total).toBe(1);
    expect(result.data.data.leads[0]).toMatchObject({ code: lead.code, name: lead.patient.fullName });
    // The context block (time, user) is sent to Claude but not shown in the chat.
    expect(res.body.data.items.some((i: { text?: string }) => i.text?.includes("crm-context"))).toBe(false);
  });

  it("only shows a user the leads they may see", async () => {
    const hidden = await makeLead(other.user.id);
    script.steps = [{ tools: [{ name: "get_lead", input: { lead: hidden.code } }] }, { text: "not found" }];
    await chat(exec, `show ${hidden.code}`);
    const [result] = lastResults();
    expect(result.is_error).toBe(true);
    expect(result.data.error).toMatch(/No lead/);
  });

  it("proposes a change, makes it only after Confirm, and logs it", async () => {
    const lead = await makeLead(exec.user.id);
    script.steps = [{ tools: [{ name: "change_lead_status", input: { lead: lead.code, status: "REPORTS_RECEIVED", note: "Reports came by email" } }] }, { text: "Status updated." }];
    const res = await chat(exec, `${lead.code} ke reports aa gaye`);
    expect(res.status).toBe(200);
    expect(res.body.data.pending.summary).toContain("Contacted → Reports Received");
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("CONTACTED");

    const done = await confirm(exec, res.body.data.id, true);
    expect(done.status).toBe(200);
    expect(done.body.data.pending).toBeNull();
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("REPORTS_RECEIVED");
    expect(done.body.data.items).toEqual(expect.arrayContaining([expect.objectContaining({ role: "action", status: "done" })]));
    expect(await prisma.auditLog.count({ where: { userId: exec.user.id, action: "copilot.change_lead_status" } })).toBe(1);

    // Pressing Confirm again does nothing.
    expect((await confirm(exec, res.body.data.id, true)).status).toBe(400);
  });

  it("does not make a change the user cancels, or one left unanswered", async () => {
    const lead = await makeLead(exec.user.id);
    script.steps = [{ tools: [{ name: "add_note", input: { lead: lead.code, note: "Called, no answer" } }] }, { text: "Okay, cancelled." }];
    const first = await chat(exec, "note add karo");
    expect(first.body.data.pending).not.toBeNull();
    const cancelled = await confirm(exec, first.body.data.id, false);
    expect(cancelled.body.data.items).toEqual(expect.arrayContaining([expect.objectContaining({ role: "action", status: "cancelled" })]));

    script.steps = [{ tools: [{ name: "add_note", input: { lead: lead.code, note: "Second note" } }] }, { text: "Here are your follow-ups." }];
    const proposed = await chat(exec, "note add karo", first.body.data.id);
    expect(proposed.body.data.pending).not.toBeNull();
    await chat(exec, "chhodo, follow-ups dikhao", first.body.data.id);
    expect(await prisma.leadActivity.count({ where: { leadId: lead.id, type: "NOTE" } })).toBe(0);
  });

  it("schedules a follow-up task for staff when confirmed", async () => {
    const lead = await makeLead(exec.user.id);
    const due = new Date(Date.now() + 2 * 86_400_000).toISOString();
    script.steps = [{ tools: [{ name: "schedule_followup", input: { lead: lead.code, dueAt: due, type: "CALL", title: "Send quote", priority: "HIGH" } }] }, { text: "Scheduled." }];
    const res = await chat(exec, "parso quote bhejne ka task banao");
    await confirm(exec, res.body.data.id, true);
    const fu = await prisma.followUp.findFirstOrThrow({ where: { leadId: lead.id } });
    expect(fu).toMatchObject({ title: "Send quote", priority: "HIGH", source: "COPILOT", status: "PENDING", autoSend: false, assignedToId: exec.user.id });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).nextFollowUpAt?.toISOString()).toBe(fu.dueAt.toISOString());
  });

  it("rejects bad or unpermitted proposals before showing them", async () => {
    const lead = await makeLead(exec.user.id);
    script.steps = [
      { tools: [{ name: "schedule_followup", input: { lead: lead.code, dueAt: "2020-01-01T10:00:00+05:30", type: "CALL" } }] },
      { tools: [{ name: "assign_lead", input: { lead: lead.code, owner: admin.user.name } }] },
      { text: "I can't do that." },
    ];
    const res = await chat(exec, "task banao aur admin ko assign karo");
    expect(res.body.data.pending).toBeNull();
    const errors = script.seen.slice(1).map((s) => {
      const last = s.messages[s.messages.length - 1].content as { type: string; content: string }[];
      return JSON.parse(last.find((b) => b.type === "tool_result")!.content).error as string;
    });
    expect(errors[0]).toMatch(/past/);
    expect(errors[1]).toMatch(/permission/);
  });

  it("creates a lead after confirmation, with the user's permissions", async () => {
    const name = `Chat Lead ${uid()}`;
    script.steps = [{ tools: [{ name: "create_lead", input: { fullName: name, phone: `+9665${Math.floor(1e7 + Math.random() * 8e7)}`, country: "Saudi Arabia", channel: "WHATSAPP", enquiry: "Knee replacement" } }] }, { text: "Lead created." }];
    const res = await chat(exec, "naya lead banao");
    expect(res.body.data.pending.summary).toContain(name);
    const done = await confirm(exec, res.body.data.id, true);
    const lead = await prisma.lead.findFirstOrThrow({ where: { patient: { fullName: name } } });
    // An executive's new lead is owned by them.
    expect(lead.ownerId).toBe(exec.user.id);
    expect(done.body.data.items.find((i: { role: string }) => i.role === "action").link).toBe(`/leads/${lead.id}`);
  });

  it("keeps chats private to their owner", async () => {
    script.steps = [{ text: "hello" }];
    const res = await chat(exec, "hi");
    expect((await request(app).get(`/api/copilot/chats/${res.body.data.id}`).set(other.auth)).status).toBe(404);
    expect((await chat(other, "hi", res.body.data.id)).status).toBe(404);
    expect((await request(app).get(`/api/copilot/chats/${res.body.data.id}`).set(exec.auth)).status).toBe(200);
  });

  it("says clearly when the Claude API key is missing", async () => {
    script.steps = ["throw-not-configured"];
    const res = await chat(admin, "hello");
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("AI_NOT_CONFIGURED");
  });

  it("requires a login", async () => {
    expect((await request(app).post("/api/copilot/chat").send({ message: "hi" })).status).toBe(401);
  });
});
