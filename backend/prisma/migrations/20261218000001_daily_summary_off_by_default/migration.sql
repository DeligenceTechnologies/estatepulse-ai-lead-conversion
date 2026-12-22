-- The daily summary email is off until an owner turns it on in Settings > General.
-- Only new organizations get the new default; offices that already have settings keep their choice.
ALTER TABLE "org_settings" ALTER COLUMN "daily_summary_enabled" SET DEFAULT false;
