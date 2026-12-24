import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ posts: [] }));
vi.mock("../../contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u2", name: "Asha Rao" }, can: () => true }) }));
vi.mock("../../services/api", () => ({
  api: {
    get: vi.fn(async () => ({ data: [], meta: {} })),
    blob: vi.fn(async () => new Blob(["x"], { type: "image/png" })),
    open: vi.fn(),
    post: vi.fn(async (path, body) => {
      calls.posts.push([path, body]);
      if (path === "/copilot/files") return [{ id: "f1", kind: "UPLOAD", name: "report.pdf", mimeType: "application/pdf", size: 10, ready: true, readable: true }];
      if (path.endsWith("/render")) return { id: "d1", kind: "DESIGN", name: "opd.png", mimeType: "image/png", ready: true };
      return { id: "c9", title: "x", pending: null, items: [{ role: "file", file: { id: "f1", name: "report.pdf", mimeType: "application/pdf" } }, { role: "assistant", text: "Got the report." }] };
    }),
    del: vi.fn(async () => ({})),
  },
}));
// jsdom has no canvas: the drawing itself is tested by eye; here we check the flow around it.
vi.mock("./designs", () => ({
  drawDesign: vi.fn(() => ({})),
  canvasToBlob: vi.fn(async () => new Blob(["png"], { type: "image/png" })),
  loadImage: vi.fn(async () => ({})),
}));

const { default: CopilotChat } = await import("../CopilotChat");
const { DesignCard } = await import("./ChatFiles");
const { drawDesign } = await import("./designs");

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
  calls.posts = [];
});
afterEach(() => { cleanup(); localStorage.clear(); });

describe("CRM Assistant files", () => {
  it("uploads an attached file and sends its id with the message", async () => {
    render(<MemoryRouter><CopilotChat /></MemoryRouter>);
    fireEvent.click(screen.getByLabelText("Open CRM Assistant"));
    const file = new File(["%PDF-1.4"], "report.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Attach files"), { target: { files: [file] } });
    await waitFor(() => expect(calls.posts.some(([p]) => p === "/copilot/files")).toBe(true));
    await screen.findByLabelText("Remove report.pdf");
    fireEvent.change(screen.getByPlaceholderText(/File ke baare mein/), { target: { value: "Summarise this" } });
    fireEvent.click(screen.getByLabelText("Send"));
    await waitFor(() => expect(calls.posts.find(([p]) => p === "/copilot/chat")?.[1]).toEqual({ message: "Summarise this", fileIds: ["f1"] }));
    expect(await screen.findByText("Got the report.")).toBeTruthy();
  });

  it("draws a new design, uploads the PNG once and offers Download", async () => {
    const onReady = vi.fn();
    const file = { id: "d1", kind: "DESIGN", name: "opd.png", mimeType: "image/png", ready: false, spec: { template: "advisory", headline: "OPD closed" } };
    const { rerender } = render(<DesignCard file={file} onReady={onReady} />);
    await waitFor(() => expect(onReady).toHaveBeenCalledWith(expect.objectContaining({ id: "d1", ready: true })));
    expect(drawDesign).toHaveBeenCalledWith(file.spec, { background: undefined });
    rerender(<DesignCard file={{ ...file, ready: true }} onReady={onReady} />);
    expect(calls.posts.filter(([p]) => p === "/copilot/files/d1/render")).toHaveLength(1);
    expect(await screen.findByText(/Design ready/)).toBeTruthy();
    expect(screen.getByText("Download").closest("button").disabled).toBe(false);
  });

  it("does not upload a design that is already saved", async () => {
    render(<DesignCard file={{ id: "d2", kind: "DESIGN", name: "x.png", ready: true, spec: { template: "offer", headline: "Hi" } }} />);
    await screen.findByText(/Design ready/);
    expect(calls.posts).toHaveLength(0);
  });
});
