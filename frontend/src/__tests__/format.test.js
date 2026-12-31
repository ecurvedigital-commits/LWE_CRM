import { describe, expect, it } from "vitest";
import { customerDisplayName, datePreset, fmtDuration, fmtInr, initials, isPlaceholderName, monthBounds, monthLabel } from "../utils/format";

describe("format utils", () => {
  it("formats INR in lakh / crore", () => {
    expect(fmtInr(8420000)).toBe("₹84.2L");
    expect(fmtInr(31000000)).toBe("₹3.1Cr");
    expect(fmtInr(950)).toBe("₹950");
    expect(fmtInr(1234567, { compact: false })).toBe("₹12,34,567");
  });
  it("formats durations", () => {
    expect(fmtDuration(78)).toBe("1m 18s");
    expect(fmtDuration(null)).toBe("—");
    expect(fmtDuration(3700)).toBe("1h 1m");
  });
  it("handles months and presets", () => {
    expect(monthBounds("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthLabel("2026-11")).toBe("Nov 2026");
    const r = datePreset("thisMonth");
    expect(r.from.endsWith("-01")).toBe(true);
  });
  it("builds initials", () => {
    expect(initials("Dr. Sushmita Rao")).toBe("SR");
    expect(initials("")).toBe("?");
  });
  it("shows # for a phone number", () => {
    expect(initials("+91 98765 43210")).toBe("#");
    expect(initials("919876543210")).toBe("#");
    expect(initials(null)).toBe("?");
  });
  it("knows names that are only placeholders", () => {
    for (const n of ["", "  ", null, undefined, "WhatsApp contact", "whatsapp CONTACT", "Instagram contact", "Website visitor", "Unknown", "Customer", "Guest", "Lead", "No name", "-", "—", "WhatsApp user 4f2a"]) expect(isPlaceholderName(n), String(n)).toBe(true);
    for (const n of ["Amit", "Guest Lecturer", "Leadbetter", "+919876543210"]) expect(isPlaceholderName(n), n).toBe(false);
  });
  it("shows how to reach a patient without a name", () => {
    expect(customerDisplayName({ name: " Priya Shah ", phone: "+911" })).toBe("Priya Shah");
    expect(customerDisplayName({ fullName: "WhatsApp contact", whatsappNumber: "+912", phone: "+911" })).toBe("+912");
    expect(customerDisplayName({ fullName: "Unknown", phone: "+911", email: "a@example.com" })).toBe("+911");
    expect(customerDisplayName({ name: "Guest", email: "a@example.com" })).toBe("a@example.com");
    expect(customerDisplayName({})).toBe("Unknown");
    expect(customerDisplayName(null, "No contact")).toBe("No contact");
  });
});
