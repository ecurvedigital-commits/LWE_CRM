import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ get: [], del: [], chats: [] }));
vi.mock("../contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", name: "Asha Rao" }, can: () => true }) }));
vi.mock("../services/api", () => ({
  api: {
    get: vi.fn(async (path, params) => {
      calls.get.push([path, params]);
      if (path === "/copilot/chats") return { data: calls.chats, meta: { nextCursor: null } };
      return { id: path.split("/").pop(), title: "Old chat", items: [{ role: "user", text: "Old question" }, { role: "assistant", text: "Old answer" }], pending: null };
    }),
    post: vi.fn(async () => ({})),
    del: vi.fn(async (path) => { calls.del.push(path); return { deleted: 1 }; }),
  },
}));

const { default: CopilotChat } = await import("./CopilotChat");
const renderChat = () => render(<MemoryRouter><CopilotChat /></MemoryRouter>);

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {}; // not implemented by jsdom
  calls.get = []; calls.del = []; calls.chats = [{ id: "c1", title: "Old chat", updatedAt: new Date().toISOString() }];
  localStorage.setItem("lwe.copilot.u1", "c1");
});
afterEach(() => { cleanup(); localStorage.clear(); });

describe("CRM Assistant chat", () => {
  it("New chat clears the window without deleting the old chat", async () => {
    renderChat();
    fireEvent.click(screen.getByLabelText("Open CRM Assistant"));
    await screen.findByText("Old question");
    fireEvent.click(screen.getByLabelText("New chat"));
    await waitFor(() => expect(screen.queryByText("Old question")).toBeNull());
    expect(calls.del).toHaveLength(0);
    expect(localStorage.getItem("lwe.copilot.u1")).toBeNull();
  });

  it("Clear history asks for confirmation before deleting everything", async () => {
    renderChat();
    fireEvent.click(screen.getByLabelText("Open CRM Assistant"));
    fireEvent.click(screen.getByLabelText("Chat history"));
    await screen.findByText("Clear history");
    fireEvent.click(screen.getByText("Clear history"));
    expect(await screen.findByText(/Delete all your assistant chats\? This cannot be undone/)).toBeTruthy();
    expect(calls.del).toHaveLength(0); // nothing deleted until confirmed
    fireEvent.click(screen.getByText("Delete all"));
    await waitFor(() => expect(calls.del).toEqual(["/copilot/chats"]));
  });

  it("shows an empty state when there are no previous chats", async () => {
    calls.chats = [];
    renderChat();
    fireEvent.click(screen.getByLabelText("Open CRM Assistant"));
    fireEvent.click(screen.getByLabelText("Chat history"));
    expect(await screen.findByText("No previous chats")).toBeTruthy();
  });
});
