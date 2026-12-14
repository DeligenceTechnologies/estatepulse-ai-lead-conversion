-- Slack account links: also made by Sign in with Slack, so a Slack email that is not the
-- RealtyVA email can be linked after the person confirms. Existing links were all made by
-- email match. The Slack email and name are a display snapshot; people are always found by
-- (team_id, slack_user_id), whose unique indexes already exist.
CREATE TYPE "slack_link_method" AS ENUM ('email_match', 'slack_sign_in');

ALTER TABLE "slack_user_links"
    ADD COLUMN "slack_email" VARCHAR(320),
    ADD COLUMN "slack_name" VARCHAR(255),
    ADD COLUMN "method" "slack_link_method" NOT NULL DEFAULT 'email_match';
