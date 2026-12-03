import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Pagination } from "../components/ui";
import { LeadStatusBadge } from "../components/StatusBadge";

describe("UI components", () => {
  it("renders lead status labels", () => {
    render(<LeadStatusBadge status="TP_SHARED" />);
    expect(screen.getByText("TP Shared")).toBeTruthy();
  });
  it("paginates", () => {
    const onPage = vi.fn();
    render(<Pagination meta={{ page: 1, pageSize: 10, total: 500, totalPages: 50 }} onPage={onPage} label="leads" />);
    expect(screen.getByText("Showing 1–10 of 500 leads")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Next page"));
    expect(onPage).toHaveBeenCalledWith(2);
  });
});
