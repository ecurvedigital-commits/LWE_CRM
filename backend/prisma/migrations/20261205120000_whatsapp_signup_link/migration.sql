CREATE TABLE "WhatsAppSignupLink" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsAppSignupLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WhatsAppSignupLink_tokenHash_key" ON "WhatsAppSignupLink"("tokenHash");
CREATE INDEX "WhatsAppSignupLink_expiresAt_idx" ON "WhatsAppSignupLink"("expiresAt");

ALTER TABLE "WhatsAppSignupLink" ADD CONSTRAINT "WhatsAppSignupLink_createdById_fkey"
FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
