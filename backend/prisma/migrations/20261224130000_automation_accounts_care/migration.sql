-- CreateEnum
CREATE TYPE "HospitalRequestKind" AS ENUM ('OPINION_ESTIMATE', 'VISA_INVITATION', 'ADMISSION');

-- CreateEnum
CREATE TYPE "HospitalRequestStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'SENT', 'RESPONDED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "PaymentDueStatus" AS ENUM ('OPEN', 'PARTIALLY_PAID', 'PAID', 'CANCELLED', 'WAIVED');

-- CreateEnum
CREATE TYPE "PaymentDirection" AS ENUM ('RECEIVED', 'REFUND');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'PROCESSED', 'FAILED');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('WIRE', 'CARD', 'UPI', 'CASH', 'MONEY_TRANSFER', 'OTHER');

-- CreateEnum
CREATE TYPE "Payee" AS ENUM ('COMPANY', 'HOSPITAL');

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'ISSUED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PartnerEntryKind" AS ENUM ('HOSPITAL_COMMISSION_RECEIVABLE', 'VENDOR_PAYABLE');

-- CreateEnum
CREATE TYPE "PartnerEntryStatus" AS ENUM ('OPEN', 'SETTLED', 'WRITTEN_OFF');

-- AlterEnum
ALTER TYPE "DocumentType" ADD VALUE 'RECEIPT';

-- AlterTable
ALTER TABLE "VisaInvitationLetter" ADD COLUMN     "requestedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PatientArrival" ADD COLUMN     "checklistCreatedAt" TIMESTAMP(3),
ADD COLUMN     "dischargedAt" TIMESTAMP(3),
ADD COLUMN     "flightNumber" TEXT,
ADD COLUMN     "pickupDriverName" TEXT,
ADD COLUMN     "pickupDriverPhone" TEXT,
ADD COLUMN     "pickupPoint" TEXT,
ADD COLUMN     "pickupTime" TIMESTAMP(3),
ADD COLUMN     "pickupVehicleNumber" TEXT;

-- CreateTable
CREATE TABLE "HospitalRequest" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "hospitalId" TEXT NOT NULL,
    "kind" "HospitalRequestKind" NOT NULL,
    "status" "HospitalRequestStatus" NOT NULL DEFAULT 'DRAFT',
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "toEmail" TEXT NOT NULL,
    "conversationId" TEXT,
    "documentIds" TEXT[],
    "requestedAt" TIMESTAMP(3),
    "respondedAt" TIMESTAMP(3),
    "requestedById" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HospitalRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentDue" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "payee" "Payee" NOT NULL DEFAULT 'COMPANY',
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "amount" DECIMAL(14,2) NOT NULL,
    "dueDate" DATE NOT NULL,
    "status" "PaymentDueStatus" NOT NULL DEFAULT 'OPEN',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentDue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "dueId" TEXT,
    "direction" "PaymentDirection" NOT NULL DEFAULT 'RECEIVED',
    "status" "PaymentStatus" NOT NULL DEFAULT 'PROCESSED',
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "amount" DECIMAL(14,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "reference" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "receiptNo" TEXT,
    "receiptDocumentId" TEXT,
    "recordedById" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Invoice" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "invoiceNo" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "lines" JSONB NOT NULL DEFAULT '[]',
    "subtotal" DECIMAL(14,2) NOT NULL,
    "taxLabel" TEXT,
    "taxRatePercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "taxAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(14,2) NOT NULL,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'DRAFT',
    "issuedAt" TIMESTAMP(3),
    "documentId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerLedgerEntry" (
    "id" TEXT NOT NULL,
    "kind" "PartnerEntryKind" NOT NULL,
    "leadId" TEXT,
    "hospitalId" TEXT,
    "vendorName" TEXT,
    "description" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "amount" DECIMAL(14,2) NOT NULL,
    "dueDate" DATE NOT NULL,
    "status" "PartnerEntryStatus" NOT NULL DEFAULT 'OPEN',
    "settledAt" TIMESTAMP(3),
    "reference" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HospitalRequest_leadId_idx" ON "HospitalRequest"("leadId");

-- CreateIndex
CREATE INDEX "HospitalRequest_hospitalId_status_idx" ON "HospitalRequest"("hospitalId", "status");

-- CreateIndex
CREATE INDEX "PaymentDue_leadId_idx" ON "PaymentDue"("leadId");

-- CreateIndex
CREATE INDEX "PaymentDue_status_dueDate_idx" ON "PaymentDue"("status", "dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_receiptNo_key" ON "Payment"("receiptNo");

-- CreateIndex
CREATE INDEX "Payment_leadId_receivedAt_idx" ON "Payment"("leadId", "receivedAt");

-- CreateIndex
CREATE INDEX "Payment_direction_status_idx" ON "Payment"("direction", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_invoiceNo_key" ON "Invoice"("invoiceNo");

-- CreateIndex
CREATE INDEX "Invoice_leadId_idx" ON "Invoice"("leadId");

-- CreateIndex
CREATE INDEX "PartnerLedgerEntry_status_dueDate_idx" ON "PartnerLedgerEntry"("status", "dueDate");

-- AddForeignKey
ALTER TABLE "HospitalRequest" ADD CONSTRAINT "HospitalRequest_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HospitalRequest" ADD CONSTRAINT "HospitalRequest_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentDue" ADD CONSTRAINT "PaymentDue_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_dueId_fkey" FOREIGN KEY ("dueId") REFERENCES "PaymentDue"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerLedgerEntry" ADD CONSTRAINT "PartnerLedgerEntry_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerLedgerEntry" ADD CONSTRAINT "PartnerLedgerEntry_hospitalId_fkey" FOREIGN KEY ("hospitalId") REFERENCES "Hospital"("id") ON DELETE SET NULL ON UPDATE CASCADE;

