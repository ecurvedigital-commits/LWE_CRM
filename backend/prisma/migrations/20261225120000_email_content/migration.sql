-- The original email (HTML, sender, recipients), loaded from the mailbox when it is first opened.
ALTER TABLE "Message" ADD COLUMN "email" JSONB;
