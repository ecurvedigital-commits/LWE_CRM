ALTER TABLE "Lead" ADD COLUMN "hospitalId" TEXT;

CREATE INDEX "Lead_hospitalId_idx" ON "Lead"("hospitalId");

ALTER TABLE "Lead" ADD CONSTRAINT "Lead_hospitalId_fkey"
FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE SET NULL ON UPDATE CASCADE;
