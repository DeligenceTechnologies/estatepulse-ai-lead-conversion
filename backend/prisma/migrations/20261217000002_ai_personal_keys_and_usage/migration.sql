-- Bring your own key (BYOK) for Ask RealtyVA: each user's choice of whose API key answers, their own
-- key sealed with AES-256-GCM (AI_KEY_ENCRYPTION_KEY), and one row per AI request with the tokens the
-- provider reported. No prompt or answer text is stored.
-- CreateEnum
CREATE TYPE "ai_key_mode" AS ENUM ('APP_KEY', 'PERSONAL_KEY');

-- CreateEnum
CREATE TYPE "ai_key_status" AS ENUM ('UNTESTED', 'CONNECTED', 'INVALID', 'ERROR');

-- CreateEnum
CREATE TYPE "ai_usage_status" AS ENUM ('SUCCESS', 'FAILED');

-- CreateTable
CREATE TABLE "user_ai_settings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "mode" "ai_key_mode" NOT NULL DEFAULT 'APP_KEY',
    "provider" VARCHAR(20),
    "model" VARCHAR(64),
    "encrypted_key" TEXT,
    "key_hint" VARCHAR(32),
    "status" "ai_key_status" NOT NULL DEFAULT 'UNTESTED',
    "status_message" VARCHAR(300),
    "last_validated_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "user_ai_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_usage_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID,
    "provider" VARCHAR(20) NOT NULL,
    "model" VARCHAR(64) NOT NULL,
    "feature" VARCHAR(40) NOT NULL,
    "mode" "ai_key_mode" NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cache_read_tokens" INTEGER NOT NULL DEFAULT 0,
    "cache_write_tokens" INTEGER NOT NULL DEFAULT 0,
    "total_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_micros" INTEGER,
    "status" "ai_usage_status" NOT NULL,
    "error_category" VARCHAR(40),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_usage_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_ai_settings_user_id_key" ON "user_ai_settings"("user_id");

-- CreateIndex
CREATE INDEX "user_ai_settings_organization_id_mode_idx" ON "user_ai_settings"("organization_id", "mode");

-- CreateIndex
CREATE INDEX "ai_usage_events_organization_id_created_at_idx" ON "ai_usage_events"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ai_usage_events_user_id_created_at_idx" ON "ai_usage_events"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "ai_usage_events_organization_id_provider_model_created_at_idx" ON "ai_usage_events"("organization_id", "provider", "model", "created_at");

-- CreateIndex
CREATE INDEX "ai_usage_events_organization_id_mode_created_at_idx" ON "ai_usage_events"("organization_id", "mode", "created_at");

-- AddForeignKey
ALTER TABLE "user_ai_settings" ADD CONSTRAINT "user_ai_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_ai_settings" ADD CONSTRAINT "user_ai_settings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_usage_events" ADD CONSTRAINT "ai_usage_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_usage_events" ADD CONSTRAINT "ai_usage_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

