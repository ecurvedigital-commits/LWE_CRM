import { describe, expect, it } from "vitest";
import {
  calendarDaysBetween, evaluateConditions, isOfficeOpen, nextOfficeOpening, officeHoursBetween, type OfficeHours,
} from "../src/services/automation/conditions.js";
import { checkCaps, checkChannel, checkLead, unfilledPlaceholders } from "../src/services/automation/guardrails.js";
import { mask, redact, redactText } from "../src/services/automation/run-log.js";
import { DEFAULT_AUTOMATION_CONFIG, mergeConfig, parseConfig } from "../src/services/automation/settings.js";
import { languageCode, withScript } from "../src/utils/language.js";
import { TOUCHPOINTS } from "../src/services/automation/touchpoints.js";
import { AUTOMATION_VARIABLES, TEMPLATE_VARIABLES } from "../src/services/template.service.js";
import { renderMessage } from "../src/services/followup-message.service.js";

const OH: OfficeHours = { timezone: "Asia/Kolkata", days: [1, 2, 3, 4, 5, 6], start: "09:30", end: "19:00", holidays: ["2026-12-25"] };
// 2026-12-24 is a Thursday. 10:00 IST = 04:30 UTC.
const IST = (iso: string) => new Date(`${iso}+05:30`);

describe("office hours", () => {
  it("is open inside hours on a working day", () => {
    expect(isOfficeOpen(IST("2026-12-24T10:00:00"), OH)).toBe(true);
    expect(isOfficeOpen(IST("2026-12-24T09:29:00"), OH)).toBe(false);
    expect(isOfficeOpen(IST("2026-12-24T19:00:00"), OH)).toBe(false);
  });
  it("is closed on Sunday and on holidays", () => {
    expect(isOfficeOpen(IST("2026-12-27T11:00:00"), OH)).toBe(false); // Sunday
    expect(isOfficeOpen(IST("2026-12-25T11:00:00"), OH)).toBe(false); // holiday
  });
  it("finds the next opening after a holiday", () => {
    const next = nextOfficeOpening(IST("2026-12-24T20:00:00"), OH);
    expect(next.toISOString()).toBe(IST("2026-12-26T09:30:00").toISOString());
  });
  it("counts only open hours between two times", () => {
    expect(officeHoursBetween(IST("2026-12-24T17:00:00"), IST("2026-12-26T11:30:00"), OH)).toBeCloseTo(4, 1);
  });
  it("counts calendar days in the patient's zone", () => {
    expect(calendarDaysBetween(IST("2026-12-24T23:30:00"), IST("2026-12-25T00:30:00"), "Asia/Kolkata")).toBe(1);
  });
});

describe("conditions", () => {
  const facts = { channel: "WHATSAPP", status: "NEW_LEAD", estimatedValueInr: 250000, patientCountry: "Kenya", hasPhone: true };
  it("matches all / any", () => {
    expect(evaluateConditions({}, facts)).toBe(true);
    expect(evaluateConditions({ all: [{ field: "channel", op: "eq", value: "whatsapp" }, { field: "estimatedValueInr", op: "gte", value: 200000 }] }, facts)).toBe(true);
    expect(evaluateConditions({ all: [{ field: "channel", op: "in", value: ["GMAIL"] }] }, facts)).toBe(false);
    expect(evaluateConditions({ any: [{ field: "channel", op: "eq", value: "GMAIL" }, { field: "hasPhone", op: "eq", value: true }] }, facts)).toBe(true);
    expect(evaluateConditions({ all: [{ field: "hospitalId", op: "exists" }] }, facts)).toBe(false);
  });
});

describe("guardrails", () => {
  const base = { paused: false, enabled: true, consent: "UNKNOWN" as const, purpose: "REPLY" as const, marketing: false, sensitiveCase: false, automationOffForLead: false };
  it("defers when paused and blocks when disabled", () => {
    expect(checkLead({ ...base, paused: true })).toMatchObject({ ok: false, reason: "PAUSED" });
    expect(checkLead({ ...base, enabled: false })).toMatchObject({ ok: false, reason: "AUTOMATION_DISABLED" });
  });
  it("respects consent and sensitive cases", () => {
    expect(checkLead({ ...base, consent: "OPTED_OUT" })).toMatchObject({ ok: false, reason: "OPTED_OUT" });
    expect(checkLead({ ...base, purpose: "OUTREACH" })).toMatchObject({ ok: false, reason: "CONSENT_REQUIRED" });
    expect(checkLead({ ...base, purpose: "TRANSACTIONAL" }).ok).toBe(true);
    expect(checkLead({ ...base, marketing: true, sensitiveCase: true })).toMatchObject({ ok: false, reason: "SENSITIVE_CASE" });
    expect(checkLead({ ...base, sensitiveCase: true }).ok).toBe(true);
  });
  it("enforces the 24-hour window on Meta channels", () => {
    const now = new Date();
    const recent = new Date(now.getTime() - 60 * 60_000);
    const old = new Date(now.getTime() - 30 * 60 * 60_000);
    const g = { connected: true, dryRun: false, now, hasText: true, hasApprovedTemplate: false };
    expect(checkChannel({ ...g, channel: "WHATSAPP", lastInboundAt: recent })).toEqual({ ok: true, mode: "FREE_TEXT" });
    expect(checkChannel({ ...g, channel: "WHATSAPP", lastInboundAt: old })).toMatchObject({ ok: false, reason: "OUTSIDE_24H_NO_TEMPLATE" });
    expect(checkChannel({ ...g, channel: "WHATSAPP", lastInboundAt: old, hasApprovedTemplate: true })).toEqual({ ok: true, mode: "TEMPLATE" });
    expect(checkChannel({ ...g, channel: "INSTAGRAM", lastInboundAt: old })).toMatchObject({ ok: false, reason: "OUTSIDE_24H_WINDOW" });
    expect(checkChannel({ ...g, channel: "GMAIL", lastInboundAt: null })).toEqual({ ok: true, mode: "FREE_TEXT" });
    expect(checkChannel({ ...g, channel: "GMAIL", lastInboundAt: null, connected: false })).toMatchObject({ ok: false, reason: "CHANNEL_NOT_CONNECTED" });
  });
  it("caps messages unless urgent", () => {
    const c = { urgent: false, sentToPatientLast24h: 3, maxPerPatient: 3, channel: "WHATSAPP" as const, globalWhatsAppLastHour: 0, maxGlobalWhatsApp: 120 };
    expect(checkCaps(c)).toMatchObject({ ok: false, reason: "RATE_CAPPED" });
    expect(checkCaps({ ...c, urgent: true }).ok).toBe(true);
    expect(checkCaps({ ...c, sentToPatientLast24h: 0, globalWhatsAppLastHour: 120 })).toMatchObject({ ok: false, reason: "GLOBAL_RATE_CAPPED" });
  });
  it("finds unfilled placeholders", () => {
    expect(unfilledPlaceholders("Hi {name}, see { planLink }")).toEqual(["name", "planLink"]);
  });
});

describe("redaction", () => {
  it("masks contact details and secret keys", () => {
    expect(redactText("mail a@b.com or call +91 98765 43210")).not.toMatch(/a@b\.com|98765/);
    expect(mask("A1234567")).toBe("••••4567");
    expect(redact({ token: "abc", nested: { passportNumber: "Z1234567", note: "ok" } })).toEqual({ token: "••••abc", nested: { passportNumber: "••••4567", note: "ok" } });
  });
});

describe("settings", () => {
  it("fills defaults and deep-merges patches", () => {
    expect(parseConfig(null)).toEqual(DEFAULT_AUTOMATION_CONFIG);
    const merged = parseConfig(mergeConfig(DEFAULT_AUTOMATION_CONFIG, { rateLimits: { maxAutomatedPerPatientPer24h: 5 } }));
    expect(merged.rateLimits.maxAutomatedPerPatientPer24h).toBe(5);
    expect(merged.rateLimits.maxGlobalWhatsAppPerHour).toBe(DEFAULT_AUTOMATION_CONFIG.rateLimits.maxGlobalWhatsAppPerHour);
  });
});

describe("templates", () => {
  const known = new Set<string>([...TEMPLATE_VARIABLES, ...AUTOMATION_VARIABLES]);
  it("every built-in touchpoint uses only known variables", () => {
    for (const t of TOUCHPOINTS) for (const v of [...unfilledPlaceholders(t.body), ...unfilledPlaceholders(t.email)]) expect(known.has(v), `${t.key}: {${v}}`).toBe(true);
  });
  it("email says the same as chat, and nothing offers an offline reply or birthday wishes", () => {
    for (const t of TOUCHPOINTS) {
      const used = (s: string) => [...new Set(unfilledPlaceholders(s))].filter((v) => v !== "firstName").sort();
      expect(used(t.email), t.key).toEqual(used(t.body));
      expect(`${t.key} ${t.body} ${t.email}`).not.toMatch(/offline|birthday/i);
    }
  });
  it("greets a patient without a name properly in every language", () => {
    const lead = { code: "LD-1", patient: { fullName: "+919800000000" }, treatment: null };
    expect(renderMessage("Hello {firstName}, about {treatment}", lead)).toBe("Hello there, about your treatment");
    expect(renderMessage("নমস্কার {firstName}, {treatment}", lead, {}, "bn")).toBe("নমস্কার, চিকিৎসা");
  });
  it("reads language names and codes, and spots Hinglish", () => {
    expect([languageCode("Bengali"), languageCode("mr_IN"), languageCode("Hinglish"), languageCode("12"), languageCode(null)]).toEqual(["bn", "mr", "hi-latn", null, null]);
    expect(withScript("hi", ["mujhe knee surgery karani hai", "[image]"])).toBe("hi-latn");
    expect(withScript("hi", ["ok", "मुझे इलाज चाहिए"])).toBe("hi");
    expect(withScript("hi", ["[image]"])).toBe("hi");
    expect(withScript("fr", ["bonjour"])).toBe("fr");
  });
  it("fills extra variables and leaves staff text untouched without them", () => {
    const lead = { patient: { fullName: "Asha Rao", country: "India" }, treatment: null, hospital: null } as never;
    expect(renderMessage("Hi {planLink}", lead, { planLink: "https://x/p" })).toBe("Hi https://x/p");
    expect(renderMessage("Keep  two  spaces", lead)).toBe("Keep  two  spaces");
  });
});

describe("phase 2 helpers", async () => {
  const { basePrice, parseInrAmount, priceForTier } = await import("../src/services/automation/plan-pricing.js");
  const { findPhoneInText, mayWrite, ruleScore, tierFor } = await import("../src/services/automation/workflows/ai.js");

  it("reads INR amounts in the usual Indian formats", () => {
    expect(parseInrAmount("Package ₹3,50,000 all inclusive")).toBe(350000);
    expect(parseInrAmount("INR 450000")).toBe(450000);
    expect(parseInrAmount("from Rs. 3.5 lakh")).toBe(350000);
    expect(parseInrAmount("about 1.2 crore? no: ₹1.2 crore")).toBe(12000000);
    expect(parseInrAmount("USD 5000")).toBeNull();
  });
  it("prices tiers deterministically and prefers approved knowledge", () => {
    const t = { id: "t1", name: "Knee Replacement", avgCostInr: 300000 };
    const m = { STANDARD: 1, PREMIUM: 1.25, SUPER_SPECIALTY: 1.5 };
    expect(priceForTier(basePrice(t, []), "PREMIUM", m).total).toBe(375000);
    expect(basePrice(t, [{ id: "k", title: "knee replacement – package", content: "₹2,40,000" }]).source.kind).toBe("KNOWLEDGE");
    expect(priceForTier(basePrice({ ...t, avgCostInr: null }, []), "STANDARD", m).total).toBeNull();
  });
  it("finds phone numbers only with a country code or enough digits", () => {
    expect(findPhoneInText("my number is +971 50 123 4567")).toBe("+971501234567");
    expect(findPhoneInText("call 00254 712 345678")).toBe("+254712345678");
    expect(findPhoneInText("coming on 2027-03-15, budget 500000")).toBeNull();
  });
  it("never overwrites a value a person entered", () => {
    expect(mayWrite(null, undefined)).toBe(true);
    expect(mayWrite("Delhi", { value: "Delhi", source: "AI", at: "" })).toBe(true);
    expect(mayWrite("Mumbai", { value: "Delhi", source: "AI", at: "" })).toBe(false);
    expect(mayWrite("Mumbai", undefined)).toBe(false);
  });
  it("adds up the rule score and maps tiers", () => {
    const all = { hasTreatment: true, hasCountry: true, hasPhone: true, reportsShared: true, hasValue: true, timingWithin90Days: true, inboundCount: 5, repliedWithin3Days: true, progressed: true };
    expect(ruleScore(all).score).toBe(100);
    expect(ruleScore({ ...all, hasTreatment: false, reportsShared: false, timingWithin90Days: false }).score).toBe(50);
    expect([tierFor(70), tierFor(69), tierFor(39)]).toEqual(["HOT", "WARM", "COLD"]);
  });
});

describe("phase 3 helpers", () => {
  const base = {
    patientCountry: "Kenya", patientCity: "Nairobi", hospitalCity: "Delhi", treatmentName: "Kidney Transplant", treatmentCategory: "Transplant", attendants: 0,
    docTypes: new Set<string>(), vilDone: false, pickupArranged: false, hasFlight: false, hasAccommodation: false, extraByCategory: {},
  };

  it("builds the visit checklist from the patient's situation", async () => {
    const { buildVisitChecklist, isTraveller } = await import("../src/services/automation/workflows/care.js");
    const titles = buildVisitChecklist(base).map((i) => i.title);
    expect(titles).toContain("Collect donor documents");
    expect(titles).toContain("Request the visa invitation letter from the hospital");
    expect(titles).not.toContain("Collect fitness reports and the blood group");
    const local = buildVisitChecklist({ ...base, patientCountry: "India", patientCity: "delhi", docTypes: new Set(["MEDICAL_REPORT", "PASSPORT"]), extraByCategory: { transplant: ["Book the HLA test"] } }).map((i) => i.title);
    expect(local).not.toContain("Arrange the pickup");
    expect(local).not.toContain("Collect the latest medical reports");
    expect(local).toContain("Book the HLA test");
    expect(isTraveller({ patientCountry: "India", patientCity: "Mumbai", hospitalCity: "Delhi" })).toBe(true);
    expect(isTraveller({ patientCountry: null, patientCity: null, hospitalCity: "Delhi" })).toBe(false);
  });

  it("sends pickup details only when complete and spots worrying replies", async () => {
    const { pickupComplete, looksWorrying } = await import("../src/services/automation/workflows/care.js");
    const full = { pickupDriverName: "Raj", pickupDriverPhone: "+91", pickupVehicleNumber: "DL1", pickupPoint: "T3", pickupTime: new Date() };
    expect(pickupComplete(full)).toBe(true);
    expect(pickupComplete({ ...full, pickupVehicleNumber: null })).toBe(false);
    expect(looksWorrying("He has fever since last night")).toBe(true);
    expect(looksWorrying("All good, thank you so much")).toBe(false);
  });

  it("writes hospital requests without contact details", async () => {
    const { hospitalRequestText } = await import("../src/services/automation/workflows/care.js");
    const t = hospitalRequestText("OPINION_ESTIMATE", {
      hospitalName: "City Hospital", contactPerson: null, leadCode: "LD-000001", patientName: "Amina Y", patientAge: 54, gender: "FEMALE", country: "Kenya",
      treatment: "CABG", enquiry: "Needs bypass", attendants: 1, visitDate: null, attachments: 2, note: null, senderName: "Asha",
    });
    expect(t.subject).toBe("Opinion and estimate request – Amina Y (LD-000001)");
    expect(t.body).toContain("Dear City Hospital team");
    expect(t.body).toContain("(2 files)");
    expect(t.body).not.toMatch(/passport number|\+\d{6,}/i);
  });

  it("works out due status, net paid and tax-inclusive invoice amounts", async () => {
    const { dueStatusFor, invoiceAmounts, netPaid } = await import("../src/services/automation/workflows/accounts.js");
    const pay = (direction: "RECEIVED" | "REFUND", amount: number, status: "PROCESSED" | "PENDING" = "PROCESSED") => ({ direction, status, amount: amount as never });
    expect(netPaid([pay("RECEIVED", 700), pay("REFUND", 200), pay("RECEIVED", 100, "PENDING")])).toBe(500);
    expect(dueStatusFor({ status: "OPEN", amount: 500 as never }, 500)).toBe("PAID");
    expect(dueStatusFor({ status: "PAID", amount: 500 as never }, 300)).toBe("PARTIALLY_PAID");
    expect(dueStatusFor({ status: "WAIVED", amount: 500 as never }, 0)).toBe("WAIVED");
    expect(invoiceAmounts(1180, 18)).toEqual({ subtotal: 1000, taxAmount: 180, total: 1180 });
    expect(invoiceAmounts(999, 0)).toEqual({ subtotal: 999, taxAmount: 0, total: 999 });
  });
});

describe("redaction keeps dates", () => {
  it("does not mask ISO dates but still masks phone numbers", () => {
    expect(redactText("Due 2026-12-20, call +91 98765 43210")).toBe("Due 2026-12-20, call •••3210");
    expect(redact({ date: "1980-04-02T00:00:00.000Z" })).toEqual({ date: "1980-04-02T00:00:00.000Z" });
  });
});

describe("phase 4 helpers", () => {
  it("creates and finds referral codes", async () => {
    const { findReferralCodes, newReferralCode } = await import("../src/services/automation/workflows/retention.js");
    const code = newReferralCode("LWEREF");
    expect(code).toMatch(/^LWEREF-[A-HJ-NP-Z2-9]{5}$/);
    expect(findReferralCodes(`my code is ${code.toLowerCase().replace("-", "")} thanks`, "LWEREF")).toEqual([code]);
    expect(findReferralCodes("no code here LWEREF-12", "LWEREF")).toEqual([]);
  });

  it("proposes approvals from a parsed document without exposing ID numbers", async () => {
    const { suggestionsFor } = await import("../src/services/automation/workflows/documents.js");
    const base = { document_kind: "OTHER" as const, confidence: 0.9, payment: null, identity: null, visit: null, insurance: null, report: null };
    const passport = suggestionsFor({ ...base, document_kind: "PASSPORT", identity: { full_name: "A", document_number: "Z 9876543", nationality: "Oman", date_of_birth: "bad", expiry_date: null } }, { type: "OTHER" });
    expect(passport.map((s) => s.kind)).toEqual(["DOCUMENT_TYPE", "PASSPORT_SUGGESTION"]);
    expect(JSON.stringify(passport[1].payload)).not.toContain("9876543");
    expect(passport[1].secret).toEqual({ documentNumber: "Z9876543" });
    expect(passport[1].payload.dateOfBirth).toBeNull();
    const report = suggestionsFor({ ...base, document_kind: "MEDICAL_REPORT", report: { report_date: null, report_kind: "MRI", issued_by: null } }, { type: "MEDICAL_REPORT" });
    expect(report).toEqual([]);
    const zero = suggestionsFor({ ...base, document_kind: "PAYMENT_SLIP", payment: { amount: 0, currency: null, date: null, reference: null, method: null } }, { type: "RECEIPT" });
    expect(zero).toEqual([]);
  });
});
