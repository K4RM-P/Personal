-- Self-serve setup: customer import batches and practice sales. Additive only.
ALTER TABLE "Customer" ADD COLUMN "importBatchId" INTEGER;
ALTER TABLE "CreditLedgerEntry" ADD COLUMN "importBatchId" INTEGER;

CREATE TABLE "CustomerImportBatch" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "fileName" TEXT NOT NULL,
    "customerCount" INTEGER NOT NULL DEFAULT 0,
    "createdByUserId" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneAt" DATETIME
);

CREATE TABLE "PracticeSale" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "totalCents" INTEGER NOT NULL DEFAULT 0,
    "data" TEXT NOT NULL DEFAULT '{}',
    "userId" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
