/* eslint-disable @typescript-eslint/explicit-function-return-type -- Prisma query results are inferred */
import type { PrismaClient } from '@prisma/client'
import { avgDailySales, OPEN_ON_ORDER_STATUSES } from '../../shared/ordering'

const DAY = 86_400_000

export async function openPoReport(db: PrismaClient) {
  const pos = await db.purchaseOrder.findMany({
    where: { status: { in: ['DRAFT', 'APPROVED', ...OPEN_ON_ORDER_STATUSES, 'FAILED'] } },
    include: { supplier: { select: { name: true } }, _count: { select: { lines: true } } },
    orderBy: { createdAt: 'desc' }
  })
  return pos.map((p) => ({
    id: p.id,
    poNumber: p.poNumber,
    supplier: p.supplier.name,
    status: p.status,
    lines: p._count.lines,
    totalCents: p.totalCents,
    createdAt: p.createdAt,
    sentAt: p.sentAt
  }))
}

export async function backorderReport(db: PrismaClient) {
  const lines = await db.purchaseOrderLine.findMany({
    where: {
      qtyBackordered: { gt: 0 },
      closedShort: false,
      po: { status: { notIn: ['CANCELLED'] } }
    },
    include: { po: { select: { poNumber: true, supplier: { select: { name: true } } } } }
  })
  return lines.map((l) => ({
    poNumber: l.po.poNumber,
    supplier: l.po.supplier.name,
    itemNumber: l.supplierItemNumber,
    description: l.description,
    qtyBackordered: l.qtyBackordered,
    valueCents: l.qtyBackordered * l.unitCostCents
  }))
}

export async function purchasesBySupplier(db: PrismaClient, from: Date, to: Date) {
  const receipts = await db.goodsReceipt.findMany({
    where: { createdAt: { gte: from, lt: to } },
    include: { lines: true }
  })
  const suppliers = new Map((await db.supplier.findMany()).map((s) => [s.id, s.name]))
  const totals = new Map<number, { spendCents: number; receipts: number }>()
  for (const r of receipts) {
    const t = totals.get(r.supplierId) ?? { spendCents: 0, receipts: 0 }
    t.receipts++
    t.spendCents += r.lines.reduce((s, l) => s + l.qtySellingUnits * l.unitCostCents, 0)
    totals.set(r.supplierId, t)
  }
  return [...totals.entries()].map(([id, t]) => ({
    supplierId: id,
    supplier: suppliers.get(id) ?? '',
    ...t
  }))
}

export async function costChangeReport(db: PrismaClient, from: Date, to: Date) {
  const rows = await db.supplierCostChange.findMany({
    where: { createdAt: { gte: from, lt: to } },
    orderBy: { createdAt: 'desc' }
  })
  const products = new Map(
    (
      await db.product.findMany({
        where: { id: { in: rows.map((r) => r.productId) } },
        select: { id: true, name: true }
      })
    ).map((p) => [p.id, p.name])
  )
  return rows.map((r) => ({
    at: r.createdAt,
    product: products.get(r.productId) ?? '',
    oldCostCents: r.oldCostCents,
    newCostCents: r.newCostCents,
    deltaCents: r.newCostCents - r.oldCostCents,
    source: r.source,
    reference: r.reference
  }))
}

export async function stockValueAtCost(db: PrismaClient) {
  const products = await db.product.findMany({
    where: { currentOnHand: { gt: 0 } },
    select: { costCents: true, currentOnHand: true }
  })
  return {
    units: products.reduce((s, p) => s + p.currentOnHand, 0),
    valueCents: products.reduce((s, p) => s + p.costCents * p.currentOnHand, 0)
  }
}

/** In stock, but nothing sold for N days (default 60). */
export async function overstockReport(db: PrismaClient, days = 60, now = new Date()) {
  const since = new Date(now.getTime() - days * DAY)
  const sold = await db.transactionItem.findMany({
    where: {
      isVoided: false,
      productId: { not: null },
      transaction: { status: 'COMPLETED', createdAt: { gte: since } }
    },
    select: { productId: true },
    distinct: ['productId']
  })
  const soldIds = new Set(sold.map((s) => s.productId))
  const stocked = await db.product.findMany({
    where: { currentOnHand: { gt: 0 }, excludeFromCatalog: false },
    select: { id: true, name: true, currentOnHand: true, costCents: true }
  })
  return stocked
    .filter((p) => !soldIds.has(p.id))
    .map((p) => ({
      productId: p.id,
      name: p.name,
      onHand: p.currentOnHand,
      valueCents: p.costCents * p.currentOnHand
    }))
    .sort((a, b) => b.valueCents - a.valueCents)
}

/**
 * Lost-sales estimate: days at zero stock x average daily sales (last 28 days).
 * Zero days come from Product.zeroStockDays (banked) plus the current stock-out in progress.
 */
export async function lostSalesEstimate(db: PrismaClient, now = new Date()) {
  const products = await db.product.findMany({
    where: { OR: [{ zeroStockDays: { gt: 0 } }, { stockZeroSince: { not: null } }] },
    select: { id: true, name: true, priceCents: true, zeroStockDays: true, stockZeroSince: true }
  })
  const since = new Date(now.getTime() - 28 * DAY)
  const sold = await db.transactionItem.groupBy({
    by: ['productId'],
    where: {
      isVoided: false,
      productId: { in: products.map((p) => p.id) },
      transaction: { status: 'COMPLETED', createdAt: { gte: since } }
    },
    _sum: { quantity: true }
  })
  const soldBy = new Map(sold.map((s) => [s.productId!, s._sum.quantity ?? 0]))
  return products
    .map((p) => {
      const open = p.stockZeroSince
        ? Math.max(0, Math.floor((now.getTime() - p.stockZeroSince.getTime()) / DAY))
        : 0
      const days = p.zeroStockDays + open
      const avg = avgDailySales(soldBy.get(p.id) ?? 0, 28)
      const units = Math.round(days * avg * 100) / 100
      return {
        productId: p.id,
        name: p.name,
        daysAtZero: days,
        avgDaily: avg,
        lostUnits: units,
        lostCents: Math.round(units * p.priceCents)
      }
    })
    .filter((r) => r.daysAtZero > 0)
    .sort((a, b) => b.lostCents - a.lostCents)
}

export async function orderingDashboard(db: PrismaClient) {
  const [drafts, out, back] = await Promise.all([
    db.purchaseOrder.count({ where: { status: 'DRAFT' } }),
    db.purchaseOrder.count({
      where: { status: { in: ['SENT', 'ACKNOWLEDGED', 'PARTIALLY_RECEIVED', 'UNKNOWN'] } }
    }),
    db.purchaseOrderLine.count({
      where: { qtyBackordered: { gt: 0 }, closedShort: false, po: { status: { not: 'CANCELLED' } } }
    })
  ])
  return { drafts, ordersOut: out, backorders: back }
}
