import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ posts: [], recipients: 3 }));
vi.mock("../../hooks/useLookups", () => ({ useLookups: () => ({ hospitals: [{ id: "h1", name: "City Hospital" }] }) }));
vi.mock("../../contexts/ToastContext", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("../../services/api", () => ({
  api: {
    post: vi.fn(async (path, body) => {
      calls.posts.push(body);
      if (body.dryRun) return { dryRun: true, matched: calls.recipients + 1, recipients: calls.recipients, skipped: { OPTED_OUT: 1 }, samples: [{ patient: "Grace Test", text: `Hello Grace, an important update about your visit: ${body.text}` }] };
      return { dryRun: false, status: calls.recipients > 50 ? "PENDING_APPROVAL" : "QUEUED", queued: calls.recipients, recipients: calls.recipients };
    }),
  },
}));

const { default: BroadcastModal } = await import("./BroadcastModal");
afterEach(() => { cleanup(); calls.posts = []; });

describe("patient advisory", () => {
  it("previews before sending and shows who is skipped", async () => {
    render(<BroadcastModal open onClose={() => {}} />);
    const send = screen.getByRole("button", { name: /Send to 0/ });
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText(/OPD at/), { target: { value: "The OPD is closed on Monday." } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText("3 will receive it");
    screen.getByText("1 skipped: opted out of messages");
    screen.getByText(/The OPD is closed on Monday\./, { selector: "div" });
    fireEvent.click(screen.getByRole("button", { name: "Send to 3" }));
    await screen.findByText(/Queued for/);
    expect(calls.posts.map((b) => b.dryRun)).toEqual([true, false]);
  });

  it("says a large advisory needs a second person", async () => {
    calls.recipients = 60;
    render(<BroadcastModal open onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText(/OPD at/), { target: { value: "Visiting hours change from Monday." } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await screen.findByText(/another person must approve/);
    fireEvent.click(screen.getByRole("button", { name: "Send for approval" }));
    await screen.findByText(/waiting for approval by another person/);
  });
});
