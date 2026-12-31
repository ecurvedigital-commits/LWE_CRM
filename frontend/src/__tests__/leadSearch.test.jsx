// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
vi.mock("../services/api", () => ({ api: { get } }));
const { default: LeadSearchInput } = await import("../pages/leads/LeadSearchInput");

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root, onSearch, onOpen;
const render = (value = "") => act(async () => root.render(<LeadSearchInput value={value} onSearch={onSearch} onOpen={onOpen} />));
const input = () => host.querySelector("input");
const type = (v) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input(), v); input().dispatchEvent(new Event("input", { bubbles: true })); });
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const key = (k) => act(async () => input().dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
const suggestions = () => host.querySelector('[aria-label="Matching leads"]');

beforeEach(async () => {
  vi.useFakeTimers();
  get.mockReset().mockResolvedValue({ data: [{ id: "l1", code: "LWE-1", channel: "WHATSAPP", status: "NEW_LEAD", patient: { fullName: "WhatsApp contact", phone: "+911234567890" } }], meta: { total: 1 } });
  onSearch = vi.fn(); onOpen = vi.fn();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await render();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });

describe("lead search", () => {
  it("suggests after 250 ms, filters the list after 1 s", async () => {
    await type("ra");
    await wait(200);
    expect(get).not.toHaveBeenCalled();
    await wait(100);
    expect(get.mock.calls[0].slice(0, 2)).toEqual(["/leads", { search: "ra", page: 1, pageSize: 6 }]);
    expect(suggestions().textContent).toContain("+911234567890");
    expect(suggestions().textContent).not.toContain("WhatsApp contact");
    expect(onSearch).not.toHaveBeenCalled();
    await wait(750);
    expect(onSearch.mock.calls).toEqual([["ra"]]);
  });
  it("needs two characters for suggestions", async () => {
    await type("r");
    await wait(400);
    expect(get).not.toHaveBeenCalled();
  });
  it("searches at once with Enter, and only once", async () => {
    await type("ravi");
    await wait(300);
    await key("Enter");
    expect(onSearch.mock.calls).toEqual([["ravi"]]);
    expect(suggestions()).toBeNull();
    await render("ravi");
    await wait(2000);
    expect(onSearch).toHaveBeenCalledTimes(1);
  });
  it("closes with Escape and a click outside, and opens the clicked lead", async () => {
    await type("ravi");
    await wait(300);
    await key("Escape");
    expect(suggestions()).toBeNull();
    await type("ravi t");
    await wait(300);
    await act(async () => document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    expect(suggestions()).toBeNull();
    await type("ravi te");
    await wait(300);
    await act(async () => suggestions().querySelector("button").click());
    expect(onOpen.mock.calls[0][0].id).toBe("l1");
  });
  it("clears at once and forgets the pending search", async () => {
    await render("ravi");
    expect(input().value).toBe("ravi");
    await type("ravi x");
    await act(async () => host.querySelector('[aria-label="Clear search"]').click());
    expect(onSearch.mock.calls).toEqual([[""]]);
    await render("");
    await wait(2000);
    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(input().value).toBe("");
  });
});
