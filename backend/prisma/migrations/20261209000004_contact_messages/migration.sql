-- Messages sent from the website's Contact us form. No organization: the sender usually has no account.
CREATE TYPE "contact_topic" AS ENUM ('demo', 'pricing', 'setup', 'partnership', 'support', 'other');

CREATE TABLE "contact_messages" (
    "id" UUID NOT NULL,
    "topic" "contact_topic" NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "company" VARCHAR(160),
    "phone" VARCHAR(40),
    "message" TEXT NOT NULL,
    "page" VARCHAR(200),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_messages_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "contact_messages_created_at_idx" ON "contact_messages"("created_at");
