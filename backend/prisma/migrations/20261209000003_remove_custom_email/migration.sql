-- The custom email (IMAP/SMTP) integration is removed: the app sends its own mail through AWS SES only,
-- and the assistant's mailbox is Gmail (through Nango).
--
-- Accounts connected that way are closed like a disconnect: the connection is marked disconnected and
-- its lead source archived. Leads already imported from them stay. The sealed logins are deleted with
-- the column. The lead_source_provider value CUSTOM_EMAIL stays for those archived sources.

UPDATE "lead_sources"
SET "is_active" = false, "archived_at" = COALESCE("archived_at", now())
WHERE "id" IN (
  SELECT "lead_source_id" FROM "integration_connections"
  WHERE "provider" = 'custom-email' AND "lead_source_id" IS NOT NULL
);

UPDATE "integration_connections"
SET "status" = 'disconnected', "disconnected_at" = COALESCE("disconnected_at", now()), "primary_sync" = false
WHERE "provider" = 'custom-email' AND "status" <> 'disconnected';

ALTER TABLE "integration_connections" DROP COLUMN IF EXISTS "credentials";
