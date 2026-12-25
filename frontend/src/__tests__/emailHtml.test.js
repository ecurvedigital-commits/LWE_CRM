import { describe, expect, it } from "vitest";
import { prepareEmail } from "../utils/emailHtml";

describe("email display", () => {
  it("removes anything active and opens links in a new tab", () => {
    const { srcDoc } = prepareEmail('<p onclick="x()">Hi</p><script>bad()</script><a href="javascript:bad()">a</a><a href="https://a.com">b</a><iframe src="https://e.com"></iframe>', false);
    expect(srcDoc).not.toMatch(/bad\(\)|onclick|<iframe/);
    expect(srcDoc).toContain('target="_blank"');
  });
  it("folds the earlier email, but shows a message that is only a forward", () => {
    const html = '<div>Noted</div><div class="gmail_quote">On Thu wrote: old</div>';
    expect(prepareEmail(html, false)).toMatchObject({ hasQuoted: true });
    expect(prepareEmail(html, false).srcDoc).not.toContain("old");
    expect(prepareEmail(html, true).srcDoc).toContain("old");
    expect(prepareEmail('<div class="gmail_quote">Forwarded</div>', false)).toMatchObject({ hasQuoted: false });
    expect(prepareEmail('<p>Ok</p><div id="divRplyFwdMsg">From</div><div>older</div>', false).srcDoc).not.toContain("older");
  });
});
