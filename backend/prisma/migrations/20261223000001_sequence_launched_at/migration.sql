-- When a sequence first went live: turned off afterwards it shows as paused, not as a draft,
-- even when no lead ever joined it.
ALTER TABLE "sequences" ADD COLUMN "launched_at" TIMESTAMPTZ(6);

-- Existing sequences: one live now, or one any lead ever joined, was launched. The real date is
-- not kept anywhere, so its creation time stands in.
UPDATE "sequences" s
SET "launched_at" = s."created_at"
WHERE s."status" = 'active'
   OR EXISTS (SELECT 1 FROM "sequence_enrollments" e WHERE e."sequence_id" = s."id");
