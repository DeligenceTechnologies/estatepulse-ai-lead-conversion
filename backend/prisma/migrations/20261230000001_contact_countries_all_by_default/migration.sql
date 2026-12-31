-- Countries the AI contacts: an empty list now means every country, and it is what an
-- organization starts with. Its own Telnyx account already decides which countries it can
-- reach; an office that wants a tighter lock picks its countries on Call Assistant > Outreach.
ALTER TABLE "org_settings" ALTER COLUMN "contact_countries" SET DEFAULT ARRAY[]::VARCHAR(2)[];

-- Offices still on the old starting list (US and Canada, in the order it was written) never
-- picked their own: they move to every country too. A list an office changed is left as it is.
UPDATE "org_settings" SET "contact_countries" = ARRAY[]::VARCHAR(2)[] WHERE "contact_countries" = ARRAY['US', 'CA']::VARCHAR(2)[];
