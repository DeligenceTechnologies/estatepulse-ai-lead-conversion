-- The homepage demo call's scenarios ("Buyer Lead Qualification", "Live Call Transfer to Agent"…): one row each,
-- with the call's greeting, context, questions and capabilities in `config`.
--
-- Additive: one new table, nothing else touched. The rows are not inserted here: the backend adds
-- its starting scenarios the first time it runs against an empty table (DemoScenarioService),
-- so the long prompt texts live in one place (backend/src/demo-call/demo-scenarios.ts).
CREATE TABLE IF NOT EXISTS "demo_scenarios" (
    "id" UUID NOT NULL,
    "slug" VARCHAR(60) NOT NULL,
    "label" VARCHAR(80) NOT NULL,
    "summary" VARCHAR(120) NOT NULL DEFAULT '',
    "description" VARCHAR(400) NOT NULL,
    "example" VARCHAR(300) NOT NULL,
    "icon" VARCHAR(40) NOT NULL DEFAULT 'phone',
    "config" JSONB NOT NULL DEFAULT '{}',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "demo_scenarios_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "demo_scenarios_slug_key" ON "demo_scenarios"("slug");
CREATE INDEX IF NOT EXISTS "demo_scenarios_enabled_sort_order_idx" ON "demo_scenarios"("enabled", "sort_order");
