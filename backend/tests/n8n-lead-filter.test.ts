import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkLead } from "../../integrations/n8n/lead-filter.js";

const NOW = Date.parse("2026-12-24T10:00:00Z");
const human = { formStartedAt: NOW - 30_000 };

describe("n8n genuine-lead filter", () => {
  it("lets real patient enquiries through, in any language and with short messages", () => {
    for (const body of [
      { name: "Ravi Kumar", phone: "+91 98765 43211", message: "Need knee replacement cost" },
      { "your-name": "Amina Yusuf", "your-email": "amina.yusuf@gmail.com", "your-message": "My father needs heart bypass surgery. What is the process?" },
      { first_name: "Олег", last_name: "Иванов", whatsapp: "+7 912 345 6789", message: "Лечение рака" },
      { fullName: "محمد علي", email: "m.ali@yahoo.com", treatment: "IVF" },
      { name: "Sara", phone: "+880 1711-234567" },
    ]) {
      const r = checkLead({ ...body, ...human }, NOW);
      expect(r.reasons, JSON.stringify(body)).toEqual([]);
      expect(r.genuine).toBe(true);
      expect(r.lead.notes).toContain("Checked by n8n");
    }
  });

  it("maps common form field names to the CRM's website payload", () => {
    const r = checkLead({ "your-name": "Amina", "your-email": "AMINA@Gmail.com", mobile: "+234 803 123 4567", service: "Oncology", comments: "Report attached", utm_campaign: "nigeria-q1", page_url: "https://lwe.example/oncology" }, NOW);
    expect(r.lead).toMatchObject({ fullName: "Amina", email: "amina@gmail.com", phone: "+234 803 123 4567", treatment: "Oncology", message: "Report attached", utmCampaign: "nigeria-q1", pageUrl: "https://lwe.example/oncology" });
  });

  it("rejects bots: hidden field filled, or form sent too fast", () => {
    expect(checkLead({ name: "Ravi", phone: "+919876543211", _gotcha: "x" }, NOW).genuine).toBe(false);
    expect(checkLead({ name: "Ravi", phone: "+919876543211", formStartedAt: NOW - 800 }, NOW).genuine).toBe(false);
  });

  it("rejects leads with no way to contact them, fake numbers and throw-away email", () => {
    expect(checkLead({ name: "Ravi", message: "hello" }, NOW).reasons).toContain("no valid phone number or email address");
    expect(checkLead({ name: "Ravi", phone: "9999999999" }, NOW).genuine).toBe(false);
    expect(checkLead({ name: "Ravi", phone: "1234567890" }, NOW).genuine).toBe(false);
    expect(checkLead({ name: "Ravi", email: "x@mailinator.com" }, NOW).reasons).toContain("email is a throw-away address");
  });

  it("keeps a lead with one bad detail when the other one is valid, and notes it", () => {
    const r = checkLead({ name: "Ravi", phone: "12345", email: "ravi@gmail.com" }, NOW);
    expect(r.genuine).toBe(true);
    expect(r.lead.phone).toBeUndefined();
    expect(r.lead.notes).toMatch(/phone number has the wrong length/);
  });

  it("rejects test entries and marketing spam", () => {
    expect(checkLead({ name: "test", phone: "+919876543211" }, NOW).genuine).toBe(false);
    expect(checkLead({ name: "Ravi", phone: "+919876543211", message: "Test" }, NOW).genuine).toBe(false);
    expect(checkLead({ name: "John", email: "john@seo-agency.com", message: "We offer SEO and backlinks to rank your website on Google" }, NOW).genuine).toBe(false);
    expect(checkLead({ name: "Mark", email: "mark@gmail.com", message: "see http://a.com and http://b.com" }, NOW).genuine).toBe(false);
  });

  it("allows one link, e.g. a patient sharing a report link", () => {
    expect(checkLead({ name: "Ravi", phone: "+919876543211", message: "My MRI report: https://drive.google.com/file/abc" }, NOW).genuine).toBe(true);
  });

  it("gives the same id to the same submission sent twice on one day, so the CRM keeps one lead", () => {
    const a = checkLead({ name: "Ravi", phone: "+91 98765 43211", message: "Knee" }, NOW);
    const b = checkLead({ name: "Ravi K", phone: "+919876543211", message: "knee" }, NOW + 3_600_000);
    const nextDay = checkLead({ name: "Ravi", phone: "+919876543211", message: "Knee" }, NOW + 86_400_000);
    expect(a.lead.externalId).toBe(b.lead.externalId);
    expect(nextDay.lead.externalId).not.toBe(a.lead.externalId);
    expect(checkLead({ name: "Ravi", phone: "+919876543211", submissionId: "777" }, NOW).lead.externalId).toBe("form-777");
  });

  it("the n8n workflow file contains the current filter code", () => {
    const wf = JSON.parse(readFileSync(new URL("../../integrations/n8n/lwe-genuine-leads.workflow.json", import.meta.url), "utf8"));
    const code: string = wf.nodes.find((n: { name: string }) => n.name === "Check lead").parameters.jsCode;
    const source = readFileSync(new URL("../../integrations/n8n/lead-filter.js", import.meta.url), "utf8").replace(/\r\n/g, "\n").replace(/^export /gm, "");
    expect(code.startsWith(source), "run: node integrations/n8n/build-workflow.mjs").toBe(true);
  });
});
