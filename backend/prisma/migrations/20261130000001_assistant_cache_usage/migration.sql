-- Prompt cache and thinking tokens, per office per month and per model reply, so the cache hit
-- share (cache_read_tokens / input_tokens) and the thinking spend can be watched.
ALTER TABLE "assistant_usage" ADD COLUMN "cache_read_tokens" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "assistant_usage" ADD COLUMN "cache_write_tokens" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "assistant_usage" ADD COLUMN "thinking_tokens" BIGINT NOT NULL DEFAULT 0;

-- From now on assistant_messages.input_tokens is the input billed at the full rate only; cache writes
-- get their own column. Older rows keep writes inside input_tokens.
ALTER TABLE "assistant_messages" ADD COLUMN "cache_write_tokens" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "assistant_messages" ADD COLUMN "thinking_tokens" INTEGER NOT NULL DEFAULT 0;
