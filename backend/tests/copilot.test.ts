import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
const { adapters } = await import("../src/integrations/registry.js");
const { app, userWithToken, sourceId } = await import("./helpers.js");

let admin: Awaited<ReturnType<typeof userWithToken>>;
let exec: Awaited<ReturnType<typeof userWithToken>>;
let other: Awaited<ReturnType<typeof userWithToken>>;

/** WhatsApp and Gmail are marked connected and their adapters' send is replaced: nothing leaves the test. */
const outbox = { sent: [] as { to: string | null | undefined; body: string; html?: string; images?: { cid: string }[] }[] };
const SENDING = ["WHATSAPP", "GMAIL"] as const;
let savedConnections: { channel: string; status: string }[] = [];

beforeAll(async () => {
  admin = await userWithToken("ADMIN");
  exec = await userWithToken("SALES_EXECUTIVE");
  other = await userWithToken("SALES_EXECUTIVE");
  savedConnections = await prisma.channelConnection.findMany({ where: { channel: { in: [...SENDING] } }, select: { channel: true, status: true } });
  for (const channel of SENDING) {
    await prisma.channelConnection.upsert({ where: { channel }, update: { status: "CONNECTED" }, create: { channel, status: "CONNECTED" } });
    vi.spyOn(adapters[channel]! as { send: (...a: any[]) => Promise<unknown> }, "send").mockImplementation(async (_creds: unknown, target: { contactHandle: string; html?: string; inlineImages?: { cid: string }[] }, body: string) => {
      outbox.sent.push({ to: target.contactHandle, body, html: target.html, images: target.inlineImages });
      return { externalId: `test-${Math.random().toString(36).slice(2)}` };
    });
  }
});
afterAll(async () => {
  vi.restoreAllMocks();
  for (const channel of SENDING) {
    const before = savedConnections.find((c) => c.channel === channel);
    if (before) await prisma.channelConnection.update({ where: { channel }, data: { status: before.status as "CONNECTED" } });
    else await prisma.channelConnection.delete({ where: { channel } }).catch(() => undefined);
  }
});
beforeEach(() => { script.steps = []; script.seen = []; outbox.sent = []; });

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

  it("emails a patient now and schedules a second automatic email, only after Confirm", async () => {
    const lead = await makeLead(exec.user.id, "Shiva Kumar");
    await prisma.patient.update({ where: { id: lead.patientId }, data: { email: `shiva.${uid()}@example.com` } });
    const later = new Date(Date.now() + 30 * 60_000).toISOString();
    script.steps = [
      { tools: [{ name: "send_message", input: { leads: [lead.code], channel: "GMAIL", message: "Dear {firstName}, thank you for your enquiry. Team LWE", sendAt: ["now", later] } }] },
      { text: "Mail bhej diya, aur 30 min baad dobara jayega." },
    ];
    const res = await chat(exec, "shiva ko mail bhejo abhi aur 0.5 hr baad bhi");
    expect(res.body.data.pending.summary).toContain("Dear Shiva, thank you");
    expect(res.body.data.pending.summary).toContain("2 messages");
    expect(outbox.sent).toHaveLength(0);

    const done = await confirm(exec, res.body.data.id, true);
    expect(done.status).toBe(200);
    expect(outbox.sent).toHaveLength(1);
    expect(outbox.sent[0].body).toBe("Dear Shiva, thank you for your enquiry. Team LWE");
    const fus = await prisma.followUp.findMany({ where: { leadId: lead.id }, orderBy: { dueAt: "asc" } });
    expect(fus).toHaveLength(2);
    expect(fus[0]).toMatchObject({ status: "COMPLETED", sendChannel: "GMAIL", source: "COPILOT" });
    expect(fus[1]).toMatchObject({ status: "PENDING", autoSend: true, sendChannel: "GMAIL", dueAt: new Date(later) });
    const [result] = lastResults();
    expect(result.data.result).toMatchObject({ sentNow: [lead.code], scheduledMessages: 1 });
  });

  it("messages several leads in one confirmation and skips those it cannot reach", async () => {
    const a = await makeLead(exec.user.id);
    const b = await makeLead(exec.user.id);
    const optedOut = await makeLead(exec.user.id);
    await prisma.patient.update({ where: { id: optedOut.patientId }, data: { messagingConsent: "OPTED_OUT" } });
    script.steps = [{ tools: [{ name: "send_message", input: { leads: [a.code, b.code, optedOut.code], channel: "WHATSAPP", message: "Hi {firstName}", sendAt: ["now"] } }] }, { text: "Sent." }];
    const res = await chat(exec, "sabko whatsapp bhejo");
    expect(res.body.data.pending.summary).toContain("2 leads");
    expect(res.body.data.pending.summary).toMatch(/Skipped: .*opted out/);
    await confirm(exec, res.body.data.id, true);
    expect(outbox.sent).toHaveLength(2);
    expect(await prisma.followUp.count({ where: { leadId: optedOut.id } })).toBe(0);
  });

  it("does not offer a channel that is not connected", async () => {
    const lead = await makeLead(exec.user.id);
    script.steps = [{ tools: [{ name: "send_message", input: { leads: [lead.code], channel: "INSTAGRAM", message: "Hi", sendAt: ["now"] } }] }, { text: "Instagram is not connected." }];
    const res = await chat(exec, "insta pe bhejo");
    expect(res.body.data.pending).toBeNull();
    expect(lastResults()[0].data.error).toMatch(/not connected/);
  });

  it("schedules one reminder for many leads, and completes or reschedules follow-ups", async () => {
    const a = await makeLead(exec.user.id);
    const b = await makeLead(exec.user.id);
    const due = new Date(Date.now() + 86_400_000).toISOString();
    script.steps = [{ tools: [{ name: "schedule_followup", input: { leads: [a.code, b.code], dueAt: due, type: "CALL", title: "Call back" } }] }, { text: "Done." }];
    const res = await chat(exec, "dono ko kal call reminder");
    expect(res.body.data.pending.summary).toContain("2 leads");
    await confirm(exec, res.body.data.id, true);
    const fa = await prisma.followUp.findFirstOrThrow({ where: { leadId: a.id } });
    expect(await prisma.followUp.count({ where: { leadId: b.id } })).toBe(1);

    const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
    script.steps = [{ tools: [{ name: "update_followup", input: { followUp: fa.id, action: "reschedule", dueAt: later } }] }, { text: "Moved." }];
    const moved = await chat(exec, "isko parso karo", res.body.data.id);
    await confirm(exec, moved.body.data.id, true);
    expect((await prisma.followUp.findUniqueOrThrow({ where: { id: fa.id } })).dueAt.toISOString()).toBe(later);

    script.steps = [{ tools: [{ name: "update_followup", input: { followUp: fa.id, action: "complete", outcome: "Spoke to patient" } }] }, { text: "Done." }];
    const doneChat = await chat(exec, "ho gaya", res.body.data.id);
    await confirm(exec, doneChat.body.data.id, true);
    expect(await prisma.followUp.findUniqueOrThrow({ where: { id: fa.id } })).toMatchObject({ status: "COMPLETED", outcome: "Spoke to patient" });
  });

  it("updates lead details after confirmation", async () => {
    const lead = await makeLead(exec.user.id);
    script.steps = [{ tools: [{ name: "update_lead", input: { lead: lead.code, priority: "HIGH" } }] }, { text: "Updated." }];
    const res = await chat(exec, "priority high karo");
    expect(res.body.data.pending.summary).toContain("Priority: MEDIUM → HIGH");
    await confirm(exec, res.body.data.id, true);
    const l = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id }, include: { patient: true } });
    expect(l.priority).toBe("HIGH");
  });

  describe("patients: updates, shared names and emails", () => {
    // Own users: the assistant allows each user a limited number of messages.
    let exec: Awaited<ReturnType<typeof userWithToken>>;
    beforeAll(async () => { exec = await userWithToken("SALES_EXECUTIVE"); });
    const propose = async (who: typeof exec, input: Record<string, unknown>) => {
      script.steps = [{ tools: [{ name: "update_patient", input }] }, { text: "ok" }];
      return (await chat(who, "patient ka record badlo")).body.data as { id: string; pending: { summary: string } | null };
    };
    /** What Claude was told when the proposal was refused. */
    const refusal = () => JSON.stringify(script.seen.at(-1)!.messages.at(-1)!.content);
    const patientOf = (id: string) => prisma.patient.findUniqueOrThrow({ where: { id } });

    it("changes nothing until confirmed, then saves clean values once", async () => {
      const lead = await makeLead(exec.user.id);
      const mail = `New.${uid()}@Example.com`;
      const phone = `+97150${Math.floor(1e6 + Math.random() * 8e6)}`;
      const spaced = `${phone.slice(0, 4)} ${phone.slice(4, 6)}-${phone.slice(6)}`;
      const chatRow = await propose(exec, { patient: lead.code, email: mail, phone: spaced });
      const card = chatRow.pending!.summary;
      for (const t of [lead.patient.fullName, lead.patient.phone!, lead.code, `Email: none → ${mail.toLowerCase()}`, phone]) expect(card).toContain(t);
      expect(await patientOf(lead.patientId)).toMatchObject({ email: null, phone: lead.patient.phone });
      const both = await Promise.all([confirm(exec, chatRow.id, true), confirm(exec, chatRow.id, true)]);
      expect(both.map((r) => r.status).filter((s) => s === 200)).toHaveLength(1);
      expect(await patientOf(lead.patientId)).toMatchObject({ email: mail.toLowerCase(), phone });
      expect((await confirm(exec, chatRow.id, true)).status).toBeGreaterThanOrEqual(400);
    });

    it("leaves the record alone when rejected", async () => {
      const lead = await makeLead(exec.user.id);
      const c = await propose(exec, { patient: lead.patientId, city: "Dubai" });
      expect(c.pending).not.toBeNull();
      await confirm(exec, c.id, false);
      expect((await patientOf(lead.patientId)).city).toBeNull();
    });

    it("refuses empty, invalid, unknown and out-of-reach changes before any card", async () => {
      const lead = await makeLead(exec.user.id);
      const theirs = await makeLead(other.user.id);
      for (const [input, why] of [
        [{ patient: lead.code }, /at least one detail/], [{ patient: lead.code, email: "not-an-email" }, /email/], [{ patient: lead.code, phone: "123" }, /invalid/],
        [{ patient: lead.code, whatsappNumber: "abc" }, /invalid/], [{ patient: "LD-NOPE", city: "Dubai" }, /No patient/], [{ patient: theirs.code, city: "Dubai" }, /No patient/],
        [{ patient: lead.code, passportNumber: "X1" }, /Invalid input/],
      ] as const) {
        expect((await propose(exec, input)).pending, JSON.stringify(input)).toBeNull();
        expect(refusal()).toMatch(why);
      }
    });

    it("names the patient who already has the number, in the chat and in the API", async () => {
      const [a, b, hidden] = [await makeLead(exec.user.id), await makeLead(exec.user.id), await makeLead(other.user.id)];
      expect((await propose(exec, { patient: a.code, phone: b.patient.phone })).pending).toBeNull();
      expect(refusal()).toContain(b.patient.fullName);
      const put = (phone: string) => request(app).put(`/api/patients/${a.patientId}`).set(exec.auth).send({ phone });
      const clash = await put(b.patient.phone!);
      expect(clash.status).toBe(409);
      expect(clash.body.error.message).toContain(`${b.patient.fullName}, ${b.patient.code}`);
      // Another team member's patient is not named.
      const restricted = await put(hidden.patient.phone!);
      expect(restricted.status).toBe(409);
      expect(restricted.body.error.message).not.toContain(hidden.patient.fullName);
      expect((await put(a.patient.phone!)).status).toBe(200);
    });

    it("gives Claude what tells patients of one name apart, and the rule to ask", async () => {
    const name = `Rahul ${uid()}`;
    const [a, b] = [await makeLead(exec.user.id, name), await makeLead(exec.user.id, name)];
    script.steps = [{ tools: [{ name: "search_leads", input: { query: name } }] }, { text: "Which one?" }];
    await chat(exec, `${name} ka email badlo`);
    const first = JSON.stringify(script.seen[0]);
    expect(JSON.stringify(script.seen[0].messages)).toContain("ask which person is meant");
    expect((JSON.parse(first).tools as { name: string; description: string }[]).filter((t) => ["update_patient", "update_lead", "send_message"].includes(t.name)).every((t) => t.description.includes("ask which person"))).toBe(true);
    const found = JSON.stringify(script.seen.at(-1)!.messages.at(-1)!.content);
    for (const t of ["2 different patients match", a.patient.phone!, b.patient.phone!, "patientLeads", "latestLead"]) expect(found).toContain(t);
  });

    it("sends new emails in the full company layout and replies in the light one", async () => {
    const lead = await makeLead(exec.user.id);
    await prisma.patient.update({ where: { id: lead.patientId }, data: { email: `mail.${uid()}@example.com` } });
    const send = async () => {
      script.steps = [{ tools: [{ name: "send_message", input: { leads: [lead.code], channel: "GMAIL", message: "Dear {firstName},\n- passport", sendAt: ["now"] } }] }, { text: "ok" }];
      const c = (await chat(exec, "mail bhejo")).body.data;
      expect(c.pending.summary).toContain(lead.patient.phone);
      await confirm(exec, c.id, true);
      return outbox.sent.at(-1)!;
    };
    const fresh = await send();
    expect(fresh.body).toContain("- passport");
    expect(fresh.html).toContain("&bull;");
    expect(fresh.html).toContain(`cid:${fresh.images![0].cid}`);
    expect(fresh.html).toContain('height="44"');
    await prisma.conversation.updateMany({ where: { leadId: lead.id, channel: "GMAIL" }, data: { externalThreadId: `thread-${uid()}` } });
    expect((await send()).html).toContain('height="34"');
  });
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
