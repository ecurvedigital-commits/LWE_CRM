import net from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod/v4";

const api = vi.hoisted(() => ({ sent: [] as any[], usage: {} as Record<string, unknown>, text: "" }));
vi.hoisted(() => { process.env.ANTHROPIC_API_KEY = "test-key"; process.env.REDIS_URL = "redis://127.0.0.1:6399"; });
vi.mock("@anthropic-ai/sdk", async (original) => {
  const real = await original<typeof import("@anthropic-ai/sdk")>();
  class Fake extends real.default {
    constructor(o: object) {
      super(o);
      (this as any).beta = { messages: { create: async (body: unknown) => { api.sent.push(body); return { model: "claude-sonnet-5-5", stop_reason: "end_turn", content: [{ type: "text", text: api.text }], usage: api.usage }; } } };
    }
  }
  return { ...real, default: Fake };
});

// Just enough of the Redis protocol for GET and SET, so the real client library is exercised.
const store = new Map<string, string>();
const server = net.createServer((s) => {
  s.on("error", () => {});
  s.on("data", (d) => {
    const lines = d.toString("utf8").split("\r\n");
    for (let i = 0; i < lines.length && lines[i].startsWith("*");) {
      const n = Number(lines[i].slice(1));
      const args = Array.from({ length: n }, (_, k) => lines[i + 2 + 2 * k]);
      i += 1 + 2 * n;
      const cmd = args[0].toUpperCase();
      if (cmd === "GET") { const v = store.get(args[1]); s.write(v === undefined ? "$-1\r\n" : `$${Buffer.byteLength(v)}\r\n${v}\r\n`); }
      else if (cmd === "SET") { store.set(args[1], args[2]); s.write("+OK\r\n"); }
      else s.write("+OK\r\n");
    }
  });
});

const { prisma } = await import("../src/config/prisma.js");
const { redisStatus, stopRedis } = await import("../src/config/redis.js");
const { callClaude, costUsd, matches } = await import("../src/services/ai-client.service.js");
const { contextMessage } = await import("../src/services/ai-context.service.js");

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(6399, "127.0.0.1", r));
  await vi.waitFor(() => expect(redisStatus()).toBe("connected"), { timeout: 5000 });
});
afterAll(() => { stopRedis(); server.close(); });
beforeEach(() => { api.sent = []; api.usage = { input_tokens: 100, output_tokens: 10 }; });

describe("Claude calls", () => {
  it("puts what every patient shares before anything about one patient, and caches it", async () => {
    const turn = (name: string) => contextMessage({ profile: { name }, transcript: name, kb: "KB", catalogue: "CAT", task: name, ttl: "1h" }).content as { text: string; cache_control?: unknown }[];
    const [a, b] = [turn("Omar"), turn("Riya")];
    expect(a[0]).toEqual(b[0]);
    expect(a[0].cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
    expect(a[1].text).toContain("Omar");
  });

  it("counts cached tokens and prices them", async () => {
    api.usage = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 2000, cache_creation: { ephemeral_1h_input_tokens: 2000 } };
    expect(costUsd("claude-sonnet-5-5", api.usage)).toBeCloseTo((1000 * 2 + 10_000 * 0.1 + 2000 * 4 + 100 * 10) / 1e6, 9);
    const since = new Date();
    const { usage } = await callClaude({ feature: "crm_assistant", growing: true, model: "claude-sonnet-5-5", system: "s", messages: [{ role: "user", content: "hi" }] });
    expect(usage.inputTokens).toBe(13_000);
    expect(api.sent[0].cache_control).toEqual({ type: "ephemeral" });
    expect(await prisma.aiUsage.findFirst({ where: { feature: "crm_assistant", createdAt: { gte: since } } })).toMatchObject({ inputTokens: 13_000, cachedTokens: 10_000, reused: false });
  });

  it("asks Claude once for the same document, stores the answer encrypted and never keeps a bad one", async () => {
    const schema = z.object({ kind: z.string() });
    const read = (doc: string) => callClaude({ feature: "document_reading", model: "claude-sonnet-5-5", system: "s", messages: [{ role: "user", content: doc }], reuse: (t) => matches(schema, t) });
    api.text = "not json";
    await read("passport");
    api.text = '{"kind":"PASSPORT"}';
    await read("passport");
    const again = await read("passport");
    expect(api.sent).toHaveLength(2);
    expect(again.usage.costUsd).toBe(0);
    expect((again.response.content[0] as { text: string }).text).toBe('{"kind":"PASSPORT"}');
    expect([...store.values()].join()).not.toContain("PASSPORT");
    await read("another file");
    expect(api.sent).toHaveLength(3);
  });
});
