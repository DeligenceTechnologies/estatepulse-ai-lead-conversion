-- Why a text failed, and the recipient's carrier (from Telnyx's delivery receipt). Nullable: existing rows stay as they are.
ALTER TABLE "messages" ADD COLUMN     "carrier" VARCHAR(100),
ADD COLUMN     "failure_code" VARCHAR(30),
ADD COLUMN     "failure_reason" VARCHAR(255);
