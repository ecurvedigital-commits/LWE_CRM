-- New leads are answered automatically by default.
ALTER TABLE "AiSettings" ALTER COLUMN "defaultLeadAiMode" SET DEFAULT 'AUTO';
UPDATE "AiSettings" SET "defaultLeadAiMode" = 'AUTO' WHERE "defaultLeadAiMode" = 'DRAFT';

-- Open leads stop waiting for approval. Leads turned OFF, and closed or finished leads, are left alone. Dormant and Dead leads are included: a reply reopens them.
UPDATE "Lead" SET "aiMode" = 'AUTO'
WHERE "aiMode" = 'DRAFT' AND "deletedAt" IS NULL
  AND "status" NOT IN ('DROPPED', 'INVALID', 'TREATMENT_DONE', 'OPTED_OUT');

-- Unreadable WhatsApp messages stored earlier say what happened, like new ones.
UPDATE "Message" SET "body" = '[Unsupported message: WhatsApp did not share its content. Open WhatsApp on the phone to see it.]'
WHERE "body" = '[unsupported message]';
UPDATE "Conversation" SET "lastMessagePreview" = '[Unsupported message: WhatsApp did not share its content. Open WhatsApp on the phone to see it.]'
WHERE "lastMessagePreview" = '[unsupported message]';
