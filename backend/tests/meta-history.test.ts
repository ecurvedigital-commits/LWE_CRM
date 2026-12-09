import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  graphGet: vi.fn(),
  getCredentials: vi.fn(),
  isConnected: vi.fn(),
  createLeadsForImportedChats: vi.fn(),
  processInboundLead: vi.fn(),
  storeHistoricalMessage: vi.fn(),
  prisma: {
    channelConnection: { updateMany: vi.fn() },
    integrationLog: { create: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("../src/config/logger.js", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock("../src/config/prisma.js", () => ({ prisma: mocks.prisma }));
vi.mock("../src/integrations/meta.js", () => ({
  graphGet: mocks.graphGet,
  LEAD_FIELDS: "",
  toInboundLead: vi.fn(),
}));
vi.mock("../src/services/integration.service.js", () => ({
  createLeadsForImportedChats: mocks.createLeadsForImportedChats,
  getCredentials: mocks.getCredentials,
  isConnected: mocks.isConnected,
  processInboundLead: mocks.processInboundLead,
  storeHistoricalMessage: mocks.storeHistoricalMessage,
}));

import { startMetaHistoryImport } from "../src/services/meta-history.service.js";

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
});
