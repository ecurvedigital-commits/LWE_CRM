-- Old CRM reports to staff were sent from the connected mailbox and came back through the email import.
-- admin@lwecrm.com is only a login name (the domain does not exist), so no person ever wrote from it.
-- Removes those threads and nothing else: never one with a lead, and otherwise only threads made up entirely of reports.
DELETE FROM "Conversation" c
WHERE c."channel" = 'GMAIL' AND c."leadId" IS NULL
  AND (
    lower(c."contactHandle") = 'admin@lwecrm.com'
    OR (
      EXISTS (SELECT 1 FROM "Message" m WHERE m."conversationId" = c."id")
      AND NOT EXISTS (
        SELECT 1 FROM "Message" m WHERE m."conversationId" = c."id"
          AND NOT (m."direction" = 'OUTBOUND' AND (m."body" LIKE 'Good morning _ today at LWE%' OR m."body" LIKE 'End of day _ LWE summary%'))
      )
    )
  );
