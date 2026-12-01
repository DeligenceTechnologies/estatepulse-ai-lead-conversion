-- Jotform as a lead source: lead_sources.provider = 'JOTFORM'.
--
-- Only the enum value, on purpose: Postgres refuses to use a value added by
-- ALTER TYPE inside the transaction that added it, and Prisma runs each
-- migration file in one transaction. Additive: no row, default or constraint changes.
ALTER TYPE "lead_source_provider" ADD VALUE IF NOT EXISTS 'JOTFORM';
