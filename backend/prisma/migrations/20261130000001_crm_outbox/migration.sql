-- Ask EstatePulse CRM writes: each approved change to a CRM contact (HubSpot, Airtable, ...) waits here
-- until the outbox runner delivers it. Additive only: a new table and two new enums.
-- CreateEnum
CREATE TYPE "crm_outbox_kind" AS ENUM ('set_fields', 'add_note');

-- CreateEnum
CREATE TYPE "crm_outbox_status" AS ENUM ('pending', 'sending', 'delivered', 'superseded', 'failed');

-- CreateTable
CREATE TABLE "crm_outbox" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "lead_source_id" UUID NOT NULL,
    "lead_id" UUID,
    "provider" "lead_source_provider" NOT NULL,
    "external_id" VARCHAR(100) NOT NULL,
    "kind" "crm_outbox_kind" NOT NULL,
    "payload" JSONB NOT NULL,
    "idempotency_key" VARCHAR(100) NOT NULL,
    "status" "crm_outbox_status" NOT NULL DEFAULT 'pending',
    "requested_by" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_at" TIMESTAMPTZ(6),
    "error_code" VARCHAR(50),
    "error_message" VARCHAR(500),
    "result" JSONB,
    "delivered_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "crm_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "crm_outbox_status_available_at_idx" ON "crm_outbox"("status", "available_at");

-- CreateIndex
CREATE INDEX "crm_outbox_lead_source_id_external_id_status_idx" ON "crm_outbox"("lead_source_id", "external_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "crm_outbox_organization_id_idempotency_key_key" ON "crm_outbox"("organization_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "crm_outbox" ADD CONSTRAINT "crm_outbox_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_outbox" ADD CONSTRAINT "crm_outbox_lead_source_id_fkey" FOREIGN KEY ("lead_source_id") REFERENCES "lead_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE;

