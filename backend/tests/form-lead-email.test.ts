import { describe, expect, it } from "vitest";
import { parseFormLeadEmail, parseSubject } from "../src/integrations/form-lead-email.js";

const own = "medurismmt@gmail.com";
const base = { messageId: "<abc123@mail.gmail.com>", ownAddress: own };
const SUBJECT = "🚨 [New Lead] Ahmed Khan - Knee Replacement Surgery (International)";

describe("website-form lead emails", () => {
  it("reads the subject: name, treatment and form tag", () => {
    expect(parseSubject(SUBJECT)).toEqual({ name: "Ahmed Khan", treatment: "Knee Replacement Surgery", tag: "International" });
    expect(parseSubject("[New Lead] suhmita - Cardiology & Cardiac Surgery Consultation ()")).toMatchObject({ name: "suhmita", treatment: "Cardiology & Cardiac Surgery Consultation" });
  });

  it("reads 'Label: value' lines", () => {
    const text = `New Patient Consultation Request
LWE Patient Care - Medical Tourism

Name: Ahmed Khan
Email: ahmed.khan@example.com
Phone: +971 50 123 4567
Country: United Arab Emirates
Treatment: Knee Replacement Surgery
Message: Both knees hurt for 2 years.
I have MRI reports.

Sent from LWE website`;
    expect(parseFormLeadEmail({ ...base, subject: SUBJECT, text })).toMatchObject({
      fullName: "Ahmed Khan",
      email: "ahmed.khan@example.com",
      phone: "+971501234567",
      country: "United Arab Emirates",
      enquiry: "Treatment: Knee Replacement Surgery\nBoth knees hurt for 2 years.\nI have MRI reports.",
      externalRef: "email:<abc123@mail.gmail.com>",
    });
  });

  it("reads HTML tables converted to 'label<TAB>value' and label/value on separate lines", () => {
    const tab = parseFormLeadEmail({ ...base, subject: SUBJECT, text: "Full Name\tFatima Noor\nMobile Number\t+880 1711-223344\nNationality\tBangladesh\nSpeciality\tCardiology\n" });
    expect(tab).toMatchObject({ fullName: "Fatima Noor", phone: "+8801711223344", country: "Bangladesh", enquiry: "Treatment: Cardiology" });
    const lines = parseFormLeadEmail({ ...base, subject: SUBJECT, text: "Patient Name\nJohn Doe\nWhatsApp\n+234 803 000 1111\nCountry\nNigeria" });
    expect(lines).toMatchObject({ fullName: "John Doe", phone: "+2348030001111", country: "Nigeria" });
  });

  it("falls back to the subject and never takes the inbox's own address as the patient's", () => {
    const l = parseFormLeadEmail({ ...base, subject: SUBJECT, text: `From: ${own}\nTo: ${own}\nPhone: 9876543210` });
    expect(l).toMatchObject({ fullName: "Ahmed Khan", phone: "9876543210", enquiry: "Treatment: Knee Replacement Surgery" });
    expect(l?.email).toBeUndefined();
    // Reply-To often carries the patient's email.
    expect(parseFormLeadEmail({ ...base, subject: SUBJECT, text: "", replyTo: "patient@example.org" })?.email).toBe("patient@example.org");
  });

  it("ignores ordinary emails", () => {
    expect(parseFormLeadEmail({ ...base, subject: "Your Google Account was recovered", text: "Name: x" })).toBeNull();
    expect(parseFormLeadEmail({ ...base, subject: "PREINTIMATION _ ARRIVAL INTIMATION", text: "Name: Shahnaz" })).toBeNull();
  });
});

describe("importing a website-form email", async () => {
  const { prisma } = await import("../src/config/prisma.js");
  const { importFormLeadEmail } = await import("../src/services/integration.service.js");

  it("creates one WEBSITE lead per email, even when the email is read again", async () => {
    const id = `<form-${Math.random().toString(36).slice(2)}@mail.gmail.com>`;
    const phone = `+97150${Math.floor(1e6 + Math.random() * 8e6)}`;
    const l = parseFormLeadEmail({ messageId: id, ownAddress: own, subject: "🚨 [New Lead] Mariam Test - CAR-T Cell Therapy (International)", text: `Name: Mariam Test\nPhone: ${phone}\nCountry: Oman\nMessage: Need cost estimate` })!;
    expect(await importFormLeadEmail(l)).toBe(true);
    expect(await importFormLeadEmail(l)).toBe(false);
    const leads = await prisma.lead.findMany({ where: { externalRef: `email:${id}` }, include: { patient: true } });
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ channel: "WEBSITE", status: "NEW_LEAD", enquiry: "Treatment: CAR-T Cell Therapy\nNeed cost estimate" });
    expect(leads[0].patient).toMatchObject({ fullName: "Mariam Test", phone, country: "Oman" });
    expect(leads[0].notes).toContain("Received by email from the website form");
  });
});
