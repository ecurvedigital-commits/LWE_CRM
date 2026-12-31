import { describe, expect, it } from "vitest";
import { detectQueryTopic, GREETING_RULE, isPersonalGreeting, TOPIC_RULES, TOPIC_WELCOME } from "../src/services/automation/message-topic.js";
import { resolveMonthWindow } from "../src/services/automation/conditions.js";
import { TOUCHPOINT, TOUCHPOINT_CHANNELS, TOUCHPOINTS, touchpointBody } from "../src/services/automation/touchpoints.js";
import { monthlyReportHtml, monthlyReportText } from "../src/services/automation/workflows/monthly-report-email.js";
import { fixedParts } from "../src/services/template-language.service.js";
import { detectTextLanguage } from "../src/utils/language.js";

describe("personal greetings", () => {
  it.each(["Hi", "hii", "Hello", "helo", "hlo", "HEY!!", "Hi Amit", "Hello Priya ji", "Namaste Deepak bhai", "Namaskar", "Hey sir", "Hi Neha 👋", "Good morning", "Good evening Rahul sir", "Salam", "Assalam alaikum", "नमस्ते", "Hello, how are you?"])("%s is left for a person", (t) => expect(isPersonalGreeting(t)).toBe(true));
  it.each(["Hi Rahul, I need a Dubai visa", "Hello, Kashmir package price?", "Hi, call me", "Hello 2 people", "Hi price", "Namaste, mujhe ilaaj chahiye", "Hello knee pain", "Hi angioplasty", "visa", "Amit", "ok", "", null, "Hello Rahul Kumar Sharma Verma Gupta"])("%s is answered as usual", (t) => expect(isPersonalGreeting(t)).toBe(false));
});

describe("query topics", () => {
  it.each([
    ["Dubai tourist visa cost?", "visa"], ["VFS appointment help", "visa"], ["Flight from Dubai to Delhi on 5 May", "flight"], ["Train tickets to Chennai", "flight"],
    ["Hotel near the hospital for 3 nights", "hotel"], ["Need a cab from the airport", "cab"], ["Knee replacement package price", "treatment"], ["Which doctor is best for cancer?", "treatment"],
    ["What is the status of my refund?", "general"], ["Are you open on Sunday?", "general"], ["", "general"],
  ])("%s → %s", (text, topic) => expect(detectQueryTopic(text)).toBe(topic));

  it("asks only what the topic needs", () => {
    expect(TOUCHPOINT.get(TOPIC_WELCOME.visa)!.body).not.toMatch(/hotel|cab|departure|treatment|reports/i);
    for (const topic of ["visa", "flight", "hotel", "cab", "general"] as const) expect(TOUCHPOINT.get(TOPIC_WELCOME[topic])!.body, topic).not.toMatch(/medical report|which treatment/i);
  });
});

describe("month window", () => {
  const tz = "Asia/Kolkata";
  it("steps over a year end", () => {
    const w = resolveMonthWindow(new Date("2027-01-01T03:30:00Z"), tz); // 09:00 in India
    expect(w).toMatchObject({ key: "2026-12", label: "December 2026", startKey: "2026-12-01", endKey: "2026-12-31" });
    expect([w.from.toISOString(), w.to.toISOString()]).toEqual(["2026-11-30T18:30:00.000Z", "2026-12-31T18:30:00.000Z"]);
  });
  it("knows leap years", () => {
    expect(resolveMonthWindow(new Date("2028-03-10T00:00:00Z"), tz).endKey).toBe("2028-02-29");
    expect(resolveMonthWindow(new Date("2027-03-10T00:00:00Z"), tz).endKey).toBe("2027-02-28");
  });
  it("uses midnight of the time zone, not of the server", () => {
    expect(resolveMonthWindow(new Date("2026-12-31T18:29:00Z"), tz).key).toBe("2026-11");
    expect(resolveMonthWindow(new Date("2026-12-31T18:30:00Z"), tz).key).toBe("2026-12");
    expect(resolveMonthWindow(new Date("2026-12-31T18:30:00Z"), "UTC").key).toBe("2026-11");
  });
  it("takes an explicit month and rejects a wrong one", () => {
    expect(resolveMonthWindow(new Date(), tz, "2026-02")).toMatchObject({ key: "2026-02", endKey: "2026-02-28" });
    expect(() => resolveMonthWindow(new Date(), tz, "2026-13")).toThrow();
  });
});

describe("message templates", () => {
  const vars = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
  it("greets with Hello and uses the same placeholders on every channel", () => {
    for (const t of TOUCHPOINTS) for (const channel of TOUCHPOINT_CHANNELS) {
      const body = touchpointBody(t, channel);
      expect(body, `${t.key} ${channel}`).toMatch(/^Hello \{firstName\}/);
      expect(body).not.toMatch(/namas/i);
      expect(vars(body), `${t.key} ${channel}`).toEqual(vars(t.body));
    }
  });
  it("tells Claude the same greeting and topic rules", () => {
    expect(GREETING_RULE).toMatch(/"Hello" or "Hi"/);
    expect(TOPIC_RULES).toMatch(/Visa[^\n]*Do NOT ask about hotel, cab or departure city/);
  });
  it("sees a changed placeholder, link or number in a translation", () => {
    const text = "Hello {firstName}, see https://lwe.example/a1. Call within 24 hours.";
    expect(fixedParts("{firstName} जी, 24 घंटे: https://lwe.example/a1")).toEqual(fixedParts(text));
    for (const changed of [text.replace("firstName", "name"), text.replace("a1", "a2"), text.replace("24", "48"), text.replace("24", "२४")]) expect(fixedParts(changed)).not.toEqual(fixedParts(text));
  });
});

describe("language of a text", () => {
  it.each([
    ["I need details about knee surgery", "en"], ["Knee replacement ka kharcha kitna hoga?", "hi-latn"], ["mujhe visa chahiye", "hi-latn"], ["घुटने का ऑपरेशन", "hi"], ["আমার চিকিৎসা দরকার", "bn"],
    ["أريد علاج", "ar"], ["Мне нужна операция", "ru"], ["Hi", null], ["ok", null], ["Bonjour, je voudrais un devis", null], ["https://example.com/the/for", null],
  ])("%s → %s", (t, code) => expect(detectTextLanguage(t)).toBe(code));
});

describe("monthly report email", () => {
  it("escapes everything that comes from the database", () => {
    const evil = `<img src=x onerror="alert(1)">`;
    const report = {
      month: resolveMonthWindow(new Date(), "Asia/Kolkata", "2026-02"), title: "LWE CRM report – February 2026",
      kpis: [{ label: evil, value: evil, note: evil }], tables: [{ title: evil, note: evil, columns: [evil, "Leads"], rows: [[evil, "1"]], empty: "None" }],
    };
    const html = monthlyReportHtml(report, { brand: { name: evil } as never, appUrl: "https://crm.example.com" });
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
    expect(html).toContain("https://crm.example.com/reports");
    expect(monthlyReportText(report, "https://crm.example.com")).toContain("https://crm.example.com/reports");
  });
});
