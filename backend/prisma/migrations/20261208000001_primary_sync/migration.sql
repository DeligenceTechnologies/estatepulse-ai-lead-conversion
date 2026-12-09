-- Primary sync: one connected app per organization holds a copy of its approved leads.
--
-- Additive only: new columns with defaults and one partial unique index. No
-- existing row is rewritten. Per-source two-way sync ends in the code, not
-- here: write_back_enabled keeps its value so the owners who had it on can be
-- told once, and the code clears it when they pick a primary app.

ALTER TABLE "integration_connections" ADD COLUMN IF NOT EXISTS "primary_sync" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "integration_connections" ADD COLUMN IF NOT EXISTS "primary_since" TIMESTAMPTZ(6);
-- Where the copy lives (Airtable base and table, HubSpot property names and list,
-- Follow Up Boss custom field names) and which lead fields it carries. Never a credential.
ALTER TABLE "integration_connections" ADD COLUMN IF NOT EXISTS "primary_target" JSONB;
ALTER TABLE "integration_connections" ADD COLUMN IF NOT EXISTS "primary_error" VARCHAR(500);
ALTER TABLE "integration_connections" ADD COLUMN IF NOT EXISTS "primary_error_at" TIMESTAMPTZ(6);

-- At most one primary app per organization. Enforced here, not only in the
-- code, so two owners switching at the same moment cannot both win.
CREATE UNIQUE INDEX IF NOT EXISTS "integration_connections_one_primary"
  ON "integration_connections" ("organization_id")
  WHERE "primary_sync" = true;
