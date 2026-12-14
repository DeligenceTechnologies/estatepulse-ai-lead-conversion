-- Admin console: suspending an organization or a member, with the reason and who did it. The switch
-- is the existing status column; this only adds the history table. No existing table changes.
-- CreateEnum
CREATE TYPE "suspension_reason" AS ENUM ('non_payment', 'terms_violation', 'spam_abuse', 'security', 'customer_request', 'other');

-- CreateTable
CREATE TABLE "account_suspensions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID,
    "reason" "suspension_reason" NOT NULL,
    "message" VARCHAR(1000) NOT NULL,
    "notified" BOOLEAN NOT NULL DEFAULT true,
    "suspended_by_id" UUID,
    "suspended_by_name" VARCHAR(200),
    "suspended_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lifted_at" TIMESTAMPTZ(6),
    "lifted_by_id" UUID,
    "lifted_by_name" VARCHAR(200),
    "lift_note" VARCHAR(1000),

    CONSTRAINT "account_suspensions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "account_suspensions_organization_id_suspended_at_idx" ON "account_suspensions"("organization_id", "suspended_at" DESC);

-- CreateIndex
CREATE INDEX "account_suspensions_user_id_idx" ON "account_suspensions"("user_id");

-- AddForeignKey
ALTER TABLE "account_suspensions" ADD CONSTRAINT "account_suspensions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_suspensions" ADD CONSTRAINT "account_suspensions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

