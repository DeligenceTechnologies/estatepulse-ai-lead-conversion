-- Follow-up engine reliability. Everything here is additive: no existing row changes, nothing is dropped.
--
-- 1. sequences.version: goes up by one each time a sequence's steps are saved, and every step a lead
--    is sent records the version it came from, so the history says which wording a lead actually got.
ALTER TABLE "sequences" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

-- 2. lead_events.idempotency_key: a sequence step is claimed by writing its "step_started" event with
--    a key made of the enrolment, the step and the try. A second claim of the same key (a restart, or a
--    second server picking up a stalled step) fails on this index, so a step is started at most once.
--    Null on every existing event and on events that need no key, so the index only holds the keys.
ALTER TABLE "lead_events" ADD COLUMN "idempotency_key" VARCHAR(200);
CREATE UNIQUE INDEX "lead_events_idempotency_key_key" ON "lead_events"("idempotency_key") WHERE "idempotency_key" IS NOT NULL;

-- 3. webhook_events: every signed provider webhook we act on, keyed by the provider's own event id. A
--    repeated delivery of the same event is dropped at the door; an event whose work failed, or never
--    finished because the server stopped, is picked up again by a sweep. Processed rows are deleted
--    after a few days (they hold phone numbers and message text).
CREATE TABLE "webhook_events" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(30) NOT NULL,
    "event_id" VARCHAR(200) NOT NULL,
    "event_type" VARCHAR(100) NOT NULL,
    "organization_id" UUID,
    "payload" JSONB NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'received',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(1000),
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(6),

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_provider_event_id_key" ON "webhook_events"("provider", "event_id");

-- CreateIndex
CREATE INDEX "webhook_events_status_next_attempt_at_idx" ON "webhook_events"("status", "next_attempt_at");

-- AddForeignKey
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
