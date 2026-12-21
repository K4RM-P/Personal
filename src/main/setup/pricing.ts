import type { PrismaClient } from '@prisma/client'
import type { PricingTier } from '../../shared/pricingEngine'
import type { PricingMode } from '../../shared/setup'
import { saveAllPricingTiers } from '../db/queries/posQueries'

/**
 * Applies the setup wizard's pricing choice.
 * Supplier retail = no tiers: catalogue items sell at the supplier's list price and are marked
 * "fallback pinned", so choosing markup tiers later picks them up again. Manual prices are kept.
 */
export async function applyPricing(
  db: PrismaClient,
  input: { mode: PricingMode; tiers: PricingTier[] }
): Promise<void> {
  if (input.mode === 'tiers') {
    if (input.tiers.length === 0) throw new Error('Add at least one cost range.')
    for (const t of input.tiers) {
      const ok =
        Number.isInteger(t.minCostCents) &&
        t.minCostCents >= 0 &&
        (t.maxCostCents === null ||
          (Number.isInteger(t.maxCostCents) && t.maxCostCents >= t.minCostCents)) &&
        Number.isFinite(t.markupPercent) &&
        t.markupPercent >= 0
      if (!ok) throw new Error('Check the cost ranges and markups.')
    }
    await saveAllPricingTiers(db, input.tiers)
    return
  }
  await db.$transaction([
    db.pricingTier.deleteMany(),
    db.$executeRawUnsafe(`
      UPDATE "Product" SET
        "priceCents" = (SELECT cp."listPriceCents" FROM "CatalogProduct" cp
          JOIN "CatalogImportBatch" b ON b."id" = cp."importBatchId"
          WHERE b."isActive" = 1 AND cp."itemNumber" = "Product"."sourceItemNumber"
            AND cp."listPriceCents" > 0 LIMIT 1),
        "isPinned" = 1, "fallbackPinned" = 1
      WHERE "origin" = 'CATALOG' AND ("isPinned" = 0 OR "fallbackPinned" = 1)
        AND EXISTS (SELECT 1 FROM "CatalogProduct" cp
          JOIN "CatalogImportBatch" b ON b."id" = cp."importBatchId"
          WHERE b."isActive" = 1 AND cp."itemNumber" = "Product"."sourceItemNumber"
            AND cp."listPriceCents" > 0)`)
  ])
}
