import { describe, expect, it } from "vitest";
import { inlineTokens, splitQuoted } from "../utils/messageText";

describe("message formatting", () => {
  it("separates a reply from the wrapped, quoted email below it", () => {
    const parts = splitQuoted("Noted, thank you.\n\nOn Thu, 24 Dec 2026 at 10:00, Medurism\n<team@example.com> wrote:\n\n> *Dear Team ,*\n>\n> Please find attached\n>> older");
    expect(parts).toEqual([
      { quoted: false, text: "Noted, thank you." },
      { quoted: true, text: "On Thu, 24 Dec 2026 at 10:00, Medurism\n<team@example.com> wrote:\n\n*Dear Team ,*\n\nPlease find attached\nolder" },
    ]);
  });
  it("keeps answers written between quotes, and plain messages", () => {
    expect(splitQuoted("> Q1\nA1\n> Q2\nA2").map((p) => [p.quoted, p.text])).toEqual([[true, "Q1"], [false, "A1"], [true, "Q2"], [false, "A2"]]);
    expect(splitQuoted("Hi\n\nthere")).toEqual([{ quoted: false, text: "Hi\n\nthere" }]);
    expect(splitQuoted("Hi\n-----Original Message-----\nFrom: x")).toHaveLength(2);
  });
  it("finds bold text and links but not multiplication", () => {
    expect(inlineTokens("*Dear Team ,* see https://a.com/x.")).toEqual([
      { type: "bold", value: "Dear Team ," }, { type: "text", value: " see " }, { type: "link", value: "https://a.com/x" }, { type: "text", value: "." },
    ]);
    expect(inlineTokens("2*3*4 and * x *")).toEqual([{ type: "text", value: "2*3*4 and * x *" }]);
  });
});
