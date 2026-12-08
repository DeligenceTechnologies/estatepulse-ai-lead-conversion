-- Custom email (IMAP/SMTP) mailboxes, connected directly rather than through Nango.
--
-- Additive only: one nullable column and one enum value. No existing row,
-- default or constraint changes. The enum value is added outside any statement
-- that uses it (Postgres refuses a value added by ALTER TYPE in the same transaction).

-- Sealed login of a direct connection (SecretBox, AES-256-GCM). Null for Nango connections.
ALTER TABLE "integration_connections" ADD COLUMN IF NOT EXISTS "credentials" TEXT;

-- Leads imported from an IMAP folder: lead_sources.provider = 'CUSTOM_EMAIL'.
ALTER TYPE "lead_source_provider" ADD VALUE IF NOT EXISTS 'CUSTOM_EMAIL';
