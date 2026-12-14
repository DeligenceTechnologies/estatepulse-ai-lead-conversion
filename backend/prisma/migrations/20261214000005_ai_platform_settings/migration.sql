-- AlterTable
ALTER TABLE "assistant_messages" ADD COLUMN     "cost_micros" INTEGER;

-- AlterTable
ALTER TABLE "org_settings" ADD COLUMN     "assistant_admin_budget_micros" BIGINT;

-- CreateTable
CREATE TABLE "ai_platform_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "provider" VARCHAR(20) NOT NULL,
    "claude_model" VARCHAR(64) NOT NULL,
    "openai_model" VARCHAR(64) NOT NULL,
    "effort" VARCHAR(10) NOT NULL DEFAULT 'medium',
    "default_budget_micros" BIGINT,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_by" UUID,

    CONSTRAINT "ai_platform_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_model_prices" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(20) NOT NULL,
    "model" VARCHAR(64) NOT NULL,
    "label" VARCHAR(80),
    "input_usd" DECIMAL(12,4) NOT NULL,
    "output_usd" DECIMAL(12,4) NOT NULL,
    "cache_read_usd" DECIMAL(12,4) NOT NULL DEFAULT 0,
    "cache_write_usd" DECIMAL(12,4) NOT NULL DEFAULT 0,
    "cache_write_1h_usd" DECIMAL(12,4) NOT NULL DEFAULT 0,
    "long_prompt_tokens" INTEGER,
    "long_prompt_multiplier" DECIMAL(6,3),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ai_model_prices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_model_prices_model_key" ON "ai_model_prices"("model");


-- The prices that were built into the code until now (US dollars per million tokens).
INSERT INTO "ai_model_prices" ("id", "provider", "model", "label", "input_usd", "output_usd", "cache_read_usd", "cache_write_usd", "cache_write_1h_usd", "long_prompt_tokens", "long_prompt_multiplier", "updated_at") VALUES
  (gen_random_uuid(), 'claude', 'claude-opus-5-5',   'Claude Opus 5.5',   4,    20,   0.2,   5,     8,     NULL,   NULL, now()),
  (gen_random_uuid(), 'claude', 'claude-sonnet-5-5', 'Claude Sonnet 5.5', 2,    10,   0.1,   2.5,   4,     NULL,   NULL, now()),
  (gen_random_uuid(), 'claude', 'claude-haiku-5-5',  'Claude Haiku 5.5',  0.1,  0.5,  0.01,  0.125, 0.2,   100000, 5,    now()),
  (gen_random_uuid(), 'openai', 'gpt-5-nano',        'GPT-5 nano',        0.05, 0.4,  0.005, 0,     0,     NULL,   NULL, now()),
  (gen_random_uuid(), 'openai', 'gpt-5-mini',        'GPT-5 mini',        0.25, 2,    0.025, 0,     0,     NULL,   NULL, now()),
  (gen_random_uuid(), 'openai', 'gpt-5',             'GPT-5',             1.25, 10,   0.125, 0,     0,     NULL,   NULL, now()),
  (gen_random_uuid(), 'openai', 'gpt-4.1-mini',      'GPT-4.1 mini',      0.4,  1.6,  0.1,   0,     0,     NULL,   NULL, now()),
  (gen_random_uuid(), 'openai', 'gpt-4.1',           'GPT-4.1',           2,    8,    0.5,   0,     0,     NULL,   NULL, now()),
  (gen_random_uuid(), 'openai', 'gpt-4o-mini',       'GPT-4o mini',       0.15, 0.6,  0.075, 0,     0,     NULL,   NULL, now()),
  (gen_random_uuid(), 'openai', 'gpt-4o',            'GPT-4o',            2.5,  10,   1.25,  0,     0,     NULL,   NULL, now())
ON CONFLICT ("model") DO NOTHING;
