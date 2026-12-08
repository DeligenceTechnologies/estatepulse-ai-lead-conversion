-- Slack members linked to RealtyVA users, for the assistant in a Slack DM.
CREATE TABLE "slack_user_links" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "team_id" VARCHAR(32) NOT NULL,
    "slack_user_id" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "slack_user_links_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "slack_user_links_team_id_slack_user_id_key" ON "slack_user_links"("team_id", "slack_user_id");
CREATE UNIQUE INDEX "slack_user_links_user_id_team_id_key" ON "slack_user_links"("user_id", "team_id");
CREATE INDEX "slack_user_links_organization_id_idx" ON "slack_user_links"("organization_id");

ALTER TABLE "slack_user_links" ADD CONSTRAINT "slack_user_links_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "slack_user_links" ADD CONSTRAINT "slack_user_links_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
