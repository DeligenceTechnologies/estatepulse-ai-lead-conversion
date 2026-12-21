-- Consent evidence and AI call disclosures. Everything here is additive: no existing row changes,
-- nothing is dropped. Old code ignores all of it.
--
-- 1. consent_records: one row per piece of consent evidence for a lead (express consent, an inquiry,
--    a business relationship, a request for one callback), with where it came from, what shows it,
--    when it was given, when it ends and whether it was withdrawn. Rows are only added, or marked
--    withdrawn; the office's policy decides at send time which of them lets a message go.
CREATE TABLE "consent_records" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "phone" VARCHAR(20),
    "channel" VARCHAR(10) NOT NULL,
    "purpose" VARCHAR(20) NOT NULL,
    "basis" VARCHAR(20) NOT NULL,
    "source" VARCHAR(50) NOT NULL,
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "obtained_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_reason" VARCHAR(200),
    "recorded_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "consent_records_lead_id_created_at_idx" ON "consent_records"("lead_id", "created_at");

-- CreateIndex
CREATE INDEX "consent_records_organization_id_phone_idx" ON "consent_records"("organization_id", "phone");

-- AddForeignKey
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 2. AI call disclosures: two office switches (both off, so nothing changes until an office turns
--    them on) and, on each call, the opening the AI was told to say, as sent, for the record.
ALTER TABLE "org_settings" ADD COLUMN "call_opt_out_notice" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "org_settings" ADD COLUMN "call_number_notice" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "calls" ADD COLUMN "opening_line" TEXT;
