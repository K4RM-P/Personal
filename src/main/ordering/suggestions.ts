import type { PrismaClient } from '@prisma/client'
import {
  autoOrderExclusion,
  avgDailySales,
  computeAutoRule,
  OPEN_ON_ORDER_STATUSES,
  pickSupplierItem,
  suggestQuantity
} from '../../shared/ordering'
import { getSetting } from '../db/queries/settingsQueries'

export interface SuggestionLine {
  productId: number
  name: string
  sku: string
  barcode: string | null
  supplierId: number
  supplierItemId: number
  supplierItemNumber: string
  upc: string | null
  onHand: number
  onOrder: number
  sold7: number
  sold28: number
  mode: string
  minQty: number
  maxQty: number
  packSize: number
  /** selling units */
  suggestedQty: number
  unitCostCents: number
  lineTotalCents: number
}
export interface SuggestionGroup {
  supplierId: number
  supplierName: string
  lines: SuggestionLine[]
  totalCents: number
}
export interface ExcludedItem {
  productId: number
  name: string
  reason: string
}
export interface SuggestionResult {
  groups: SuggestionGroup[]
  excluded: ExcludedItem[]
  /** Items that hit their reorder point but have no supplier link */
  unlinked: { productId: number; name: string }[]
}

const PENDING_STATUSES = ['DRAFT', 'APPROVED', ...OPEN_ON_ORDER_STATUSES]

/** Units on open (not yet received) POs per product, in each. Drafts count so reruns never double up. */
export async function onOrderEach(db: PrismaClient): Promise<Map<number, number>> {
  const lines = await db.purchaseOrderLine.findMany({
    where: { closedShort: false, po: { status: { in: PENDING_STATUSES } } },
    select: { productId: true, qtyOrdered: true, qtyReceived: true, packSize: true }
  })
  const m = new Map<number, number>()
  for (const l of lines) {
    const out = Math.max(0, l.qtyOrdered - l.qtyReceived) * l.packSize
    m.set(l.productId, (m.get(l.productId) ?? 0) + out)
  }
  return m
}

async function soldSince(db: PrismaClient, since: Date): Promise<Map<number, number>> {
  const rows = await db.transactionItem.groupBy({
    by: ['productId'],
    where: {
      isVoided: false,
      productId: { not: null },
      transaction: { status: 'COMPLETED', createdAt: { gte: since } }
    },
    _sum: { quantity: true }
  })
  return new Map(rows.map((r) => [r.productId!, r._sum.quantity ?? 0]))
}

export async function buildSuggestions(
  db: PrismaClient,
  now: Date = new Date()
): Promise<SuggestionResult> {
  const windowDays = Number(await getSetting(db, 'ordering.velocityWindowDays')) || 28
  const safetyDays = Number(await getSetting(db, 'ordering.safetyDays')) || 0
  const cycleDays = Number(await getSetting(db, 'ordering.cycleDays')) || 0
  const cheapest = (await getSetting(db, 'ordering.cheapestSupplier')) === 'true'

  const day = 86_400_000
  const [soldWindow, sold7, sold28, onOrder] = await Promise.all([
    soldSince(db, new Date(now.getTime() - windowDays * day)),
    soldSince(db, new Date(now.getTime() - 7 * day)),
    soldSince(db, new Date(now.getTime() - 28 * day)),
    onOrderEach(db)
  ])

  const rules = await db.reorderRule.findMany({
    where: { enabled: true, product: { discontinued: false } },
    include: {
      product: {
        include: { supplierItems: { include: { supplier: true } } }
      }
    }
  })

  // Catalogue DINs for items whose link did not carry one.
  const nums = rules.map((r) => r.product.sourceItemNumber).filter((n): n is string => !!n)
  const catDin = new Map<string, string | null>()
  for (let i = 0; i < nums.length; i += 500) {
    const cps = await db.catalogProduct.findMany({
      where: { itemNumber: { in: nums.slice(i, i + 500) }, importBatch: { isActive: true } },
      select: { itemNumber: true, din: true }
    })
    for (const c of cps) catDin.set(c.itemNumber, c.din)
  }

  const groups = new Map<number, SuggestionGroup>()
  const excluded: ExcludedItem[] = []
  const unlinked: { productId: number; name: string }[] = []

  for (const r of rules) {
    const p = r.product
    const live = p.supplierItems.filter((s) => s.supplier.active)
    const chosen = pickSupplierItem(live, cheapest)
    const onHand = p.currentOnHand
    const pending = onOrder.get(p.id) ?? 0

    let minQty = r.minQty
    let maxQty = r.maxQty
    if (r.mode === 'AUTO') {
      const lead = chosen?.supplier.leadTimeDays ?? 1
      ;({ minQty, maxQty } = computeAutoRule({
        avgDaily: avgDailySales(soldWindow.get(p.id) ?? 0, windowDays),
        leadTimeDays: lead,
        safetyDays,
        cycleDays
      }))
    }
    const pack = chosen?.packSize ?? 1
    const qty = suggestQuantity({ onHand, onOrder: pending, minQty, maxQty, packSize: pack })
    if (qty <= 0) continue
    if (!chosen) {
      unlinked.push({ productId: p.id, name: p.name })
      continue
    }
    const reason = autoOrderExclusion({
      productControlled: p.isControlled,
      itemControlled: chosen.isControlled,
      din: chosen.din ?? (p.sourceItemNumber ? catDin.get(p.sourceItemNumber) : null),
      dinOrderingAllowed: p.dinOrderingAllowed
    })
    if (reason) {
      excluded.push({ productId: p.id, name: p.name, reason })
      continue
    }
    const line: SuggestionLine = {
      productId: p.id,
      name: p.name,
      sku: p.sku,
      barcode: p.barcode,
      supplierId: chosen.supplierId,
      supplierItemId: chosen.id,
      supplierItemNumber: chosen.supplierItemNumber,
      upc: chosen.upc,
      onHand,
      onOrder: pending,
      sold7: sold7.get(p.id) ?? 0,
      sold28: sold28.get(p.id) ?? 0,
      mode: r.mode,
      minQty,
      maxQty,
      packSize: pack,
      suggestedQty: qty,
      unitCostCents: chosen.costCents,
      lineTotalCents: qty * chosen.costCents
    }
    const g = groups.get(chosen.supplierId) ?? {
      supplierId: chosen.supplierId,
      supplierName: chosen.supplier.name,
      lines: [],
      totalCents: 0
    }
    g.lines.push(line)
    g.totalCents += line.lineTotalCents
    groups.set(chosen.supplierId, g)
  }
  const list = [...groups.values()].sort((a, b) => a.supplierName.localeCompare(b.supplierName))
  for (const g of list) g.lines.sort((a, b) => a.name.localeCompare(b.name))
  return { groups: list, excluded, unlinked }
}
