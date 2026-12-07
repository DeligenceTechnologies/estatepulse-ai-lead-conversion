-- A long chat is sent to the model as its own notes on the older messages plus the latest ones.
-- The messages themselves stay, so the person still sees the whole chat.
ALTER TABLE "assistant_threads"
  ADD COLUMN "summary" TEXT,
  ADD COLUMN "summary_before" INTEGER,
  ADD COLUMN "summarized_at" TIMESTAMPTZ(6);
