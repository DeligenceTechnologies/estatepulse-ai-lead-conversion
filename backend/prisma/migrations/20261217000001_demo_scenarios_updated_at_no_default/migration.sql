-- 20261214000001_demo_scenarios created updated_at with DEFAULT CURRENT_TIMESTAMP, but the
-- schema has no default (@updatedAt only; Prisma sets it). Production was built with
-- `prisma db push` from the schema, so it already has no default and this is a no-op there.
-- It brings the migration history in line with the schema so CI's drift check passes.
ALTER TABLE "demo_scenarios" ALTER COLUMN "updated_at" DROP DEFAULT;
