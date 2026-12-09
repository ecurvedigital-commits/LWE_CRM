// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseDelimited, toImportRows } from "./ImportLeadsModal";

describe("CSV lead import parsing", () => {
  it("reads a Meta Leads Center export (tabs, l:/p: prefixes, platform, custom questions)", () => {
    const text = "id\tcreated_time\tcampaign_name\tplatform\tfull_name\temail\tphone_number\twhich_treatment?\n"
      + "l:1234567890123\t2026-10-02T10:00:00+0530\tKnee Ads\tig\tAsha \"A\" Rao\tasha@example.com\tp:+258841234567\tKnee replacement\n";
    const [row] = toImportRows(parseDelimited(text), "FACEBOOK");
    expect(row).toMatchObject({
      externalId: "l:1234567890123", fullName: 'Asha "A" Rao', email: "asha@example.com", phone: "+258841234567",
      campaignName: "Knee Ads", channel: "INSTAGRAM", createdAt: "2026-10-02T10:00:00+0530", enquiry: "which treatment?: Knee replacement",
    });
  });

  it("reads a comma spreadsheet with quoted commas and first/last names", () => {
    const text = 'First Name,Last Name,Phone,Country,Notes\r\nJohn,Doe,"+251 911 000 000",Ethiopia,"Cardiac, urgent"\r\n';
    const [row] = toImportRows(parseDelimited(text), "WHATSAPP");
    expect(row).toMatchObject({ fullName: "John Doe", phone: "+251 911 000 000", country: "Ethiopia", channel: "WHATSAPP", enquiry: "Notes: Cardiac, urgent" });
  });
});
