-- The sign-up tab signs itself in once the emailed verification link is opened elsewhere.
ALTER TABLE "users" ADD COLUMN "signup_claim_hash" VARCHAR(64);
ALTER TABLE "users" ADD COLUMN "signup_claim_expires_at" TIMESTAMPTZ(6);

CREATE UNIQUE INDEX "users_signup_claim_hash_key" ON "users"("signup_claim_hash");
