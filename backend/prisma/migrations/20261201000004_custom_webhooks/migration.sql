-- Custom webhooks: a URL any app posts a lead to, mapped by the owner from the
-- first payload. Built in-house (not Nango). Additive only: no existing table,
-- column, default or constraint changes. lead_source_provider already has CUSTOM.
-- CreateEnum
CREATE TYPE "custom_webhook_status" AS ENUM ('listening', 'active', 'paused');

-- CreateEnum
CREATE TYPE "custom_webhook_delivery_status" AS ENUM ('held', 'processed', 'skipped', 'failed');

-- CreateTable
CREATE TABLE "custom_webhooks" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "lead_source_id" UUID NOT NULL,
    "status" "custom_webhook_status" NOT NULL DEFAULT 'listening',
    "token_hash" VARCHAR(64) NOT NULL,
    "token_prefix" VARCHAR(16) NOT NULL,
    "token_enc" TEXT NOT NULL,
    "auth" JSONB NOT NULL DEFAULT '{"mode":"none"}',
    "delivery_id_header" VARCHAR(64),
    "secret_enc" TEXT,
    "secret_last4" VARCHAR(4),
    "secret_set_at" TIMESTAMPTZ(6),
    "previous_secret_enc" TEXT,
    "previous_secret_valid_until" TIMESTAMPTZ(6),
    "mapping" JSONB,
    "mapping_version" INTEGER NOT NULL DEFAULT 0,
    "mapping_updated_at" TIMESTAMPTZ(6),
    "dropped_count" INTEGER NOT NULL DEFAULT 0,
    "last_delivery_at" TIMESTAMPTZ(6),
    "last_lead_at" TIMESTAMPTZ(6),
    "last_rejected_at" TIMESTAMPTZ(6),
    "last_rejected_reason" VARCHAR(64),
    "activated_at" TIMESTAMPTZ(6),
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "custom_webhooks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "custom_webhook_deliveries" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "webhook_id" UUID NOT NULL,
    "dedupe_key" VARCHAR(128) NOT NULL,
    "status" "custom_webhook_delivery_status" NOT NULL,
    "held_reason" VARCHAR(32),
    "payload" JSONB NOT NULL,
    "payload_hash" VARCHAR(64) NOT NULL,
    "headers" JSONB NOT NULL DEFAULT '{}',
    "content_length" INTEGER NOT NULL,
    "used_previous_secret" BOOLEAN NOT NULL DEFAULT false,
    "outcome" VARCHAR(32),
    "lead_id" UUID,
    "error_message" VARCHAR(500),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(6),

    CONSTRAINT "custom_webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "custom_webhooks_lead_source_id_key" ON "custom_webhooks"("lead_source_id");

-- CreateIndex
CREATE UNIQUE INDEX "custom_webhooks_token_hash_key" ON "custom_webhooks"("token_hash");

-- CreateIndex
CREATE INDEX "custom_webhooks_organization_id_created_at_idx" ON "custom_webhooks"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "custom_webhook_deliveries_webhook_id_received_at_idx" ON "custom_webhook_deliveries"("webhook_id", "received_at" DESC);

-- CreateIndex
CREATE INDEX "custom_webhook_deliveries_webhook_id_status_received_at_idx" ON "custom_webhook_deliveries"("webhook_id", "status", "received_at");

-- CreateIndex
CREATE INDEX "custom_webhook_deliveries_lead_id_idx" ON "custom_webhook_deliveries"("lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "custom_webhook_deliveries_webhook_id_dedupe_key_key" ON "custom_webhook_deliveries"("webhook_id", "dedupe_key");

-- AddForeignKey
ALTER TABLE "custom_webhooks" ADD CONSTRAINT "custom_webhooks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_webhooks" ADD CONSTRAINT "custom_webhooks_lead_source_id_fkey" FOREIGN KEY ("lead_source_id") REFERENCES "lead_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_webhook_deliveries" ADD CONSTRAINT "custom_webhook_deliveries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_webhook_deliveries" ADD CONSTRAINT "custom_webhook_deliveries_webhook_id_fkey" FOREIGN KEY ("webhook_id") REFERENCES "custom_webhooks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_webhook_deliveries" ADD CONSTRAINT "custom_webhook_deliveries_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

