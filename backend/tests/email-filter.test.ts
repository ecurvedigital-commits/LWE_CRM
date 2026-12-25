import { describe, expect, it } from "vitest";
import { automatedReason, isAutomatedAddress } from "../src/integrations/email-filter.js";

describe("automated email filter", () => {
  it("drops platform notifications and no-reply senders", () => {
    expect(isAutomatedAddress("no-reply@accounts.google.com")).toBe(true);
    expect(isAutomatedAddress("noreply@medijourn.com")).toBe(true);
    expect(isAutomatedAddress("requests05@medijourn.com")).toBe(true);
    expect(isAutomatedAddress("mailer-daemon@googlemail.com")).toBe(true);
    expect(isAutomatedAddress("notification@facebookmail.com")).toBe(true);
    expect(automatedReason({ fromEmail: "x@hospital.in", subject: "Welcome to Apollo's World of Care!" })).toBe("automated subject");
    expect(automatedReason({ fromEmail: "x@hospital.in", subject: "Hi", header: (n) => (n === "list-unsubscribe" ? "<mailto:u@x>" : undefined) })).toBe("mailing list");
    expect(automatedReason({ fromEmail: "x@shop.in", subject: "Hi", labels: ["INBOX", "CATEGORY_PROMOTIONS"] })).toBe("Gmail category");
    expect(automatedReason({ fromEmail: "desk@partner.com", subject: "Case update", body: "Your case is ready.\nThis is a system generated email." })).toBe("automated content");
  });

  it("keeps genuine mail whatever its wording or Gmail tab", () => {
    for (const subject of ["Monthly dialysis cost", "Offer for surgery package", "Invoice from my last hospital", "Payment receipt attached"]) {
      expect(automatedReason({ fromEmail: "amina@gmail.com", fromName: "Amina", subject, labels: ["INBOX", "CATEGORY_PROMOTIONS"] })).toBeNull();
    }
    expect(automatedReason({ fromEmail: "hello@clinic-ng.com", fromName: "Support Team", subject: "Patient referral", labels: ["CATEGORY_UPDATES"] })).toBeNull();
    expect(automatedReason({ fromEmail: "desk@hospital.in", subject: "Invoice for patient", header: (n) => (n === "in-reply-to" ? "<x@y>" : undefined) })).toBeNull();
    // An out-of-office reply is still automated, even from a personal mailbox.
    expect(automatedReason({ fromEmail: "amina@gmail.com", subject: "Away", header: (n) => (n === "auto-submitted" ? "auto-replied" : undefined) })).toBe("auto-submitted");
  });

  it("keeps patients writing from personal mailboxes", () => {
    expect(automatedReason({ fromEmail: "news.rahul@gmail.com", fromName: "Rahul", subject: "Knee replacement cost", body: "Please share the cost." })).toBeNull();
    expect(automatedReason({ fromEmail: "ahmed.k@yahoo.com", fromName: "Ahmed", subject: "Re: Your enquiry with LWE", body: "Thanks!\n\nOn Mon, someone wrote:\n> please do not reply" })).toBeNull();
    expect(automatedReason({ fromEmail: "dr.ali@clinic-ng.com", fromName: "Dr Ali", subject: "Patient referral", body: "Sending a patient for cardiac surgery." })).toBeNull();
  });
});
