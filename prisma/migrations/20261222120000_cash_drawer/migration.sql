-- CreateTable
CREATE TABLE "DrawerEvent" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "reason" TEXT NOT NULL,
    "userId" INTEGER,
    "referenceId" TEXT,
    "note" TEXT,
    "transport" TEXT NOT NULL DEFAULT '',
    "ok" BOOLEAN NOT NULL,
    "message" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "DrawerEvent_createdAt_idx" ON "DrawerEvent"("createdAt");

-- CreateIndex
CREATE INDEX "DrawerEvent_reason_createdAt_idx" ON "DrawerEvent"("reason", "createdAt");
