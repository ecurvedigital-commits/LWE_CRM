-- CreateEnum
CREATE TYPE "FeedbackStatus" AS ENUM ('SENT', 'SUBMITTED', 'EXPIRED');

-- AlterTable
ALTER TABLE "PatientDocument" ADD COLUMN     "aiParsedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "PatientFeedback" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "arrivalId" TEXT,
    "tokenHash" TEXT NOT NULL,
    "status" "FeedbackStatus" NOT NULL DEFAULT 'SENT',
    "rating" INTEGER,
    "comment" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "escalatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PatientFeedback_arrivalId_key" ON "PatientFeedback"("arrivalId");

-- CreateIndex
CREATE UNIQUE INDEX "PatientFeedback_tokenHash_key" ON "PatientFeedback"("tokenHash");

-- CreateIndex
CREATE INDEX "PatientFeedback_leadId_idx" ON "PatientFeedback"("leadId");

-- CreateIndex
CREATE INDEX "PatientFeedback_status_submittedAt_idx" ON "PatientFeedback"("status", "submittedAt");

-- AddForeignKey
ALTER TABLE "PatientFeedback" ADD CONSTRAINT "PatientFeedback_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

