// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("../../services/api", () => ({ api }));
vi.mock("../../contexts/AuthContext", () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock("../../contexts/ToastContext", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useLookups", () => ({ useLookups: () => ({ users: [] }) }));
const { default: SettingsTab } = await import("./SettingsTab");

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
const button = (text) => [...document.querySelectorAll("button")].find((b) => b.textContent.includes(text));
const click = (text) => act(async () => button(text).click());
beforeEach(async () => {
  api.get.mockResolvedValue({ monthlyReport: { enabled: true, time: "09:00", emails: ["a@example.com", "b@example.com"] } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<SettingsTab />));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); api.post.mockReset(); });

it("previews the report with its recipients and text", async () => {
  api.post.mockResolvedValue({ preview: true, label: "November 2026", subject: "LWE CRM report – November 2026", recipients: ["a@example.com"], text: "Enquiries: 12" });
  expect(host.textContent).toContain("Monthly full CRM report (email)");
  await click("Preview last month's report");
  expect(api.post).toHaveBeenCalledWith("/automations/monthly-report/send-now", { preview: true });
  expect(document.body.textContent).toContain("Enquiries: 12");
  expect(document.body.textContent).toContain("a@example.com");
});

it("shows what happened to each address after sending", async () => {
  api.post.mockResolvedValue({ preview: false, label: "November 2026", results: [{ to: "a@example.com", ok: true }, { to: "b@example.com", ok: false, error: "Mailbox does not exist" }] });
  await click("Send now");
  expect(api.post).toHaveBeenCalledWith("/automations/monthly-report/send-now", { preview: false });
  expect(document.body.textContent).toContain("1 of 2 emails not sent");
  expect(document.body.textContent).toContain("b@example.com: Mailbox does not exist");
});
