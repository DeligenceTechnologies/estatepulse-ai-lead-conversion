-- What a chat has already been sent once (the office's Knowledge facts, later the user's memory),
-- so it is sent again only when it changes instead of with every message.
ALTER TABLE "assistant_threads" ADD COLUMN "sent_context" JSONB;
