-- Signed-in devices no longer keep the IP address they signed in from.
ALTER TABLE "user_sessions" DROP COLUMN IF EXISTS "ip_address";
