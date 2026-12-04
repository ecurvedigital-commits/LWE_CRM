-- AlterTable
ALTER TABLE "FollowUp" ADD COLUMN     "autoSend" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "autoSendAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "autoSendError" TEXT,
ADD COLUMN     "autoSentAt" TIMESTAMP(3),
ADD COLUMN     "message" TEXT,
ADD COLUMN     "sendChannel" "Channel";

-- CreateIndex
CREATE INDEX "FollowUp_autoSend_status_dueAt_idx" ON "FollowUp"("autoSend", "status", "dueAt");

