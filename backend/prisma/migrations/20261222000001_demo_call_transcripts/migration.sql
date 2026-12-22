-- What was said on each answered homepage demo call, for the admin console. Additive only: no
-- existing table changes.
-- CreateTable
CREATE TABLE "demo_call_transcripts" (
    "request_id" UUID NOT NULL,
    "lines" JSONB NOT NULL,
    "saved_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "demo_call_transcripts_pkey" PRIMARY KEY ("request_id")
);

-- AddForeignKey
ALTER TABLE "demo_call_transcripts" ADD CONSTRAINT "demo_call_transcripts_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "demo_call_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
