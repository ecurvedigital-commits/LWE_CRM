import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  graphGet: vi.fn(), isConnected: vi.fn(), processInboundLead: vi.fn(), processInboundMessage: vi.fn(), storeHistoricalMessage: vi.fn(), createLeadsForImportedChats: vi.fn(),
  prisma: { message: { findFirst: vi.fn() }, channelConnection: { updateMany: vi.fn() } },
}));
vi.mock("../src/config/logger.js", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("../src/config/prisma.js", () => ({ prisma: m.prisma }));
vi.mock("../src/integrations/meta.js", () => ({ graphGet: m.graphGet, LEAD_FIELDS: "id", toInboundLead: (raw: any) => ({ externalRef: raw.id }) }));
vi.mock("../src/services/integration.service.js", () => ({
  isConnected: m.isConnected, processInboundLead: m.processInboundLead, processInboundMessage: m.processInboundMessage, storeHistoricalMessage: m.storeHistoricalMessage,
  createLeadsForImportedChats: m.createLeadsForImportedChats, getCredentials: async () => ({ creds: { pageId: "page", pageAccessToken: "t" } }), applyLeadPlacement: vi.fn(), importFormLeadEmail: vi.fn(),
}));

import { resetMetaSync, syncMetaIfNeeded } from "../src/services/meta-sync.service.js";

const NOW = Date.parse("2026-12-26T10:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const msg = (id: string, min: number, from = "cust") => ({ id, from: { id: from }, message: id, created_time: ago(min) });
const chat = (id: string, min: number, ...data: unknown[]) => ({ id, updated_time: ago(min), participants: { data: [{ id: "page" }, { id: "cust", name: "Asha" }] }, messages: { data } });

describe("Meta auto sync", () => {
  let chats: unknown[];
  let leads: unknown[];
  beforeEach(() => {
    vi.clearAllMocks();
    resetMetaSync();
    chats = [];
    leads = [];
    m.isConnected.mockImplementation(async (c: string) => c === "FACEBOOK");
    m.graphGet.mockImplementation(async (path: string) => (path.includes("leadgen_forms") ? { data: [{ id: "f", leads: { data: leads } }] } : { data: chats }));
    m.prisma.message.findFirst.mockResolvedValue(null);
    m.storeHistoricalMessage.mockResolvedValue(true);
  });

  it("answers only a missed message that is recent and still unanswered", async () => {
    chats = [chat("a", 1, msg("too-new", 1), msg("missed", 5), msg("our-reply", 20, "page"), msg("answered", 30)), chat("b", 180, msg("old", 180)), chat("c", 3000, msg("ancient", 3000))];
    await syncMetaIfNeeded(NOW);
    expect(m.processInboundMessage.mock.calls.map((c) => c[0].externalEventId)).toEqual(["missed"]);
    expect(m.processInboundMessage.mock.calls[0][0].historical).toBe(false);
    expect(m.storeHistoricalMessage.mock.calls.map((c) => c[0].externalEventId)).toEqual(["answered", "our-reply", "old"]);
  });

  it("skips messages the CRM already has", async () => {
    chats = [chat("a", 5, msg("known", 5))];
    m.prisma.message.findFirst.mockResolvedValue({ id: "x" });
    await syncMetaIfNeeded(NOW);
    expect(m.processInboundMessage).not.toHaveBeenCalled();
    expect(m.storeHistoricalMessage).not.toHaveBeenCalled();
  });

  it("adds missed ad leads and leaves the newest to the webhook", async () => {
    leads = [{ id: "new", created_time: ago(1) }, { id: "missed", created_time: ago(30) }, { id: "old", created_time: ago(3000) }];
    await syncMetaIfNeeded(NOW);
    expect(m.processInboundLead.mock.calls).toEqual([[{ externalRef: "missed" }, { silent: false }]]);
  });

  it("waits 15 minutes after an error", async () => {
    m.graphGet.mockRejectedValue(new Error("rate limit"));
    await syncMetaIfNeeded(NOW);
    const calls = m.graphGet.mock.calls.length;
    await syncMetaIfNeeded(NOW + 60_000);
    expect(m.graphGet.mock.calls.length).toBe(calls);
    await syncMetaIfNeeded(NOW + 16 * 60_000);
    expect(m.graphGet.mock.calls.length).toBeGreaterThan(calls);
  });
});
