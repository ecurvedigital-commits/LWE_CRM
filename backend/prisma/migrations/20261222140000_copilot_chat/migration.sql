-- CreateTable
CREATE TABLE "CopilotChat" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT,
    "messages" JSONB NOT NULL DEFAULT '[]',
    "pending" JSONB,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "costUsd" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CopilotChat_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CopilotChat_userId_updatedAt_idx" ON "CopilotChat"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "CopilotChat_createdAt_idx" ON "CopilotChat"("createdAt");

