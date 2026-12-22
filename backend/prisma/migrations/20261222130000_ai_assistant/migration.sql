-- CreateEnum
CREATE TYPE "AiDraftStatus" AS ENUM ('PENDING', 'APPROVED', 'SENT', 'REJECTED', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "TemplatePurpose" AS ENUM ('WELCOME', 'REPORT_REQUEST', 'QUOTE', 'FOLLOW_UP', 'TRAVEL', 'POST_TREATMENT', 'RE_ENGAGEMENT');

-- CreateEnum
CREATE TYPE "TemplateApproval" AS ENUM ('NOT_SUBMITTED', 'PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "KnowledgeCategory" AS ENUM ('TREATMENT', 'HOSPITAL', 'PRICE', 'VISA', 'TRAVEL', 'POLICY', 'FAQ');

-- CreateEnum
CREATE TYPE "FollowUpRuleKind" AS ENUM ('NO_REPLY', 'MARK_DORMANT', 'MARK_DEAD', 'RE_ENGAGE');

-- AlterTable
ALTER TABLE "AiSettings" ADD COLUMN     "apiKeyEncrypted" TEXT,
ADD COLUMN     "apiKeyLast4" TEXT,
ADD COLUMN     "apiKeyUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "classifyModel" TEXT,
ADD COLUMN     "replyModel" TEXT,
ADD COLUMN     "sendWindowEnd" INTEGER NOT NULL DEFAULT 19,
ADD COLUMN     "sendWindowStart" INTEGER NOT NULL DEFAULT 10;

-- AlterTable
ALTER TABLE "FollowUp" ADD COLUMN     "category" TEXT,
ADD COLUMN     "priority" "LeadPriority" NOT NULL DEFAULT 'MEDIUM',
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'MANUAL',
ADD COLUMN     "title" TEXT;

-- CreateTable
CREATE TABLE "AiAnalysis" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "intent" TEXT NOT NULL,
    "urgency" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "interested" BOOLEAN NOT NULL DEFAULT false,
    "handoff" BOOLEAN NOT NULL DEFAULT false,
    "handoffReason" TEXT,
    "emergency" BOOLEAN NOT NULL DEFAULT false,
    "model" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "costUsd" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiAnalysis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiDraft" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "analysisId" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'reply',
    "body" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "autoSent" BOOLEAN NOT NULL DEFAULT false,
    "status" "AiDraftStatus" NOT NULL DEFAULT 'PENDING',
    "proposedActions" JSONB,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "sentMessageId" TEXT,
    "dryRun" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,
    "model" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "costUsd" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiDraft_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeItem" (
    "id" TEXT NOT NULL,
    "category" "KnowledgeCategory" NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "approved" BOOLEAN NOT NULL DEFAULT false,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnowledgeItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessageTemplate" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "purpose" "TemplatePurpose" NOT NULL,
    "channel" "Channel" NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "metaTemplateName" TEXT,
    "metaLanguage" TEXT,
    "metaStatus" "TemplateApproval" NOT NULL DEFAULT 'NOT_SUBMITTED',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MessageTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessageTemplateVersion" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "createdById" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MessageTemplateVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowUpRule" (
    "id" TEXT NOT NULL,
    "kind" "FollowUpRuleKind" NOT NULL,
    "dayOffset" INTEGER NOT NULL,
    "templatePurpose" "TemplatePurpose",
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FollowUpRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AiAnalysis_messageId_key" ON "AiAnalysis"("messageId");

-- CreateIndex
CREATE INDEX "AiAnalysis_leadId_createdAt_idx" ON "AiAnalysis"("leadId", "createdAt");

-- CreateIndex
CREATE INDEX "AiAnalysis_createdAt_idx" ON "AiAnalysis"("createdAt");

-- CreateIndex
CREATE INDEX "AiDraft_status_createdAt_idx" ON "AiDraft"("status", "createdAt");

-- CreateIndex
CREATE INDEX "AiDraft_leadId_createdAt_idx" ON "AiDraft"("leadId", "createdAt");

-- CreateIndex
CREATE INDEX "KnowledgeItem_approved_active_category_idx" ON "KnowledgeItem"("approved", "active", "category");

-- CreateIndex
CREATE UNIQUE INDEX "MessageTemplate_name_key" ON "MessageTemplate"("name");

-- CreateIndex
CREATE INDEX "MessageTemplate_purpose_channel_language_idx" ON "MessageTemplate"("purpose", "channel", "language");

-- CreateIndex
CREATE UNIQUE INDEX "MessageTemplateVersion_templateId_version_key" ON "MessageTemplateVersion"("templateId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "FollowUpRule_kind_dayOffset_key" ON "FollowUpRule"("kind", "dayOffset");

-- AddForeignKey
ALTER TABLE "AiAnalysis" ADD CONSTRAINT "AiAnalysis_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiDraft" ADD CONSTRAINT "AiDraft_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageTemplateVersion" ADD CONSTRAINT "MessageTemplateVersion_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "MessageTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Default follow-up schedule (editable in Settings › AI Assistant).
INSERT INTO "FollowUpRule" ("id", "kind", "dayOffset", "templatePurpose", "active", "updatedAt") VALUES
  ('fur_noreply_1',  'NO_REPLY',     1,  'FOLLOW_UP',     true, CURRENT_TIMESTAMP),
  ('fur_noreply_3',  'NO_REPLY',     3,  'FOLLOW_UP',     true, CURRENT_TIMESTAMP),
  ('fur_noreply_7',  'NO_REPLY',     7,  'FOLLOW_UP',     true, CURRENT_TIMESTAMP),
  ('fur_noreply_14', 'NO_REPLY',     14, 'FOLLOW_UP',     true, CURRENT_TIMESTAMP),
  ('fur_dormant_15', 'MARK_DORMANT', 15, NULL,            true, CURRENT_TIMESTAMP),
  ('fur_dead_30',    'MARK_DEAD',    30, NULL,            true, CURRENT_TIMESTAMP),
  ('fur_reengage_30','RE_ENGAGE',    30, 'RE_ENGAGEMENT', true, CURRENT_TIMESTAMP),
  ('fur_reengage_60','RE_ENGAGE',    60, 'RE_ENGAGEMENT', true, CURRENT_TIMESTAMP),
  ('fur_reengage_90','RE_ENGAGE',    90, 'RE_ENGAGEMENT', true, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;
