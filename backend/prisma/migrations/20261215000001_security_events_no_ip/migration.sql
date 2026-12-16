-- RealtyVA keeps no one's IP address in site activity. Removes the column, and with it every address
-- already stored. (Page views never held one: visitors are counted by a daily code.)
DROP INDEX IF EXISTS "security_events_ip_created_at_idx";
ALTER TABLE "security_events" DROP COLUMN IF EXISTS "ip";
