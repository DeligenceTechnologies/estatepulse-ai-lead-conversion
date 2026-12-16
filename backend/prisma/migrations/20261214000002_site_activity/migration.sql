-- Website traffic (site_visits, cookieless) and a security log (security_events) for the admin
-- console. Additive only: no existing table changes.
-- CreateEnum
CREATE TYPE "security_event_kind" AS ENUM ('login_failed', 'login_blocked', 'rate_limited', 'admin_denied', 'bad_signature', 'probe', 'password_reset');

-- CreateTable
CREATE TABLE "site_visits" (
    "id" UUID NOT NULL,
    "path" VARCHAR(255) NOT NULL,
    "referrer_host" VARCHAR(255),
    "utm_source" VARCHAR(100),
    "utm_medium" VARCHAR(100),
    "utm_campaign" VARCHAR(100),
    "visitor_hash" VARCHAR(32) NOT NULL,
    "device" VARCHAR(16) NOT NULL,
    "browser" VARCHAR(32) NOT NULL,
    "os" VARCHAR(32) NOT NULL,
    "time_zone" VARCHAR(64),
    "country" CHAR(2),
    "signed_in" BOOLEAN NOT NULL DEFAULT false,
    "is_bot" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "site_visits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "security_events" (
    "id" UUID NOT NULL,
    "kind" "security_event_kind" NOT NULL,
    "ip" VARCHAR(64),
    "method" VARCHAR(8) NOT NULL,
    "path" VARCHAR(255) NOT NULL,
    "status" INTEGER NOT NULL,
    "email" VARCHAR(255),
    "user_agent" VARCHAR(512),
    "count" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "security_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "site_visits_created_at_idx" ON "site_visits"("created_at");

-- CreateIndex
CREATE INDEX "security_events_created_at_idx" ON "security_events"("created_at");

-- CreateIndex
CREATE INDEX "security_events_kind_created_at_idx" ON "security_events"("kind", "created_at");

-- CreateIndex
CREATE INDEX "security_events_ip_created_at_idx" ON "security_events"("ip", "created_at");

