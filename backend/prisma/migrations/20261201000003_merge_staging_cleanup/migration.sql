-- After merging master-staging: integrations run through Nango, so the old
-- BoldTrail, Jotform and CRM-outbox pieces from master-staging are removed again.
-- Idempotent, so it is safe whichever order the earlier migrations ran in.

-- CRM outbox (old CRM write-back; Nango two-way sync replaces it).
DROP TABLE IF EXISTS "crm_outbox";
DROP TYPE IF EXISTS "crm_outbox_kind";
DROP TYPE IF EXISTS "crm_outbox_status";

-- BoldTrail connection indexes.
DROP INDEX IF EXISTS "integrations_one_live_boldtrail";
DROP INDEX IF EXISTS "integrations_boldtrail_account_live";

-- integration_provider back to telnyx only: on a database where
-- remove_integrations ran before master-staging's provider migrations, those
-- added 'boldtrail' and 'jotform' again.
DELETE FROM "integrations" WHERE "provider"::text <> 'telnyx';
-- Partial indexes whose predicate names the enum block the type swap: dropped, Telnyx's recreated after.
DROP INDEX IF EXISTS "integrations_one_live_google";
DROP INDEX IF EXISTS "integrations_one_live_hubspot";
DROP INDEX IF EXISTS "integrations_hubspot_account_live";
DROP INDEX IF EXISTS "integrations_airtable_account_live";
DROP INDEX IF EXISTS "integrations_one_active_telnyx";
DROP INDEX IF EXISTS "integrations_telnyx_number_active";
CREATE TYPE "integration_provider_new" AS ENUM ('telnyx');
ALTER TABLE "integrations" ALTER COLUMN "provider" TYPE "integration_provider_new" USING ("provider"::text::"integration_provider_new");
DROP TYPE "integration_provider";
ALTER TYPE "integration_provider_new" RENAME TO "integration_provider";
CREATE UNIQUE INDEX IF NOT EXISTS "integrations_one_active_telnyx"
  ON "integrations" ("organization_id")
  WHERE "provider" = 'telnyx' AND "status" = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS "integrations_telnyx_number_active"
  ON "integrations" ("phone_number")
  WHERE "provider" = 'telnyx' AND "status" = 'active' AND "phone_number" IS NOT NULL;
