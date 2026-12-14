-- The homepage "Call me now" demo: one row per request, so the admin console can show who tried it,
-- how many calls went out on our Telnyx account and how long people talked. Additive only: no existing
-- table changes.
-- CreateEnum
CREATE TYPE "demo_call_outcome" AS ENUM ('placed', 'failed', 'refused');

-- CreateTable
CREATE TABLE "demo_call_requests" (
    "id" UUID NOT NULL,
    "outcome" "demo_call_outcome" NOT NULL,
    "refusal_reason" VARCHAR(32),
    "first_name" VARCHAR(40),
    "last_name" VARCHAR(40),
    "company" VARCHAR(40),
    "email" VARCHAR(255),
    "phone" VARCHAR(32),
    "ip_hash" VARCHAR(64),
    "call_control_id" VARCHAR(255),
    "answered_at" TIMESTAMPTZ(6),
    "ended_at" TIMESTAMPTZ(6),
    "duration_seconds" INTEGER,
    "hangup_cause" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "demo_call_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "demo_call_requests_call_control_id_key" ON "demo_call_requests"("call_control_id");

-- CreateIndex
CREATE INDEX "demo_call_requests_created_at_idx" ON "demo_call_requests"("created_at");

-- CreateIndex
CREATE INDEX "demo_call_requests_phone_created_at_idx" ON "demo_call_requests"("phone", "created_at");

