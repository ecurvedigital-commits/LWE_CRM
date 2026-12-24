-- CreateEnum
CREATE TYPE "LeadTier" AS ENUM ('HOT', 'WARM', 'COLD');

-- AlterTable
ALTER TABLE "Hospital" ADD COLUMN     "tier" TEXT;

-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "aiExtracted" JSONB,
ADD COLUMN     "aiExtractedAt" TIMESTAMP(3),
ADD COLUMN     "contactRequestedAt" TIMESTAMP(3),
ADD COLUMN     "leadScore" INTEGER,
ADD COLUMN     "leadScoreReason" TEXT,
ADD COLUMN     "leadScoredAt" TIMESTAMP(3),
ADD COLUMN     "leadTier" "LeadTier",
ADD COLUMN     "referralCode" TEXT,
ADD COLUMN     "referredByLeadId" TEXT;

-- AlterTable
ALTER TABLE "TreatmentPlan" ADD COLUMN     "aiGenerated" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "costBreakdown" JSONB,
ADD COLUMN     "tier" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Lead_referralCode_key" ON "Lead"("referralCode");

-- CreateIndex
CREATE INDEX "Lead_leadTier_idx" ON "Lead"("leadTier");

