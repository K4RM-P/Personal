-- Payment terminal framework: persisted transaction state machine + receipt fields on tenders.
ALTER TABLE "TransactionTender" ADD COLUMN "cardBrand" TEXT;
ALTER TABLE "TransactionTender" ADD COLUMN "entryMethod" TEXT;
ALTER TABLE "TransactionTender" ADD COLUMN "authCode" TEXT;
ALTER TABLE "TransactionTender" ADD COLUMN "emvAid" TEXT;
ALTER TABLE "TransactionTender" ADD COLUMN "emvAppLabel" TEXT;
ALTER TABLE "TransactionTender" ADD COLUMN "terminalId" TEXT;
ALTER TABLE "TransactionTender" ADD COLUMN "paymentAttemptId" INTEGER;

CREATE TABLE "PaymentAttempt" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "idempotencyKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "terminalId" TEXT,
    "registerId" TEXT NOT NULL,
    "orderRef" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "surchargeCents" INTEGER NOT NULL DEFAULT 0,
    "expectedCardType" TEXT,
    "state" TEXT NOT NULL,
    "requestRef" TEXT,
    "providerTxnId" TEXT,
    "parentAttemptId" INTEGER,
    "refundedCents" INTEGER NOT NULL DEFAULT 0,
    "cardPresent" BOOLEAN NOT NULL DEFAULT false,
    "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
    "cardBrand" TEXT,
    "cardLast4" TEXT,
    "cardKind" TEXT,
    "entryMethod" TEXT,
    "authCode" TEXT,
    "emvAid" TEXT,
    "emvAppLabel" TEXT,
    "emvJson" TEXT,
    "failureReason" TEXT,
    "manualResolutionNote" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "completedAt" DATETIME
);

CREATE UNIQUE INDEX "PaymentAttempt_idempotencyKey_key" ON "PaymentAttempt"("idempotencyKey");
CREATE INDEX "PaymentAttempt_registerId_state_idx" ON "PaymentAttempt"("registerId", "state");
CREATE INDEX "PaymentAttempt_parentAttemptId_idx" ON "PaymentAttempt"("parentAttemptId");
CREATE INDEX "PaymentAttempt_orderRef_idx" ON "PaymentAttempt"("orderRef");

CREATE TABLE "PaymentAttemptEvent" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "attemptId" INTEGER NOT NULL,
    "fromState" TEXT,
    "toState" TEXT NOT NULL,
    "note" TEXT,
    "rawJson" TEXT,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PaymentAttemptEvent_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "PaymentAttempt" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "PaymentAttemptEvent_attemptId_idx" ON "PaymentAttemptEvent"("attemptId");
