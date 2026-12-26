import nodemailer from "nodemailer";
import { describe, expect, it } from "vitest";
import { emailBlocksFor, formatEmailText, preheader, renderBrandedEmail } from "../src/integrations/branded-email.js";
import { parseEmailSource } from "../src/integrations/email-content.js";
import { BRAND_LOGO_NAME } from "../src/integrations/types.js";

const brand = { name: "Test Care", phone: "+91 11 2345 6789", whatsapp: "+91 98 7654 3210", email: "care@example.com", website: "care.example.com", address: "1 Test Road", hours: "Mon–Sat, 9–7" };
const render = (extra = {}) => renderBrandedEmail({ text: "Hello Ravi", brand, ...extra });

describe("branded email", () => {
  it("escapes HTML in every field", () => {
    const x = `<script>alert("1")</script>&'`;
    const html = render({ text: x, subject: x, badge: x, heading: x, highlights: [{ label: x, value: x }], attachmentNote: x, footerNote: x, brand: { ...brand, name: x, address: x } });
    expect(html.toLowerCase()).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;alert(&quot;1&quot;)&lt;/script&gt;&amp;&#39;");
  });

  it("makes links without trailing punctuation, and bold text", () => {
    const html = formatEmailText('See https://a.com/x?a=1&b=2). Or www.b.com, or me@c.com. **Total** and *paid* 2*3*4 https://e.com/"onclick="x');
    expect(html).toContain('href="https://a.com/x?a=1&amp;b=2"');
    expect(html).toContain('href="https://www.b.com/"');
    expect(html).toContain('href="mailto:me@c.com"');
    expect(html).toContain("<strong>Total</strong> and <strong>paid</strong> 2*3*4");
    expect(html).not.toContain('"onclick=');
  });

  it("turns bullet lines into table rows and keeps paragraphs", () => {
    const html = formatEmailText("Send:\n- passport\n• reports\n* photo\n\nThanks\nTeam");
    expect(html.match(/&bull;/g)).toHaveLength(3);
    expect(html).toContain("Thanks<br>Team</p>");
  });

  it("shows the extras, and never a button for an unsafe link", () => {
    const html = render({ badge: "Receipt", heading: "Payment received", highlights: [{ label: "Amount", value: "INR 5,000", accent: true }, { label: "Empty", value: " " }], cta: { label: "View", url: "https://x.com/p" }, attachmentNote: "Attached: r.pdf", footerNote: "Prepared by Asha" });
    for (const t of ["RECEIPT", "Payment received", "INR 5,000", 'href="https://x.com/p"', "Attached: r.pdf", "Prepared by Asha", "https://wa.me/919876543210", "tel:+911123456789", "mailto:care@example.com", "https://care.example.com/", "1 Test Road", "Mon–Sat, 9–7"]) expect(html).toContain(t);
    expect(html).not.toContain("Empty");
    for (const url of ["javascript:alert(1)", "/p/plan", "data:text/html,x"]) expect(render({ cta: { label: "Click me", url } })).not.toContain("Click me");
  });

  it("uses an inline or https logo, else drawn initials", () => {
    expect(render({ logo: { cid: "logo@x", width: 200, height: 100 } })).toContain('<img src="cid:logo@x"');
    expect(render({ logo: { url: "https://x.com/logo.png" } })).toContain('<img src="https://x.com/logo.png"');
    for (const url of ["/img/logo.png", "http://x.com/logo.png", ""]) {
      const html = render({ logo: { url } });
      expect(html).not.toContain("<img");
      expect(html).toContain(">TC<");
    }
  });

  it("has a light layout for replies", () => {
    const html = render({ compact: true, badge: "Follow-up", logo: { cid: "logo@x", width: 80, height: 80 } });
    expect(html).toContain('height="34"');
    expect(html).toContain("WhatsApp");
    expect(html).not.toContain("FOLLOW-UP");
    expect(html).not.toContain("1 Test Road");
    expect(html.length).toBeLessThan(render().length);
  });

  it("keeps the inbox preview short", () => {
    expect(preheader(`**Hi**\n${"word ".repeat(60)}`)).toMatch(/^Hi word.{100,}…$/);
    expect(preheader("x".repeat(300))).toHaveLength(140);
  });

  it("maps template keys to badge, summary and button", () => {
    expect(emailBlocksFor("payment_receipt", { currency: "INR", amount: "5,000", receiptNo: "R-1", balance: "0" }, { leadCode: "LD-1" })).toEqual({
      badge: "Receipt", heading: "Payment received",
      highlights: [{ label: "Enquiry no.", value: "LD-1" }, { label: "Receipt no.", value: "R-1" }, { label: "Amount", value: "INR 5,000", accent: true }, { label: "Balance", value: "INR 0", accent: false }],
    });
    expect(emailBlocksFor("feedback_request", { feedbackLink: "https://x.com/f" }, { english: false })).toEqual({ badge: "Feedback", cta: { label: "Give your feedback", url: "https://x.com/f" } });
    expect(emailBlocksFor("pre_visit_t3", { hospital: "the hospital", coordinatorPhone: "this number" })).toEqual({ badge: "Visit", heading: "Your hospital visit" });
    expect(emailBlocksFor("something_new")).toEqual({});
  });

  it("does not list our logo as an attachment when the email is read back", async () => {
    const { message } = await nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail({
      from: "a@example.com", to: "b@example.com", subject: "S", text: "Hello", html: render({ logo: { cid: "logo@x" } }),
      attachments: [{ filename: "report.pdf", content: Buffer.from("x") }, { filename: BRAND_LOGO_NAME, content: Buffer.from("png"), cid: "logo@x", contentType: "image/png", contentDisposition: "inline" }],
    });
    const mail = await parseEmailSource(message as Buffer);
    expect(mail.attachments.map((a) => a.name)).toEqual(["report.pdf"]);
    expect(mail.html).toContain("data:image/png;base64");
    expect((message as Buffer).toString()).toContain("text/plain");
  });
});
