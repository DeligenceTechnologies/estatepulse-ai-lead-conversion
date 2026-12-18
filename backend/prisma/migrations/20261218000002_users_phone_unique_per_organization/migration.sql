-- One phone number, one member, in each organization.
--
-- Safe on any existing data; nothing here can make the migration fail:
--   1. Blank phones become NULL (NULLs never clash in a unique index: "no phone" may repeat).
--   2. International numbers lose their spaces, dashes, dots and brackets, so "+1 512-555-0100" and
--      "+15125550100" are one value. The app stores E.164 from now on; this brings older rows in line.
--   3. Where one organization still has the same number twice, the member added first keeps it and the
--      others are left without a phone. Live transfers skip a member with no phone, and the Team form asks
--      for one the next time that member is edited, so nobody is rung on a number that is not theirs.

UPDATE "users" SET "phone" = NULL WHERE "phone" IS NOT NULL AND btrim("phone") = '';

UPDATE "users"
SET "phone" = regexp_replace(btrim("phone"), '[[:space:]().-]', '', 'g')
WHERE "phone" IS NOT NULL AND btrim("phone") LIKE '+%';

DO $$
DECLARE
  cleared integer;
BEGIN
  WITH ranked AS (
    SELECT "id",
           row_number() OVER (PARTITION BY "organization_id", "phone" ORDER BY "created_at", "id") AS position
    FROM "users"
    WHERE "phone" IS NOT NULL
  )
  UPDATE "users" u
  SET "phone" = NULL
  FROM ranked r
  WHERE u."id" = r."id" AND r.position > 1;
  GET DIAGNOSTICS cleared = ROW_COUNT;
  IF cleared > 0 THEN
    RAISE NOTICE 'users_phone_unique: cleared a duplicate phone on % member(s); the first member added keeps each number.', cleared;
  END IF;
END $$;

CREATE UNIQUE INDEX "users_organization_id_phone_key" ON "users"("organization_id", "phone");
