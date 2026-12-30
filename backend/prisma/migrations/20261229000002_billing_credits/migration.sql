-- Billing and AI credits, phase 1 and 2: what RealtyVA sells becomes a setting (plans, credit packs,
-- billing settings), and every AI message on RealtyVA's own key is costed in credits in a ledger.
-- Nothing is blocked by this migration: billing_settings.credits_enforced starts false.

-- CreateEnum
CREATE TYPE "credit_lot_kind" AS ENUM ('monthly', 'extra_user', 'trial', 'purchased', 'staff_grant');

-- CreateEnum
CREATE TYPE "credit_transaction_kind" AS ENUM ('grant', 'usage', 'expiry', 'refund', 'adjustment');

-- CreateEnum
CREATE TYPE "credit_actor_type" AS ENUM ('system', 'user', 'staff');

-- The plans are now Starter, Team and Brokerage. A rename keeps every row and needs no table rewrite.
ALTER TYPE "subscription_plan" RENAME VALUE 'PROFESSIONAL' TO 'TEAM';
ALTER TYPE "subscription_plan" RENAME VALUE 'BUSINESS' TO 'BROKERAGE';

-- AlterTable
ALTER TABLE "ai_usage_events" ADD COLUMN     "charge_id" UUID;

-- AlterTable
ALTER TABLE "subscriptions" ADD COLUMN     "extra_users" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "stripe_plan_item_id" VARCHAR(255),
ADD COLUMN     "stripe_seat_item_id" VARCHAR(255);

-- AlterTable
ALTER TABLE "organization_trials" ADD COLUMN     "credits_granted_at" TIMESTAMPTZ(6);

-- CreateTable
CREATE TABLE "billing_plans" (
    "id" UUID NOT NULL,
    "key" VARCHAR(20) NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "description" VARCHAR(200) NOT NULL DEFAULT '',
    "price_cents" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'usd',
    "users_included" INTEGER NOT NULL,
    "credits_tenths" INTEGER NOT NULL,
    "features" JSONB NOT NULL DEFAULT '[]',
    "stripe_price_id" VARCHAR(255),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "recommended" BOOLEAN NOT NULL DEFAULT false,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "billing_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_packs" (
    "id" UUID NOT NULL,
    "credits_tenths" INTEGER NOT NULL,
    "price_cents" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'usd',
    "valid_months" INTEGER NOT NULL DEFAULT 12,
    "stripe_price_id" VARCHAR(255),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "credit_packs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "credit_value_micros" INTEGER NOT NULL DEFAULT 25000,
    "rounding_step_tenths" INTEGER NOT NULL DEFAULT 1,
    "extra_user_price_cents" INTEGER NOT NULL DEFAULT 500,
    "extra_user_credits_tenths" INTEGER NOT NULL DEFAULT 500,
    "extra_user_stripe_price_id" VARCHAR(255),
    "reminder_levels" INTEGER[] DEFAULT ARRAY[40, 20, 10]::INTEGER[],
    "assistant_pause_percent" INTEGER NOT NULL DEFAULT 0,
    "trial_days" INTEGER NOT NULL DEFAULT 30,
    "trial_users" INTEGER NOT NULL DEFAULT 3,
    "past_due_grace_days" INTEGER NOT NULL DEFAULT 7,
    "credits_enforced" BOOLEAN NOT NULL DEFAULT false,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "billing_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_lots" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "kind" "credit_lot_kind" NOT NULL,
    "granted_tenths" INTEGER NOT NULL,
    "remaining_tenths" INTEGER NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "credit_pack_id" UUID,
    "stripe_object_id" VARCHAR(255),
    "closed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_charges" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID,
    "feature" VARCHAR(40) NOT NULL,
    "cost_micros" INTEGER NOT NULL,
    "credits_tenths" INTEGER NOT NULL,
    "charged_tenths" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_charges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_transactions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "kind" "credit_transaction_kind" NOT NULL,
    "amount_tenths" INTEGER NOT NULL,
    "balance_after_tenths" INTEGER NOT NULL,
    "charge_id" UUID,
    "cost_micros" INTEGER,
    "stripe_object_id" VARCHAR(255),
    "idempotency_key" VARCHAR(120),
    "actor_type" "credit_actor_type" NOT NULL DEFAULT 'system',
    "actor_id" UUID,
    "reason" VARCHAR(300),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_balances" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "balance_tenths" INTEGER NOT NULL DEFAULT 0,
    "period_start" TIMESTAMPTZ(6),
    "period_end" TIMESTAMPTZ(6),
    "period_base_tenths" INTEGER NOT NULL DEFAULT 0,
    "alert_cycle" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "credit_balances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_alerts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "cycle" INTEGER NOT NULL,
    "level" INTEGER NOT NULL,
    "balance_tenths" INTEGER NOT NULL,
    "sent_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "billing_plans_key_key" ON "billing_plans"("key");

-- CreateIndex
CREATE INDEX "credit_lots_organization_id_closed_at_expires_at_idx" ON "credit_lots"("organization_id", "closed_at", "expires_at");

-- CreateIndex
CREATE INDEX "credit_lots_closed_at_expires_at_idx" ON "credit_lots"("closed_at", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "credit_lots_stripe_object_id_kind_key" ON "credit_lots"("stripe_object_id", "kind");

-- CreateIndex
CREATE INDEX "credit_charges_organization_id_created_at_idx" ON "credit_charges"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "credit_charges_created_at_idx" ON "credit_charges"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "credit_transactions_idempotency_key_key" ON "credit_transactions"("idempotency_key");

-- CreateIndex
CREATE INDEX "credit_transactions_organization_id_created_at_idx" ON "credit_transactions"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "credit_transactions_lot_id_idx" ON "credit_transactions"("lot_id");

-- CreateIndex
CREATE UNIQUE INDEX "credit_transactions_charge_id_lot_id_key" ON "credit_transactions"("charge_id", "lot_id");

-- CreateIndex
CREATE UNIQUE INDEX "credit_balances_organization_id_key" ON "credit_balances"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "credit_alerts_organization_id_cycle_level_key" ON "credit_alerts"("organization_id", "cycle", "level");

-- CreateIndex
CREATE INDEX "ai_usage_events_charge_id_idx" ON "ai_usage_events"("charge_id");

-- AddForeignKey
ALTER TABLE "credit_lots" ADD CONSTRAINT "credit_lots_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_lots" ADD CONSTRAINT "credit_lots_credit_pack_id_fkey" FOREIGN KEY ("credit_pack_id") REFERENCES "credit_packs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_charges" ADD CONSTRAINT "credit_charges_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_transactions" ADD CONSTRAINT "credit_transactions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_transactions" ADD CONSTRAINT "credit_transactions_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "credit_lots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_balances" ADD CONSTRAINT "credit_balances_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_alerts" ADD CONSTRAINT "credit_alerts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- Safeguards the application also keeps, held by the database.
ALTER TABLE "credit_lots" ADD CONSTRAINT "credit_lots_remaining_check" CHECK ("remaining_tenths" >= 0 AND "remaining_tenths" <= "granted_tenths");
ALTER TABLE "credit_lots" ADD CONSTRAINT "credit_lots_granted_check" CHECK ("granted_tenths" > 0);
ALTER TABLE "credit_balances" ADD CONSTRAINT "credit_balances_balance_check" CHECK ("balance_tenths" >= 0);
ALTER TABLE "credit_charges" ADD CONSTRAINT "credit_charges_amounts_check" CHECK ("cost_micros" >= 0 AND "credits_tenths" >= 0 AND "charged_tenths" >= 0 AND "charged_tenths" <= "credits_tenths");
ALTER TABLE "credit_transactions" ADD CONSTRAINT "credit_transactions_amount_check" CHECK ("amount_tenths" <> 0 AND "balance_after_tenths" >= 0);
ALTER TABLE "billing_settings" ADD CONSTRAINT "billing_settings_single_row" CHECK ("id" = 1);
ALTER TABLE "billing_settings" ADD CONSTRAINT "billing_settings_values_check" CHECK ("credit_value_micros" > 0 AND "rounding_step_tenths" > 0 AND "extra_user_price_cents" >= 0 AND "extra_user_credits_tenths" >= 0 AND "assistant_pause_percent" BETWEEN 0 AND 100 AND "trial_days" > 0 AND "trial_users" > 0 AND "past_due_grace_days" >= 0);
ALTER TABLE "billing_plans" ADD CONSTRAINT "billing_plans_values_check" CHECK ("price_cents" >= 0 AND "users_included" > 0 AND "credits_tenths" >= 0);
ALTER TABLE "credit_packs" ADD CONSTRAINT "credit_packs_values_check" CHECK ("price_cents" > 0 AND "credits_tenths" > 0 AND "valid_months" > 0);
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_extra_users_check" CHECK ("extra_users" >= 0);

-- The catalog as agreed on 2026-12-23. Staff change it in the admin console from here on.
INSERT INTO "billing_plans" ("id", "key", "name", "description", "price_cents", "users_included", "credits_tenths", "features", "sort_order", "recommended", "updated_at") VALUES
  (gen_random_uuid(), 'trial',     'Free trial', 'Everything in Starter, free for the first month.', 0,     3,  3000,  '["ai_calls_texts","lead_scoring","booking","ai_assistant"]', 0, false, now()),
  (gen_random_uuid(), 'starter',   'Starter',    'AI calls and texts, scoring, booking and the assistant.', 2500,  3,  5000,  '["ai_calls_texts","lead_scoring","booking","ai_assistant"]', 1, false, now()),
  (gen_random_uuid(), 'team',      'Team',       'Starter, plus live transfer, Slack, CRM sync and agent roles.', 7500,  10, 15000, '["ai_calls_texts","lead_scoring","booking","ai_assistant","live_transfer","slack","crm_sync","agent_roles"]', 2, true, now()),
  (gen_random_uuid(), 'brokerage', 'Brokerage',  'Team, plus priority support and onboarding help.', 19900, 25, 40000, '["ai_calls_texts","lead_scoring","booking","ai_assistant","live_transfer","slack","crm_sync","agent_roles","priority_support","onboarding_help"]', 3, false, now())
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "credit_packs" ("id", "credits_tenths", "price_cents", "valid_months", "sort_order", "updated_at") VALUES
  (gen_random_uuid(), 5000,  1900,  12, 0, now()),
  (gen_random_uuid(), 10000, 3700,  12, 1, now()),
  (gen_random_uuid(), 15000, 5400,  12, 2, now()),
  (gen_random_uuid(), 20000, 6900,  12, 3, now()),
  (gen_random_uuid(), 50000, 16500, 12, 4, now());

INSERT INTO "billing_settings" ("id", "updated_at") VALUES (1, now()) ON CONFLICT ("id") DO NOTHING;
