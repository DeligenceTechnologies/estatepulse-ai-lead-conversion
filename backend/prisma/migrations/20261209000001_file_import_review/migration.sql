-- Brings back CSV / Excel lead import and Import Review (removed in 20261126000001_remove_integrations).
-- Each uploaded row is tracked against the lead it became; a lead whose row is pending or
-- rejected waits in Import Review and stays out of every lead list until the owner decides.

-- CreateEnum
CREATE TYPE "import_review_state" AS ENUM ('pending', 'approved', 'rejected');

-- CreateTable
CREATE TABLE "import_rows" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "lead_source_id" UUID NOT NULL,
    "row_key" VARCHAR(64) NOT NULL,
    "lead_id" UUID,
    "content_hash" VARCHAR(64) NOT NULL,
    "row_number" INTEGER NOT NULL,
    "review_state" "import_review_state" NOT NULL DEFAULT 'pending',
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "import_rows_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "import_rows_organization_id_review_state_created_at_idx" ON "import_rows"("organization_id", "review_state", "created_at" DESC);

-- CreateIndex
CREATE INDEX "import_rows_lead_id_idx" ON "import_rows"("lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "import_rows_lead_source_id_row_key_key" ON "import_rows"("lead_source_id", "row_key");

-- AddForeignKey
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_lead_source_id_fkey" FOREIGN KEY ("lead_source_id") REFERENCES "lead_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

