import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ posts: [], info: { firstName: "Grace", hospital: "City Hospital", submitted: false, rating: null } }));
vi.mock("../../services/api", () => ({
  api: {
    get: vi.fn(async () => calls.info),
    post: vi.fn(async (path, body) => { calls.posts.push([path, body]); return { rating: body.rating }; }),
  },
}));
vi.mock("../../components/Brand", () => ({ BrandLockup: () => null }));

const { default: FeedbackPage } = await import("./FeedbackPage");
const renderPage = () => render(<MemoryRouter initialEntries={["/p/feedback/tok_abcdefghijklmnopqrstu"]}><Routes><Route path="/p/feedback/:token" element={<FeedbackPage />} /></Routes></MemoryRouter>);

afterEach(() => { cleanup(); calls.posts = []; });

describe("patient feedback page", () => {
  it("needs a rating, sends it once and thanks the patient", async () => {
    renderPage();
    await screen.findByText(/How was your experience, Grace/);
    const send = screen.getByRole("button", { name: "Send feedback" });
    expect(send.disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /5 stars/ }));
    fireEvent.change(screen.getByLabelText(/Anything you would like to tell us/), { target: { value: "Very caring" } });
    fireEvent.click(send);
    await screen.findByText(/Thank you, Grace/);
    expect(calls.posts).toEqual([["/public/feedback/tok_abcdefghijklmnopqrstu", { rating: 5, comment: "Very caring" }]]);
  });

  it("tells a low-rating patient that someone will contact them", async () => {
    renderPage();
    await screen.findByText(/How was your experience/);
    fireEvent.click(screen.getByRole("radio", { name: /2 stars/ }));
    fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));
    await screen.findByText(/A senior member of our team will contact you/);
  });
});
