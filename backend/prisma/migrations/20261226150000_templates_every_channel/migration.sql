-- Templates translated by the AI remember which template (and version) they came from.
ALTER TABLE "MessageTemplate" ADD COLUMN "translatedFromId" TEXT;
ALTER TABLE "MessageTemplate" ADD COLUMN "translatedFromVersion" INTEGER;
CREATE INDEX "MessageTemplate_translatedFromId_idx" ON "MessageTemplate"("translatedFromId");

-- No longer used: the "our team is offline" reply (patients get a real reply at any hour) and birthday wishes.
UPDATE "Job" SET "status" = 'CANCELLED', "cancelReason" = 'Birthday wishes were removed'
WHERE "status" = 'QUEUED' AND "type" = 'auto.wish' AND "payload"->>'wish' = 'wish_birthday';
DELETE FROM "MessageTemplate" WHERE "automationKey" IN ('off_hours_reply', 'wish_birthday');
DELETE FROM "AutomationRule" WHERE "key" = 'wish_birthday' AND "isSystem" = true;
