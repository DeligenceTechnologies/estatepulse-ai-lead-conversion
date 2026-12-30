-- RealtyVA's own key answers with Claude Sonnet 5.6, and the retired gpt-5 gives way to GPT-6.2 Sol.
-- Prices are US dollars per million tokens. GPT-6.2 Sol: as listed on 2026-12-29, to be confirmed on
-- OpenAI's pricing page (the admin console edits these rows).
INSERT INTO "ai_model_prices" ("id", "provider", "model", "label", "input_usd", "output_usd", "cache_read_usd", "cache_write_usd", "cache_write_1h_usd", "long_prompt_tokens", "long_prompt_multiplier", "updated_at") VALUES
  (gen_random_uuid(), 'claude', 'claude-opus-5-6',   'Claude Opus 5.6',   4, 20, 0.2, 5,   8, NULL,   NULL, now()),
  (gen_random_uuid(), 'claude', 'claude-sonnet-5-6', 'Claude Sonnet 5.6', 2, 10, 0.1, 2.5, 4, NULL,   NULL, now()),
  (gen_random_uuid(), 'openai', 'gpt-6.2-sol',       'GPT-6.2 Sol',       2, 10, 0.1, 0,   0, 272000, 2,    now())
ON CONFLICT ("model") DO NOTHING;

-- A saved admin choice that still names the old defaults moves with them; any other choice is kept.
UPDATE "ai_platform_settings" SET "claude_model" = 'claude-sonnet-5-6', "updated_at" = now() WHERE "claude_model" = 'claude-opus-5-5';
UPDATE "ai_platform_settings" SET "openai_model" = 'gpt-6.2-sol', "updated_at" = now() WHERE "openai_model" = 'gpt-5';
