import type { Db } from './types'

/**
 * Single place that changes Product.currentOnHand. Clamps at zero and keeps the stock-out
 * clock (stockZeroSince / zeroStockDays) that the lost-sales report needs.
 * `record` writes an InventoryAdjustment row (receiving, counts); per-sale decrements skip it.
 */
export async function applyStockDelta(
  db: Db,
  productId: number,
  delta: number,
  opts: { reason?: string; userId?: number | null; record?: boolean; now?: Date } = {}
): Promise<number> {
  const p = await db.product.findUnique({
    where: { id: productId },
    select: { currentOnHand: true, stockZeroSince: true, zeroStockDays: true }
  })
  if (!p) throw new Error(`Product ${productId} not found`)
  const now = opts.now ?? new Date()
  const next = Math.max(0, p.currentOnHand + delta)
  const data: {
    currentOnHand: number
    stockZeroSince?: Date | null
    zeroStockDays?: number
  } = { currentOnHand: next }
  if (next <= 0 && !p.stockZeroSince) data.stockZeroSince = now
  if (next > 0 && p.stockZeroSince) {
    const days = Math.max(0, Math.floor((now.getTime() - p.stockZeroSince.getTime()) / 86_400_000))
    data.zeroStockDays = p.zeroStockDays + days
    data.stockZeroSince = null
  }
  await db.product.update({ where: { id: productId }, data })
  if (opts.record) {
    await db.inventoryAdjustment.create({
      data: {
        productId,
        quantityDelta: next - p.currentOnHand,
        reason: opts.reason ?? 'adjustment',
        adjustedByUserId: opts.userId ?? null
      }
    })
  }
  return next
}

export async function isStockTrackingOn(db: Db): Promise<boolean> {
  const row = await db.setting.findUnique({ where: { key: 'inventory.trackStockOnSale' } })
  return row?.value === 'true'
}
