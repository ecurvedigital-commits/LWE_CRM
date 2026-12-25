-- The inbox now shows every email thread whose lastInboundAt is set. Threads hidden until today (automated mail
-- unlinked from its lead) stay hidden; importing old emails again marks the genuine ones.
UPDATE "Conversation" SET "lastInboundAt" = NULL
WHERE "channel" = 'GMAIL' AND "leadId" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "Message" m WHERE m."conversationId" = "Conversation"."id" AND m."direction" = 'OUTBOUND');
