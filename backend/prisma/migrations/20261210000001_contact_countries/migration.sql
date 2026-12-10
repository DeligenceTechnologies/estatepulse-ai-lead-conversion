-- The countries whose numbers an organization's AI calls and texts. Every
-- organization starts with the US and Canada; a number anywhere else is
-- refused until an admin adds its country.
ALTER TABLE "org_settings" ADD COLUMN "contact_countries" VARCHAR(2)[] NOT NULL DEFAULT ARRAY['US', 'CA']::VARCHAR(2)[];
