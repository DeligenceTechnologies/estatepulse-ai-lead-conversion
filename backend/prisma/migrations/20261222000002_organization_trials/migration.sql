-- How long each organization may use RealtyVA (the free month, then what staff give it).
-- Additive only: no existing table changes and no rows are written here. The app starts existing
-- organizations' month itself after the deploy (src/trial/trial-jobs.service.ts).
-- CreateTable
CREATE TABLE "organization_trials" (
    "id" UUID NOT NULL,
    "organization_id" UUID,
    "started_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "granted_at" TIMESTAMPTZ(6),
    "reminder_7d_at" TIMESTAMPTZ(6),
    "reminder_1d_at" TIMESTAMPTZ(6),
    "ended_email_at" TIMESTAMPTZ(6),
    "demo_clicked_at" TIMESTAMPTZ(6),
    "owner_email_hash" VARCHAR(64),
    "owner_phone_hash" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "organization_trials_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "organization_trials_organization_id_key" ON "organization_trials"("organization_id");

-- CreateIndex
CREATE INDEX "organization_trials_ends_at_idx" ON "organization_trials"("ends_at");

-- CreateIndex
CREATE INDEX "organization_trials_owner_email_hash_idx" ON "organization_trials"("owner_email_hash");

-- CreateIndex
CREATE INDEX "organization_trials_owner_phone_hash_idx" ON "organization_trials"("owner_phone_hash");

-- AddForeignKey
ALTER TABLE "organization_trials" ADD CONSTRAINT "organization_trials_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

