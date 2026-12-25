import { afterEach, describe, expect, it, vi } from "vitest";
import { emailAttachment, parseEmailSource, textToEmailHtml } from "../src/integrations/email-content.js";
import { gmailAdapter } from "../src/integrations/gmail.js";

afterEach(() => vi.unstubAllGlobals());

const RAW = Buffer.from([
  "From: Medurism <team@example.com>", "To: LWE <care@example.org>", "Cc: a@example.com", "Subject: Arrival", "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="M"', "", "--M", 'Content-Type: multipart/related; boundary="R"', "",
  "--R", "Content-Type: text/html; charset=utf-8", "", '<p>Dear <b>Team</b></p><img src="cid:logo1">',
  "--R", "Content-Type: image/png", "Content-ID: <logo1>", "Content-Disposition: inline", "Content-Transfer-Encoding: base64", "", "iVBORw0KGgo=", "--R--",
  "--M", 'Content-Type: application/pdf; name="passport.pdf"', 'Content-Disposition: attachment; filename="passport.pdf"', "Content-Transfer-Encoding: base64", "", "JVBERi0=", "--M--", "",
].join("\r\n"));

describe("email content", () => {
  it("keeps the original design, embeds its pictures and lists only real attachments", async () => {
    const e = await parseEmailSource(RAW);
    expect(e.html).toContain("<b>Team</b>");
    expect(e.html).toContain('src="data:image/png;base64,');
    expect(e).toMatchObject({ subject: "Arrival", from: { name: "Medurism", address: "team@example.com" }, to: [{ name: "LWE", address: "care@example.org" }], cc: [{ address: "a@example.com" }] });
    expect(e.attachments).toEqual([{ name: "passport.pdf", mimeType: "application/pdf", size: 5 }]);
    expect((await emailAttachment(RAW, 0))?.bytes.toString()).toBe("%PDF-");
    expect(await emailAttachment(RAW, 4)).toBeNull();
  });

  it("formats typed text and escapes HTML", () => {
    const html = textToEmailHtml("*Dear Sir,*\n<script>x</script> https://a.com/?a=1&b=2.");
    expect(html).toContain("<b>Dear Sir,</b><br>&lt;script&gt;x&lt;/script&gt; <a href=\"https://a.com/?a=1&amp;b=2\">");
  });

  it("sends Gmail replies in the thread with text and HTML", async () => {
    const fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify(
      url.includes("oauth2") ? { access_token: "t" } : url.includes("/threads/") ? { messages: [{ payload: { headers: [{ name: "Message-ID", value: "<last@example.com>" }] } }] } : { id: "sent1" },
    ), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await gmailAdapter.send!({ clientId: "a", clientSecret: "b", refreshToken: "c" }, { threadId: "abc", contactHandle: "p@example.com", subject: "Arrivée" }, "Hello *Ravi*");
    expect(r.externalId).toBe("sent1");
    const body = JSON.parse(String((fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit])[1].body));
    expect(body.threadId).toBe("abc");
    const raw = Buffer.from(body.raw, "base64url");
    expect(raw.toString()).toMatch(/In-Reply-To: <last@example.com>/);
    const sent = await parseEmailSource(raw);
    expect(sent).toMatchObject({ subject: "Re: Arrivée", to: [{ address: "p@example.com" }] });
    expect(sent.html).toContain("<b>Ravi</b>");
  });
});
