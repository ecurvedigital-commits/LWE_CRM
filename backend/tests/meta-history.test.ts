import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  graphGet: vi.fn(),
  getCredentials: vi.fn(),
  isConnected: vi.fn(),
  createLeadsForImportedChats: vi.fn(),
  processInboundLead: vi.fn(),
  storeHistoricalMessage: vi.fn(),
  applyLeadPlacement: vi.fn(),
  toInboundLead: vi.fn(),
  prisma: {
    channelConnection: { updateMany: vi.fn() },
    integrationLog: { create: vi.fn(), update: vi.fn() },
    lead: { findMany: vi.fn() },
    conversation: { findUnique: vi.fn(async () => null) },
  },
}));

vi.mock("../src/config/logger.js", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("../src/config/prisma.js", () => ({ prisma: mocks.prisma }));
vi.mock("../src/integrations/meta.js", () => ({
  graphGet: mocks.graphGet,
  LEAD_FIELDS: "",
  toInboundLead: mocks.toInboundLead,
}));
vi.mock("../src/services/integration.service.js", () => ({
  createLeadsForImportedChats: mocks.createLeadsForImportedChats,
  getCredentials: mocks.getCredentials,
  isConnected: mocks.isConnected,
  processInboundLead: mocks.processInboundLead,
  storeHistoricalMessage: mocks.storeHistoricalMessage,
  applyLeadPlacement: mocks.applyLeadPlacement,
  importFormLeadEmail: vi.fn(),
}));

import { startLeadImport, startMetaHistoryImport, startOldDataImport } from "../src/services/meta-history.service.js";

describe("Meta conversation history import", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isConnected.mockResolvedValue(true);
    mocks.getCredentials.mockImplementation(async (channel: string) => channel === "INSTAGRAM"
      ? { creds: { accountId: "ig-account-id", accessToken: "ig-token" } }
      : { creds: { pageId: "page-id", pageAccessToken: "page-token" } });
    mocks.graphGet.mockImplementation(async (path: string) => path.includes("instagram_business_account")
      ? { instagram_business_account: { id: "ig-account-id" } }
      : { data: [] });
    mocks.prisma.integrationLog.create.mockResolvedValue({ id: "history-log" });
    mocks.prisma.integrationLog.update.mockResolvedValue({});
    mocks.prisma.channelConnection.updateMany.mockResolvedValue({ count: 1 });
    mocks.createLeadsForImportedChats.mockResolvedValue(0);
  });

  it("uses the linked Facebook Page and Page token for Instagram conversations", async () => {
    await startMetaHistoryImport("INSTAGRAM");

    await vi.waitFor(() => {
      expect(mocks.prisma.integrationLog.update).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: "history-log" },
        data: expect.objectContaining({ status: "PROCESSED" }),
      }));
    });

    expect(mocks.graphGet).toHaveBeenNthCalledWith(
      2,
      expect.stringMatching(/^page-id\/conversations\?platform=instagram/),
      "page-token",
    );
  });

  it("stops if the configured Instagram account is not linked to the Facebook Page", async () => {
    mocks.graphGet.mockResolvedValueOnce({ instagram_business_account: { id: "different-instagram-account" } });

    await expect(startMetaHistoryImport("INSTAGRAM")).rejects.toThrow("not linked to this Instagram professional account");
    expect(mocks.prisma.integrationLog.create).not.toHaveBeenCalled();
  });

  const finished = async () => {
    let payload: any;
    await vi.waitFor(() => {
      const call = mocks.prisma.integrationLog.update.mock.calls.find((c: any[]) => c[0].data.status === "PROCESSED");
      expect(call).toBeTruthy();
      payload = call![0].data.payload;
    });
    return payload;
  };

  it("reads every page and folder once, follows older message pages and explains withheld text", async () => {
    const msg = (id: string, text?: string) => ({ id, from: { id: "cust-1" }, created_time: "2026-12-01T10:00:00Z", ...(text ? { message: text } : {}) });
    const conv = (id: string) => ({ id, participants: { data: [{ id: "ig-account-id" }, { id: `cust-${id}`, username: `user${id}` }] }, messages: { data: [] } });
    mocks.graphGet.mockImplementation(async (path: string) => {
      if (path.includes("instagram_business_account")) return { instagram_business_account: { id: "ig-account-id" } };
      if (path.startsWith("c1/messages")) return { data: [msg("m3")] };
      if (path.includes("/conversations") && path.includes("folder=")) return { data: [conv("c2")] }; // same chat again
      if (path.includes("/conversations") && path.includes("after=p2")) return { data: [conv("c2")] };
      if (path.includes("/conversations")) {
        return { data: [{ ...conv("c1"), messages: { data: [msg("m1", "hi"), msg("m2")], paging: { next: "x", cursors: { after: "older" } } } }], paging: { next: "x", cursors: { after: "p2" } } };
      }
      return { data: [] };
    });
    mocks.storeHistoricalMessage.mockResolvedValue(true);
    await startMetaHistoryImport("INSTAGRAM");
    const p = await finished();
    expect(p.conversations).toBe(2);
    expect(p.seen).toBe(3);
    expect(p.messages).toBe(1);
    expect(p.withoutContent).toBe(2);
    expect(p.warnings[0]).toMatch(/Advanced Access/);
    expect(p.raw.length).toBeGreaterThan(0);
  });

  it("files Instagram-placement ad leads under Instagram Ads and backfills older ones", async () => {
    mocks.graphGet.mockImplementation(async (path: string) => {
      if (path.includes("leadgen_forms")) return { data: [{ id: "form-1" }] };
      if (path.startsWith("form-1/leads")) return { data: [{ id: "L1", platform: "ig" }, { id: "L2", platform: "fb" }] };
      if (path.startsWith("OLD?fields=platform")) return { platform: "ig" };
      return {};
    });
    mocks.toInboundLead.mockImplementation((raw: any) => ({ channel: raw.platform === "ig" ? "INSTAGRAM" : "FACEBOOK", externalRef: `fb-leadgen:${raw.id}`, fullName: "x" }));
    mocks.processInboundLead.mockResolvedValueOnce({ duplicate: false, updated: false }).mockResolvedValueOnce({ duplicate: true, updated: true });
    mocks.prisma.lead.findMany.mockResolvedValue([{ id: "a", externalRef: "fb-leadgen:L1" }, { id: "b", externalRef: "fb-leadgen:OLD" }]);
    mocks.applyLeadPlacement.mockResolvedValue(true);
    await startLeadImport();
    const p = await finished();
    expect(p).toMatchObject({ leads: 2, imported: 1, instagram: 1, sourceFixed: 2 });
    expect(mocks.applyLeadPlacement).toHaveBeenCalledWith("b", "INSTAGRAM");
    expect(mocks.applyLeadPlacement).toHaveBeenCalledTimes(1);
  });

  it("imports old data of every connected channel and reports the ones that cannot start", async () => {
    mocks.isConnected.mockImplementation(async (c: string) => c !== "GMAIL");
    mocks.graphGet.mockImplementation(async (path: string) => (path.includes("instagram_business_account") ? { instagram_business_account: { id: "other" } } : { data: [] }));
    mocks.prisma.lead.findMany.mockResolvedValue([]);
    const r = await startOldDataImport();
    expect(r.started.map((s) => `${s.channel}:${s.kind}`)).toEqual(["FACEBOOK:chats", "FACEBOOK:leads"]);
    expect(r.failed).toEqual([expect.objectContaining({ channel: "INSTAGRAM" })]);
  });
});
