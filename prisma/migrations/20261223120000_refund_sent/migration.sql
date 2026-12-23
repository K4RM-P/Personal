-- When a manager marked an e-transfer refund as sent, and who did. Existing refunds keep both
-- columns empty: completed ones still count on the day they were made, pending ones stay pending.
ALTER TABLE "Refund" ADD COLUMN "sentAt" DATETIME;
ALTER TABLE "Refund" ADD COLUMN "sentByUserId" INTEGER;
