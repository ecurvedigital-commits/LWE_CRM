-- CreateEnum
CREATE TYPE "AutomationTrigger" AS ENUM ('LEAD_CREATED', 'LEAD_STATUS_CHANGED', 'LEAD_UNTOUCHED', 'MESSAGE_RECEIVED', 'PLAN_SHARED', 'PLAN_VIEWED', 'PLAN_EXPIRING', 'PLAN_DECIDED', 'ARRIVAL_CONFIRMED', 'ARRIVAL_STATUS_CHANGED', 'HOSPITAL_REQUEST_RESPONDED', 'PAYMENT_RECEIVED', 'PAYMENT_DUE', 'REFUND_PROCESSED', 'PARTNER_ENTRY_DUE', 'FEEDBACK_SUBMITTED', 'MANUAL_BROADCAST', 'SCHEDULED_DAILY');

-- CreateEnum
CREATE TYPE "AutomationRunStatus" AS ENUM ('SUCCESS', 'SKIPPED', 'FAILED', 'DRY_RUN', 'PARTIAL', 'PENDING_APPROVAL');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED');

-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "sensitiveCase" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "automationSource" TEXT;

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "cancelReason" TEXT,
ADD COLUMN     "entityId" TEXT,
ADD COLUMN     "entityType" TEXT,
ADD COLUMN     "ruleId" TEXT;

-- AlterTable
ALTER TABLE "MessageTemplate" ADD COLUMN     "automationKey" TEXT;

-- CreateTable
CREATE TABLE "AutomationRule" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "trigger" "AutomationTrigger" NOT NULL,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "conditions" JSONB NOT NULL DEFAULT '{}',
    "actions" JSONB NOT NULL DEFAULT '[]',
    "delayMinutes" INTEGER NOT NULL DEFAULT 0,
    "requireApproval" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutomationRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationRun" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "ruleId" TEXT,
    "jobId" TEXT,
    "trigger" TEXT NOT NULL,
    "entityType" TEXT,
    "entityId" TEXT,
    "leadId" TEXT,
    "status" "AutomationRunStatus" NOT NULL,
    "reason" TEXT,
    "summary" TEXT NOT NULL,
    "details" JSONB,
    "error" TEXT,
    "durationMs" INTEGER,
    "dryRun" BOOLEAN NOT NULL DEFAULT false,
    "costUsd" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutomationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationApproval" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "leadId" TEXT,
    "title" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "secretPayload" TEXT,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "requestedById" TEXT,
    "requestedByRunId" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "note" TEXT,
    "result" JSONB,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutomationApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "config" JSONB NOT NULL DEFAULT '{}',
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutomationSettings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AutomationRule_key_key" ON "AutomationRule"("key");

-- CreateIndex
CREATE INDEX "AutomationRule_trigger_isActive_priority_idx" ON "AutomationRule"("trigger", "isActive", "priority");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationRun_idempotencyKey_key" ON "AutomationRun"("idempotencyKey");

-- CreateIndex
CREATE INDEX "AutomationRun_createdAt_idx" ON "AutomationRun"("createdAt");

-- CreateIndex
CREATE INDEX "AutomationRun_status_createdAt_idx" ON "AutomationRun"("status", "createdAt");

-- CreateIndex
CREATE INDEX "AutomationRun_entityType_entityId_idx" ON "AutomationRun"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "AutomationRun_leadId_createdAt_idx" ON "AutomationRun"("leadId", "createdAt");

-- CreateIndex
CREATE INDEX "AutomationRun_ruleId_createdAt_idx" ON "AutomationRun"("ruleId", "createdAt");

-- CreateIndex
CREATE INDEX "AutomationApproval_status_createdAt_idx" ON "AutomationApproval"("status", "createdAt");

-- CreateIndex
CREATE INDEX "AutomationApproval_leadId_idx" ON "AutomationApproval"("leadId");

-- CreateIndex
CREATE INDEX "AutomationApproval_kind_entityId_idx" ON "AutomationApproval"("kind", "entityId");

-- CreateIndex
CREATE INDEX "Job_entityType_entityId_status_idx" ON "Job"("entityType", "entityId", "status");

-- CreateIndex
CREATE INDEX "MessageTemplate_automationKey_channel_language_idx" ON "MessageTemplate"("automationKey", "channel", "language");

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "AutomationRule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationRun" ADD CONSTRAINT "AutomationRun_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "AutomationRule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

