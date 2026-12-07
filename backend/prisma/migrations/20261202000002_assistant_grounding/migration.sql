-- The grounding check of each assistant answer (logged only for now), and a monthly count of
-- the claims nothing the model was given supports.
-- AlterTable
ALTER TABLE "assistant_messages" ADD COLUMN     "grounding" JSONB;

-- AlterTable
ALTER TABLE "assistant_usage" ADD COLUMN     "ungrounded_claims" INTEGER NOT NULL DEFAULT 0;

