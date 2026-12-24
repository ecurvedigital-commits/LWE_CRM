-- CreateEnum
CREATE TYPE "AssistantFileKind" AS ENUM ('UPLOAD', 'DESIGN');

-- AlterTable
ALTER TABLE "FollowUp" ADD COLUMN     "attachments" JSONB,
ADD COLUMN     "templateId" TEXT;

-- CreateTable
CREATE TABLE "AssistantFile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "chatId" TEXT,
    "kind" "AssistantFileKind" NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL DEFAULT 0,
    "storageKey" TEXT,
    "spec" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssistantFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AssistantFile_userId_createdAt_idx" ON "AssistantFile"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AssistantFile_chatId_idx" ON "AssistantFile"("chatId");

