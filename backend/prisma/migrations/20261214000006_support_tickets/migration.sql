-- CreateEnum
CREATE TYPE "support_ticket_status" AS ENUM ('open', 'pending', 'resolved', 'closed');

-- CreateEnum
CREATE TYPE "support_priority" AS ENUM ('low', 'normal', 'high', 'urgent');

-- CreateEnum
CREATE TYPE "support_topic" AS ENUM ('billing', 'integrations', 'messaging', 'assistant', 'account', 'bug', 'other');

-- CreateEnum
CREATE TYPE "support_author_type" AS ENUM ('customer', 'staff', 'system');

-- AlterTable
ALTER TABLE "contact_messages" ADD COLUMN     "handled_at" TIMESTAMPTZ(6),
ADD COLUMN     "handled_by_id" UUID;

-- CreateTable
CREATE TABLE "support_tickets" (
    "id" UUID NOT NULL,
    "number" SERIAL NOT NULL,
    "organization_id" UUID NOT NULL,
    "requester_id" UUID,
    "requester_name" VARCHAR(160) NOT NULL,
    "requester_email" VARCHAR(255) NOT NULL,
    "subject" VARCHAR(200) NOT NULL,
    "topic" "support_topic" NOT NULL,
    "priority" "support_priority" NOT NULL DEFAULT 'normal',
    "status" "support_ticket_status" NOT NULL DEFAULT 'open',
    "assignee_id" UUID,
    "source" VARCHAR(20) NOT NULL DEFAULT 'app',
    "context" JSONB NOT NULL DEFAULT '{}',
    "first_response_due_at" TIMESTAMPTZ(6) NOT NULL,
    "first_responded_at" TIMESTAMPTZ(6),
    "last_customer_at" TIMESTAMPTZ(6),
    "last_staff_at" TIMESTAMPTZ(6),
    "resolved_at" TIMESTAMPTZ(6),
    "closed_at" TIMESTAMPTZ(6),
    "customer_unread" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_messages" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "author_type" "support_author_type" NOT NULL,
    "author_id" UUID,
    "author_name" VARCHAR(160) NOT NULL,
    "body" TEXT NOT NULL,
    "internal" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_macros" (
    "id" UUID NOT NULL,
    "title" VARCHAR(80) NOT NULL,
    "body" TEXT NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "support_macros_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "support_tickets_number_key" ON "support_tickets"("number");

-- CreateIndex
CREATE INDEX "support_tickets_status_priority_idx" ON "support_tickets"("status", "priority");

-- CreateIndex
CREATE INDEX "support_tickets_organization_id_created_at_idx" ON "support_tickets"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "support_tickets_assignee_id_status_idx" ON "support_tickets"("assignee_id", "status");

-- CreateIndex
CREATE INDEX "support_tickets_requester_id_created_at_idx" ON "support_tickets"("requester_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "support_messages_ticket_id_created_at_idx" ON "support_messages"("ticket_id", "created_at");

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Ticket numbers people quote start at #1001.
ALTER SEQUENCE "support_tickets_number_seq" RESTART WITH 1001;

-- A few saved replies to start from; staff edit them in Support → Saved replies.
INSERT INTO "support_macros" ("id", "title", "body", "updated_at") VALUES
  (gen_random_uuid(), 'Looking into it', 'Thanks for reaching out. I''m looking into this now and will update you here shortly.', CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Need more details', 'Could you tell us a little more? A screenshot of what you see, and roughly when it happened, help us trace it quickly.', CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Fixed, please confirm', 'This should be fixed now. Could you check on your side and reply here if anything still looks wrong?', CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'Closing (no reply)', 'We haven''t heard back, so we''ll mark this as solved. Reply here any time and it opens again.', CURRENT_TIMESTAMP);
