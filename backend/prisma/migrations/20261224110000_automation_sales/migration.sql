-- AlterTable
ALTER TABLE "TreatmentPlan" ADD COLUMN     "firstViewedAt" TIMESTAMP(3),
ADD COLUMN     "lastViewedAt" TIMESTAMP(3),
ADD COLUMN     "publicTokenHash" TEXT,
ADD COLUMN     "validUntil" TIMESTAMP(3),
ADD COLUMN     "viewCount" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE UNIQUE INDEX "TreatmentPlan_publicTokenHash_key" ON "TreatmentPlan"("publicTokenHash");

