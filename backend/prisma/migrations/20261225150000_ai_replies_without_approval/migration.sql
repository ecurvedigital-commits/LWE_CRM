-- The AI sends every reply itself: there is no approval step any more. Leads turned OFF stay off.
ALTER TABLE "Lead" ALTER COLUMN "aiMode" SET DEFAULT 'AUTO';
UPDATE "Lead" SET "aiMode" = 'AUTO' WHERE "aiMode" = 'DRAFT';
UPDATE "AiSettings" SET "defaultLeadAiMode" = 'AUTO' WHERE "defaultLeadAiMode" = 'DRAFT';

-- Old replies still waiting are closed, not sent: they may no longer fit the conversation.
UPDATE "AiDraft" SET "status" = 'SKIPPED', "error" = 'Not sent: it was waiting for approval when approvals were removed'
WHERE "status" = 'PENDING';
