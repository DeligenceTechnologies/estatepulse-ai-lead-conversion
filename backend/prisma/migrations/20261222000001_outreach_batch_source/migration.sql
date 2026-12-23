-- Where each outreach batch came from (an uploaded file, a connected app, Needs review, Saved only),
-- so the Outreach page can name every launch. Nullable: older batches show as "Bulk outreach".
ALTER TABLE "outreach_batches" ADD COLUMN "source_kind" VARCHAR(30);
ALTER TABLE "outreach_batches" ADD COLUMN "source_name" VARCHAR(200);
