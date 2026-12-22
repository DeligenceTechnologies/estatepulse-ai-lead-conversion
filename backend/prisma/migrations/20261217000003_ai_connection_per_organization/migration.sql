-- The AI connection (RealtyVA's key or the office's own key) is set per organization by an owner, not
-- per user: every member of an office uses the office's choice. user_ai_settings (from the previous
-- migration, never used in production) is replaced by organization_ai_settings. A key sealed for a user
-- does not open for an office (the sealing is bound to its row), so nothing is copied across.

-- DropTable
DROP TABLE IF EXISTS "user_ai_settings";

-- CreateTable
CREATE TABLE "organization_ai_settings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "mode" "ai_key_mode" NOT NULL DEFAULT 'APP_KEY',
    "provider" VARCHAR(20),
    "model" VARCHAR(64),
    "encrypted_key" TEXT,
    "key_hint" VARCHAR(32),
    "status" "ai_key_status" NOT NULL DEFAULT 'UNTESTED',
    "status_message" VARCHAR(300),
    "last_validated_at" TIMESTAMPTZ(6),
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "organization_ai_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "organization_ai_settings_organization_id_key" ON "organization_ai_settings"("organization_id");

-- AddForeignKey
ALTER TABLE "organization_ai_settings" ADD CONSTRAINT "organization_ai_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
