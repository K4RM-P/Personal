import { PrismaClient } from '@prisma/client'
import type {
  SalesSummary,
  TopItemRow,
  SlowItemRow,
  DailySalesRow,
  TenderBreakdownRow,
  CashierTotalRow,
  InventoryValuation,
  InventoryValuationRow,
  CreditHealthSummary,
  AlertsSummary,
  DashboardData,
  CustomerActivityRow,
  CustomerDebtReport,
  CustomerDebtRow,
  CompleteProductSaleRow
} from '../../../shared/types'
import type { Transaction, TransactionItem } from '@prisma/client'
import { getCreditSettings } from './customerQueries'

// ---------------------------------------------------------------------------
// In-memory cache (spec §10): 30s TTL, configurable via REPORTS_CACHE_TTL_MS.
// Prevents DB thrashing on rapid clicks. Money is never rounded until display,
// so cached values are exact integer cents.
// ---------------------------------------------------------------------------

const CACHE_TTL_MS = Number(process.env.REPORTS_CACHE_TTL_MS ?? 30_000)

interface CacheEntry {
  value: unknown
  expiresAt: number
}

const cache = new Map<string, CacheEntry>()

function getCached<T>(key: string): T | undefined {
  const entry = cache.get(key)
  if (!entry) return undefined
  if (Date.now() > entry.expiresAt) {
    cache.delete(key)
    return undefined
  }
  return entry.value as T
}

function setCached<T>(key: string, value: T): void {
  cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS })
}

/** Clear the entire report cache (e.g. after a sale completes). */
export function clearReportCache(): void {
  cache.clear()
}

// ---------------------------------------------------------------------------
// Date helpers — all reporting is in the pharmacy's local timezone, not UTC.
// Daily breakdowns group by the local calendar date of `createdAt`.
// ---------------------------------------------------------------------------

/** Start of the local day (00:00:00) as a Date. */
export function startOfDay(date: Date): Date {
  const d = new Date(date)
  d.setHours(0, 0, 0, 0)
  return d
}

/** End of the local day (23:59:59.999) as a Date. */
export function endOfDay(date: Date): Date {
  const d = new Date(date)
  d.setHours(23, 59, 59, 999)
  return d
}

/** Start of the current month (1st, 00:00:00) as a Date. */
export function startOfMonth(date: Date): Date {
  const d = new Date(date)
  d.setDate(1)
  d.setHours(0, 0, 0, 0)
  return d
}

/** Local YYYY-MM-DD string from a Date (no UTC conversion). */
export function localDateString(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * Parse a date string from the renderer into a Date, defaulting to now.
 *
 * A bare `YYYY-MM-DD` string (no time/offset) is parsed by `new Date()` as
 * UTC midnight per the ISO 8601 spec — in any timezone behind UTC that lands
 * on the *previous* local calendar day once `startOfDay`/`endOfDay` apply
 * local `setHours`, silently shifting every date-range report back a day.
 * Construct those explicitly in local time instead. Strings that already
 * carry a time or offset (e.g. from `Date.toISOString()`) are left to the
 * normal parser.
 */
export function parseDate(value: string | undefined | null): Date {
  if (!value) return new Date()
  const bareDateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (bareDateMatch) {
    const [, y, m, d] = bareDateMatch
    return new Date(Number(y), Number(m) - 1, Number(d))
  }
  const d = new Date(value)
  return isNaN(d.getTime()) ? new Date() : d
}

// ---------------------------------------------------------------------------
// Query helpers (spec §5) — each is a separate, testable function.
// All monetary values are integer cents; no rounding until final display.
// Voids and manual adjustments are included in totals without special handling.
// ---------------------------------------------------------------------------

/**
 * Sales summary for a date range: gross, net, COGS, margin, transaction count,
 * average transaction value, and new vs. repeat customers.
 *
 * - Gross = sum of totalCents for COMPLETED/REFUNDED sales (saleType NORMAL)
 * - Returns = sum of actual Refund.amountCents (status COMPLETED) whose refund
 *   was *issued* in the period — not inferred from transaction.status, since a
 *   partial refund leaves the parent transaction status COMPLETED and would
 *   otherwise vanish from every report entirely. Attributed to the day the
 *   refund happened, not the day of the original sale.
 * - Net = gross + returns (returns are negative)
 * - COGS = sum of (costCents × quantity) for line items in the period
 * - Margin = net - COGS
 */
export async function getDailySalesSummary(
  db: PrismaClient,
  fromDate: string,
  toDate: string
): Promise<SalesSummary> {
  const cacheKey = `summary:${fromDate}:${toDate}`
  const cached = getCached<SalesSummary>(cacheKey)
  if (cached) return cached

  const from = startOfDay(parseDate(fromDate))
  const to = endOfDay(parseDate(toDate))

  const [transactions, refunds] = await Promise.all([
    db.transaction.findMany({
      where: {
        createdAt: { gte: from, lte: to },
        status: { in: ['COMPLETED', 'REFUNDED'] }
      },
      select: {
        totalCents: true,
        customerId: true,
        items: { select: { isVoided: true, costCents: true, quantity: true } }
      }
    }),
    db.refund.findMany({
      where: {
        createdAt: { gte: from, lte: to },
        status: 'COMPLETED'
      },
      select: { amountCents: true }
    })
  ])

  let grossCents = 0
  let cogsCents = 0
  const customerIds = new Set<number>()

  for (const tx of transactions) {
    grossCents += tx.totalCents
    for (const item of tx.items) {
      if (item.isVoided) continue
      cogsCents += item.costCents * item.quantity
    }
    if (tx.customerId) {
      customerIds.add(tx.customerId)
    }
  }

  const returnsCents = -refunds.reduce((sum, r) => sum + r.amountCents, 0)

  const netCents = grossCents + returnsCents
  const marginCents = netCents - cogsCents
  const transactionCount = transactions.length
  const avgTransactionCents = transactionCount > 0 ? Math.round(netCents / transactionCount) : 0
  const marginPercent = netCents > 0 ? (marginCents / netCents) * 100 : 0

  let newCustomers = 0
  let repeatCustomers = 0
  if (customerIds.size > 0) {
    const customerIdArray = Array.from(customerIds)
    const priorTxCounts = await db.transaction.groupBy({
      by: ['customerId'],
      where: {
        customerId: { in: customerIdArray },
        createdAt: { lt: from }
      },
      _count: { _all: true }
    })
    const hasPrior = new Set(priorTxCounts.map((r) => r.customerId))
    for (const cid of customerIdArray) {
      if (hasPrior.has(cid)) {
        repeatCustomers++
      } else {
        newCustomers++
      }
    }
  }

  const result: SalesSummary = {
    grossCents,
    returnsCents,
    netCents,
    cogsCents,
    marginCents,
    marginPercent,
    transactionCount,
    avgTransactionCents,
    newCustomers,
    repeatCustomers
  }

  setCached(cacheKey, result)
  return result
}

/**
 * Top items by revenue in a date range, ranked descending.
 * Joins with Product for name, category, cost, retail. Computes margin per item.
 */
export async function getTopItems(
  db: PrismaClient,
  fromDate: string,
  toDate: string,
  limit = 10
): Promise<TopItemRow[]> {
  const cacheKey = `topItems:${fromDate}:${toDate}:${limit}`
  const cached = getCached<TopItemRow[]>(cacheKey)
  if (cached) return cached

  const from = startOfDay(parseDate(fromDate))
  const to = endOfDay(parseDate(toDate))

  const grouped = await db.transactionItem.groupBy({
    by: ['productId'],
    where: {
      isVoided: false,
      // DEBT_SETTLEMENT lines have no productId — not a real item to rank.
      productId: { not: null },
      transaction: {
        createdAt: { gte: from, lte: to },
        status: { in: ['COMPLETED', 'REFUNDED'] }
      }
    },
    _sum: {
      quantity: true,
      totalCents: true
    },
    orderBy: {
      _sum: { totalCents: 'desc' }
    },
    take: limit
  })

  if (grouped.length === 0) {
    setCached(cacheKey, [])
    return []
  }

  const groupedWithProduct = grouped.filter(
    (g): g is typeof g & { productId: number } => g.productId !== null
  )
  const productIds = groupedWithProduct.map((g) => g.productId)
  const products = await db.product.findMany({ where: { id: { in: productIds } } })
  const productMap = new Map(products.map((p) => [p.id, p]))

  const result: TopItemRow[] = groupedWithProduct.map((g) => {
    const product = productMap.get(g.productId)
    const quantity = g._sum.quantity ?? 0
    const revenueCents = g._sum.totalCents ?? 0
    const costCents = product?.costCents ?? 0
    const cogsCents = costCents * quantity
    const marginCents = revenueCents - cogsCents
    const marginPercent = revenueCents > 0 ? (marginCents / revenueCents) * 100 : 0
    return {
      productId: g.productId,
      name: product?.name ?? 'Unknown',
      sku: product?.sku ?? '',
      category: product?.categoryCode ?? null,
      costCents,
      retailCents: product?.priceCents ?? 0,
      quantity,
      revenueCents,
      cogsCents,
      marginCents,
      marginPercent
    }
  })

  setCached(cacheKey, result)
  return result
}

/**
 * Slow-moving items: products with < threshold units sold in the period.
 * Sorted by quantity sold ascending. Includes current on-hand and last sold date.
 */
export async function getSlowItems(
  db: PrismaClient,
  fromDate: string,
  toDate: string,
  threshold = 1
): Promise<SlowItemRow[]> {
  const cacheKey = `slowItems:${fromDate}:${toDate}:${threshold}`
  const cached = getCached<SlowItemRow[]>(cacheKey)
  if (cached) return cached

  const from = startOfDay(parseDate(fromDate))
  const to = endOfDay(parseDate(toDate))

  // Every non-discontinued product has to be considered (a slow-item report is
  // inherently a full scan against the threshold), but only the columns this
  // report actually reads need to cross the Prisma boundary — the previous
  // unfiltered findMany() pulled every column (cost, price, barcode, etc.) for
  // all 50k+ catalogue-origin products just to read four fields from each.
  const products = await db.product.findMany({
    where: { discontinued: false },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, sku: true, categoryCode: true, currentOnHand: true }
  })

  const salesCounts = await db.transactionItem.groupBy({
    by: ['productId'],
    where: {
      isVoided: false,
      productId: { not: null },
      transaction: {
        createdAt: { gte: from, lte: to },
        status: { in: ['COMPLETED', 'REFUNDED'] }
      }
    },
    _sum: { quantity: true }
  })

  const salesMap = new Map<number, number>()
  for (const s of salesCounts) {
    if (s.productId === null) continue
    salesMap.set(s.productId, s._sum.quantity ?? 0)
  }

  // Get last sold date for products that had sales
  const productsWithSales = Array.from(salesMap.keys())
  const lastSoldMap = new Map<number, Date>()
  if (productsWithSales.length > 0) {
    const lastSales = await db.transactionItem.findMany({
      where: {
        productId: { in: productsWithSales },
        isVoided: false,
        transaction: {
          createdAt: { gte: from, lte: to },
          status: { in: ['COMPLETED', 'REFUNDED'] }
        }
      },
      select: {
        productId: true,
        transaction: { select: { createdAt: true } }
      },
      orderBy: { transaction: { createdAt: 'desc' } }
    })

    for (const item of lastSales) {
      if (item.productId === null) continue
      const existing = lastSoldMap.get(item.productId)
      const current = item.transaction.createdAt
      if (!existing || current > existing) {
        lastSoldMap.set(item.productId, current)
      }
    }
  }

  const result: SlowItemRow[] = products
    .map((p) => {
      const quantitySold = salesMap.get(p.id) ?? 0
      const lastSold = lastSoldMap.get(p.id)
      return {
        productId: p.id,
        name: p.name,
        sku: p.sku,
        category: p.categoryCode ?? null,
        currentOnHand: p.currentOnHand,
        quantitySold,
        lastSoldAt: lastSold ? lastSold.toISOString() : null
      }
    })
    .filter((r) => r.quantitySold < threshold)
    .sort((a, b) => a.quantitySold - b.quantitySold)

  setCached(cacheKey, result)
  return result
}

/**
 * Daily sales breakdown: one row per local calendar date in the range.
 * Sorted by date descending (most recent first).
 */
export async function getDailySalesBreakdown(
  db: PrismaClient,
  fromDate: string,
  toDate: string
): Promise<DailySalesRow[]> {
  const cacheKey = `daily:${fromDate}:${toDate}`
  const cached = getCached<DailySalesRow[]>(cacheKey)
  if (cached) return cached

  const from = startOfDay(parseDate(fromDate))
  const to = endOfDay(parseDate(toDate))

  const transactions = await db.transaction.findMany({
    where: {
      createdAt: { gte: from, lte: to },
      status: { in: ['COMPLETED', 'REFUNDED'] }
    },
    include: { items: true }
  })

  const byDate = new Map<
    string,
    {
      transactionCount: number
      grossCents: number
      returnsCents: number
      cogsCents: number
    }
  >()

  for (const tx of transactions) {
    const dateKey = localDateString(tx.createdAt)
    const entry = byDate.get(dateKey) ?? {
      transactionCount: 0,
      grossCents: 0,
      returnsCents: 0,
      cogsCents: 0
    }
    entry.transactionCount++
    const isReturn = tx.status === 'REFUNDED' || tx.saleType === 'RETURN'
    if (isReturn) {
      entry.returnsCents -= tx.totalCents
    } else {
      entry.grossCents += tx.totalCents
    }
    for (const item of tx.items) {
      if (item.isVoided) continue
      entry.cogsCents += item.costCents * item.quantity
    }
    byDate.set(dateKey, entry)
  }

  const result: DailySalesRow[] = Array.from(byDate.entries())
    .map(([date, data]) => {
      const netCents = data.grossCents + data.returnsCents
      const marginCents = netCents - data.cogsCents
      const marginPercent = netCents > 0 ? (marginCents / netCents) * 100 : 0
      return {
        date,
        transactionCount: data.transactionCount,
        grossCents: data.grossCents,
        returnsCents: data.returnsCents,
        netCents,
        cogsCents: data.cogsCents,
        marginCents,
        marginPercent
      }
    })
    .sort((a, b) => b.date.localeCompare(a.date))

  setCached(cacheKey, result)
  return result
}

/**
 * Sales by tender type: cash, card, pharmacy credit, points redeemed.
 * Each row has the amount in cents and percentage of net sales.
 */
export async function getSalesByTender(
  db: PrismaClient,
  fromDate: string,
  toDate: string
): Promise<TenderBreakdownRow[]> {
  const cacheKey = `tender:${fromDate}:${toDate}`
  const cached = getCached<TenderBreakdownRow[]>(cacheKey)
  if (cached) return cached

  const from = startOfDay(parseDate(fromDate))
  const to = endOfDay(parseDate(toDate))

  const transactions = await db.transaction.findMany({
    where: {
      createdAt: { gte: from, lte: to },
      status: { in: ['COMPLETED', 'REFUNDED'] }
    }
  })

  let cashCents = 0
  let cardCents = 0
  let creditCents = 0
  const pointsCents = 0

  for (const tx of transactions) {
    const isReturn = tx.status === 'REFUNDED' || tx.saleType === 'RETURN'
    const sign = isReturn ? -1 : 1
    const tabAmount = tx.tabAmountCents ?? 0
    const nonTabAmount = tx.totalCents - tabAmount

    if (tx.tenderType === 'CASH') {
      cashCents += sign * nonTabAmount
    } else if (tx.tenderType === 'CARD') {
      cardCents += sign * nonTabAmount
    } else if (tx.tenderType === 'SPLIT') {
      const cashPortion = Math.max(0, tx.tenderedCents - tx.changeCents)
      const cardPortion = Math.max(0, nonTabAmount - cashPortion)
      cashCents += sign * cashPortion
      cardCents += sign * cardPortion
    }
    if (tabAmount > 0) {
      creditCents += sign * tabAmount
    }
  }

  const total = cashCents + cardCents + creditCents + pointsCents

  const result: TenderBreakdownRow[] = [
    { tender: 'Cash', amountCents: cashCents, percent: total > 0 ? (cashCents / total) * 100 : 0 },
    { tender: 'Card', amountCents: cardCents, percent: total > 0 ? (cardCents / total) * 100 : 0 },
    {
      tender: 'Pharmacy Credit',
      amountCents: creditCents,
      percent: total > 0 ? (creditCents / total) * 100 : 0
    },
    {
      tender: 'Points Redeemed',
      amountCents: pointsCents,
      percent: total > 0 ? (pointsCents / total) * 100 : 0
    }
  ]

  setCached(cacheKey, result)
  return result
}

/**
 * Cashier totals for reconciliation: per-user transaction count, total sales,
 * average transaction, discounts issued, and voids issued.
 */
export async function getCashierTotals(
  db: PrismaClient,
  fromDate: string,
  toDate: string
): Promise<CashierTotalRow[]> {
  const cacheKey = `cashiers:${fromDate}:${toDate}`
  const cached = getCached<CashierTotalRow[]>(cacheKey)
  if (cached) return cached

  const from = startOfDay(parseDate(fromDate))
  const to = endOfDay(parseDate(toDate))

  const transactions = await db.transaction.findMany({
    where: {
      createdAt: { gte: from, lte: to }
    }
  })

  const byUser = new Map<
    number,
    {
      transactionCount: number
      totalSalesCents: number
      discountsCents: number
      voidsCount: number
      voidsCents: number
    }
  >()

  for (const tx of transactions) {
    // Prefer cashierId: it has no FK cascade, so it survives user deletion and
    // keeps historical sales attributed to the original cashier's id.
    const key = tx.cashierId ?? tx.userId ?? 0
    const entry = byUser.get(key) ?? {
      transactionCount: 0,
      totalSalesCents: 0,
      discountsCents: 0,
      voidsCount: 0,
      voidsCents: 0
    }

    if (tx.status === 'VOIDED') {
      entry.voidsCount++
      entry.voidsCents += tx.totalCents
    } else if (tx.status === 'COMPLETED' || tx.status === 'REFUNDED') {
      entry.transactionCount++
      const isReturn = tx.status === 'REFUNDED' || tx.saleType === 'RETURN'
      entry.totalSalesCents += isReturn ? -tx.totalCents : tx.totalCents
      if (tx.discountApplied) {
        entry.discountsCents += tx.discountApplied
      }
    }
    byUser.set(key, entry)
  }

  const userIds = Array.from(byUser.keys()).filter((id) => id !== 0)
  // Only id + name are used below — avoid pulling passwordHash and other
  // unused columns for every cashier on every cashier-totals report.
  const users =
    userIds.length > 0
      ? await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } })
      : []
  const userMap = new Map(users.map((u) => [u.id, u.fullName]))

  const result: CashierTotalRow[] = Array.from(byUser.entries())
    .map(([userId, data]) => ({
      userId: userId === 0 ? null : userId,
      cashierName: userMap.get(userId) ?? 'Unassigned',
      transactionCount: data.transactionCount,
      totalSalesCents: data.totalSalesCents,
      avgTransactionCents:
        data.transactionCount > 0 ? Math.round(data.totalSalesCents / data.transactionCount) : 0,
      discountsCents: data.discountsCents,
      voidsCount: data.voidsCount,
      voidsCents: data.voidsCents
    }))
    .sort((a, b) => b.totalSalesCents - a.totalSalesCents)

  setCached(cacheKey, result)
  return result
}

/**
 * Current inventory valuation at cost and retail, grouped by category.
 * cost value = sum(costCents × currentOnHand), retail value = sum(priceCents × currentOnHand)
 */
export async function getCurrentInventoryValuation(db: PrismaClient): Promise<InventoryValuation> {
  const cacheKey = 'inventoryValuation'
  const cached = getCached<InventoryValuation>(cacheKey)
  if (cached) return cached

  const products = await db.product.findMany({
    where: { discontinued: false },
    select: {
      costCents: true,
      priceCents: true,
      currentOnHand: true,
      categoryCode: true
    }
  })

  const byCategory = new Map<
    string,
    { itemCount: number; costValueCents: number; retailValueCents: number }
  >()

  for (const p of products) {
    const category = p.categoryCode ?? 'Uncategorized'
    const entry = byCategory.get(category) ?? {
      itemCount: 0,
      costValueCents: 0,
      retailValueCents: 0
    }
    entry.itemCount++
    entry.costValueCents += p.costCents * p.currentOnHand
    entry.retailValueCents += p.priceCents * p.currentOnHand
    byCategory.set(category, entry)
  }

  const rows: InventoryValuationRow[] = Array.from(byCategory.entries())
    .map(([category, data]) => ({
      category,
      itemCount: data.itemCount,
      costValueCents: data.costValueCents,
      retailValueCents: data.retailValueCents,
      variancePercent:
        data.costValueCents > 0
          ? ((data.retailValueCents - data.costValueCents) / data.costValueCents) * 100
          : 0
    }))
    .sort((a, b) => b.costValueCents - a.costValueCents)

  const totalCostValueCents = rows.reduce((sum, r) => sum + r.costValueCents, 0)
  const totalRetailValueCents = rows.reduce((sum, r) => sum + r.retailValueCents, 0)
  const totalItemCount = rows.reduce((sum, r) => sum + r.itemCount, 0)

  const result: InventoryValuation = {
    rows,
    totalItemCount,
    totalCostValueCents,
    totalRetailValueCents,
    totalVariancePercent:
      totalCostValueCents > 0
        ? ((totalRetailValueCents - totalCostValueCents) / totalCostValueCents) * 100
        : 0
  }

  setCached(cacheKey, result)
  return result
}

/**
 * Pharmacy Credit health: adoption %, total outstanding, overdue accounts.
 * Only computed when the customerTabs feature flag is enabled.
 */
export async function getCreditHealth(db: PrismaClient): Promise<CreditHealthSummary> {
  const cacheKey = 'creditHealth'
  const cached = getCached<CreditHealthSummary>(cacheKey)
  if (cached) return cached

  const flag = await db.featureFlag.findUnique({ where: { key: 'customerTabs' } })
  const enabled = flag?.enabled ?? false

  if (!enabled) {
    const result: CreditHealthSummary = {
      enabled: false,
      activeAccounts: 0,
      totalCustomers: 0,
      adoptionPercent: 0,
      totalOutstandingCents: 0,
      overdueAccounts: 0,
      overdueCents: 0
    }
    setCached(cacheKey, result)
    return result
  }

  const totalCustomers = await db.customer.count()

  // Get the latest ledger entry per customer to determine current balance
  const latestEntries = await db.creditLedgerEntry.findMany({
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    include: { customer: true }
  })

  const { debtWarningThresholdDays } = await getCreditSettings(db)

  const seenCustomers = new Set<number>()
  let activeAccounts = 0
  let totalOutstandingCents = 0
  let overdueAccounts = 0
  let overdueCents = 0
  const thresholdCutoff = new Date(Date.now() - debtWarningThresholdDays * 86400000)

  for (const entry of latestEntries) {
    if (seenCustomers.has(entry.customerId)) continue
    seenCustomers.add(entry.customerId)

    if (entry.balanceAfterCents !== 0) {
      activeAccounts++
      totalOutstandingCents += entry.balanceAfterCents
      // Overdue: negative balance (customer owes) and not updated since the
      // manager-configured threshold (Settings › Customer Credit & Loyalty).
      if (entry.balanceAfterCents < 0 && entry.createdAt < thresholdCutoff) {
        overdueAccounts++
        overdueCents += entry.balanceAfterCents
      }
    }
  }

  const result: CreditHealthSummary = {
    enabled: true,
    activeAccounts,
    totalCustomers,
    adoptionPercent: totalCustomers > 0 ? (activeAccounts / totalCustomers) * 100 : 0,
    totalOutstandingCents,
    overdueAccounts,
    overdueCents
  }

  setCached(cacheKey, result)
  return result
}

/**
 * Most active customers by transaction count within a date range (spec:
 * Customers report subtab). Zero-transaction customers are omitted — nothing
 * to rank.
 */
export async function getCustomerActivityReport(
  db: PrismaClient,
  fromDate: string,
  toDate: string,
  limit = 25
): Promise<CustomerActivityRow[]> {
  const cacheKey = `customerActivity:${fromDate}:${toDate}:${limit}`
  const cached = getCached<CustomerActivityRow[]>(cacheKey)
  if (cached) return cached

  const from = startOfDay(parseDate(fromDate))
  const to = endOfDay(parseDate(toDate))

  const transactions = await db.transaction.findMany({
    where: {
      createdAt: { gte: from, lte: to },
      status: { in: ['COMPLETED', 'REFUNDED'] },
      customerId: { not: null }
    },
    select: { customerId: true, totalCents: true }
  })

  const byCustomer = new Map<number, { transactionCount: number; totalSpentCents: number }>()
  for (const tx of transactions) {
    if (tx.customerId === null) continue
    const existing = byCustomer.get(tx.customerId) ?? { transactionCount: 0, totalSpentCents: 0 }
    existing.transactionCount++
    existing.totalSpentCents += tx.totalCents
    byCustomer.set(tx.customerId, existing)
  }

  const customerIds = Array.from(byCustomer.keys())
  const customers = customerIds.length
    ? await db.customer.findMany({
        where: { id: { in: customerIds } },
        select: { id: true, firstName: true, lastName: true }
      })
    : []
  const nameById = new Map(customers.map((c) => [c.id, `${c.firstName} ${c.lastName}`]))

  const result: CustomerActivityRow[] = customerIds
    .map((customerId) => ({
      customerId,
      customerName: nameById.get(customerId) ?? '(unknown customer)',
      ...byCustomer.get(customerId)!
    }))
    .sort((a, b) => b.transactionCount - a.transactionCount)
    .slice(0, limit)

  setCached(cacheKey, result)
  return result
}

/**
 * Customers who owe money on their pharmacy-credit tab, with how long their
 * oldest unpaid debit has been outstanding. Same FIFO-against-later-credits
 * reconstruction as `getCustomerDebtBreakdown`, but ledger-entries-only (no
 * transaction/item join) since this report only needs the oldest remaining
 * debit's date and the total owed, not line-item detail.
 */
export async function getCustomerDebtReport(db: PrismaClient): Promise<CustomerDebtReport> {
  const cacheKey = 'customerDebt'
  const cached = getCached<CustomerDebtReport>(cacheKey)
  if (cached) return cached

  const { debtWarningThresholdDays } = await getCreditSettings(db)

  const latestEntries = await db.creditLedgerEntry.findMany({
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    include: { customer: { select: { id: true, firstName: true, lastName: true } } }
  })

  const seenCustomers = new Set<number>()
  const debtorIds: number[] = []
  const nameById = new Map<number, string>()
  for (const entry of latestEntries) {
    if (seenCustomers.has(entry.customerId)) continue
    seenCustomers.add(entry.customerId)
    if (entry.balanceAfterCents < 0) {
      debtorIds.push(entry.customerId)
      nameById.set(entry.customerId, `${entry.customer.firstName} ${entry.customer.lastName}`)
    }
  }

  const now = Date.now()
  const byBalance: CustomerDebtRow[] = []

  // One batched query for every debtor's ledger history instead of a
  // per-customer findMany in the loop below — avoids an N+1 round trip when
  // there are many customers with an outstanding balance.
  const allLedgerEntries =
    debtorIds.length > 0
      ? await db.creditLedgerEntry.findMany({
          where: { customerId: { in: debtorIds } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
        })
      : []
  const ledgerEntriesByCustomer = new Map<number, typeof allLedgerEntries>()
  for (const entry of allLedgerEntries) {
    const list = ledgerEntriesByCustomer.get(entry.customerId)
    if (list) list.push(entry)
    else ledgerEntriesByCustomer.set(entry.customerId, [entry])
  }

  for (const customerId of debtorIds) {
    const ledgerEntries = ledgerEntriesByCustomer.get(customerId) ?? []

    const outstanding: { remainingCents: number; createdAt: Date }[] = []
    for (const entry of ledgerEntries) {
      if (entry.amountCents < 0) {
        if (
          entry.type === 'SALE_CHARGE' ||
          entry.type === 'MANUAL_ADJUSTMENT' ||
          entry.type === 'OPENING_BALANCE'
        ) {
          outstanding.push({ remainingCents: -entry.amountCents, createdAt: entry.createdAt })
        }
        continue
      }
      let creditRemaining = entry.amountCents
      for (const debit of outstanding) {
        if (creditRemaining <= 0) break
        if (debit.remainingCents <= 0) continue
        const offset = Math.min(creditRemaining, debit.remainingCents)
        debit.remainingCents -= offset
        creditRemaining -= offset
      }
    }

    const remaining = outstanding.filter((d) => d.remainingCents > 0)
    const balanceOwedCents = remaining.reduce((sum, d) => sum + d.remainingCents, 0)
    if (balanceOwedCents <= 0) continue // fully offsetting entries — not a debtor after all

    const oldest = remaining.reduce(
      (min, d) => (d.createdAt < min ? d.createdAt : min),
      remaining[0].createdAt
    )
    const daysOverdue = Math.floor((now - oldest.getTime()) / 86400000)

    byBalance.push({
      customerId,
      customerName: nameById.get(customerId) ?? '(unknown customer)',
      balanceOwedCents,
      oldestDebtDate: localDateString(oldest),
      daysOverdue
    })
  }

  byBalance.sort((a, b) => b.balanceOwedCents - a.balanceOwedCents)
  const warnings = byBalance
    .filter((row) => row.daysOverdue >= debtWarningThresholdDays)
    .sort((a, b) => b.daysOverdue - a.daysOverdue)

  const result: CustomerDebtReport = {
    thresholdDays: debtWarningThresholdDays,
    byBalance,
    warnings
  }
  setCached(cacheKey, result)
  return result
}

/**
 * Alerts summary: low-stock count, out-of-stock count, overdue tab count.
 */
export async function getAlerts(db: PrismaClient): Promise<AlertsSummary> {
  const cacheKey = 'alerts'
  const cached = getCached<AlertsSummary>(cacheKey)
  if (cached) return cached

  const [outOfStockCount, creditHealth] = await Promise.all([
    db.product.count({
      where: {
        discontinued: false,
        currentOnHand: { lte: 0 }
      }
    }),
    getCreditHealth(db)
  ])

  // Low stock: currentOnHand <= reorderPoint but > 0
  const lowStockCount = await db.product.count({
    where: {
      discontinued: false,
      currentOnHand: { lte: 0 }
    }
  })

  const result: AlertsSummary = {
    lowStockCount,
    outOfStockCount,
    overdueTabCount: creditHealth.overdueAccounts
  }

  setCached(cacheKey, result)
  return result
}

/**
 * Full dashboard data: today + this month summaries, top items, alerts, and
 * credit health (if enabled). This is the landing page query.
 */
export async function getDashboardData(db: PrismaClient): Promise<DashboardData> {
  const cacheKey = 'dashboard'
  const cached = getCached<DashboardData>(cacheKey)
  if (cached) return cached

  const now = new Date()
  const monthStart = startOfMonth(now)

  const todayStr = localDateString(now)
  const monthStartStr = localDateString(monthStart)

  const [todaySales, monthSales, todayTopItems, monthTopItems, alerts, creditHealth] =
    await Promise.all([
      getDailySalesSummary(db, todayStr, todayStr),
      getDailySalesSummary(db, monthStartStr, todayStr),
      getTopItems(db, todayStr, todayStr, 3),
      getTopItems(db, monthStartStr, todayStr, 5),
      getAlerts(db),
      getCreditHealth(db)
    ])

  const result: DashboardData = {
    today: {
      sales: todaySales,
      topItems: todayTopItems,
      alerts
    },
    thisMonth: {
      sales: monthSales,
      topItems: monthTopItems,
      alerts
    },
    creditHealth: creditHealth.enabled ? creditHealth : null,
    alerts
  }

  setCached(cacheKey, result)
  return result
}

// ---------------------------------------------------------------------------
// Complete Products Sales Report
// ---------------------------------------------------------------------------

/**
 * Apportions a transaction's single `taxCents` total across its taxable PRODUCT
 * line items, since HST is only persisted per-transaction, not per-line.
 * Mirrors the taxable-base calculation `createTransaction` used to compute
 * `taxCents` in the first place (posQueries.ts) — same items, same formula,
 * run in reverse. Any rounding remainder is assigned to the last taxable line
 * so per-transaction HST always sums back to exactly `taxCents`.
 */
function apportionHstCents(
  tx: Pick<Transaction, 'taxCents'>,
  items: Pick<TransactionItem, 'unitPriceCents' | 'quantity' | 'discountCents' | 'hstApplied'>[]
): number[] {
  const taxableLineCents = items.map((item) =>
    item.hstApplied === false ? 0 : item.unitPriceCents * item.quantity - (item.discountCents ?? 0)
  )
  const taxableSubtotalCents = taxableLineCents.reduce((sum, c) => sum + c, 0)
  if (taxableSubtotalCents <= 0 || tx.taxCents <= 0) return items.map(() => 0)

  const hstCents = taxableLineCents.map((c) =>
    c > 0 ? Math.round((tx.taxCents * c) / taxableSubtotalCents) : 0
  )
  const assigned = hstCents.reduce((sum, c) => sum + c, 0)
  const remainder = tx.taxCents - assigned
  if (remainder !== 0) {
    const lastTaxableIndex = taxableLineCents
      .map((c, i) => (c > 0 ? i : -1))
      .filter((i) => i >= 0)
      .pop()
    if (lastTaxableIndex !== undefined) hstCents[lastTaxableIndex] += remainder
  }
  return hstCents
}

type ProductItemForReport = Pick<
  TransactionItem,
  | 'productId'
  | 'quantity'
  | 'costCents'
  | 'unitPriceCents'
  | 'discountCents'
  | 'totalCents'
  | 'hstApplied'
> & { product: { name: string } | null }

/** Builds report rows for one transaction's PRODUCT items, dated to `reportDate`. */
function buildCompleteProductSaleRows(
  tx: Pick<Transaction, 'taxCents' | 'receiptNumber'>,
  items: ProductItemForReport[],
  reportDate: Date
): CompleteProductSaleRow[] {
  const hstCentsByItem = apportionHstCents(tx, items)
  return items.map((item, i) => {
    const hstCents = hstCentsByItem[i]
    const discountCents = item.discountCents ?? 0
    return {
      date: localDateString(reportDate),
      receiptNumber: tx.receiptNumber,
      productName: item.product?.name ?? 'Unknown',
      quantity: item.quantity,
      supplierCostCents: item.costCents,
      retailCostCents: item.unitPriceCents,
      discountCents,
      hstCents,
      totalPriceCents: item.totalCents,
      profitCents: item.totalCents - item.costCents * item.quantity - hstCents
    }
  })
}

/**
 * Finds every SALE_CHARGE (tab/credit sale) that became fully paid off within
 * [from, to], and returns report rows for the *original* sale's PRODUCT items,
 * dated to the payoff date rather than the original sale date — a debt-financed
 * product only counts as "sold" once the customer has actually paid for it.
 *
 * Same FIFO debit/credit offsetting as `getCustomerDebtBreakdown`
 * (customerQueries.ts), but instead of returning what's still outstanding,
 * this tracks the moment each debit's `remainingCents` reaches exactly 0.
 */
async function getDebtPayoffAttributedSales(
  db: PrismaClient,
  from: Date,
  to: Date
): Promise<CompleteProductSaleRow[]> {
  // Only customers with a credit-side entry in range could have zeroed a debt in range.
  const candidates = await db.creditLedgerEntry.findMany({
    where: { createdAt: { gte: from, lte: to }, amountCents: { gt: 0 } },
    select: { customerId: true },
    distinct: ['customerId']
  })
  if (candidates.length === 0) return []

  const zeroedTransactionIds: { transactionId: string; payoffDate: Date }[] = []

  // One batched query for all candidate customers' ledger histories, instead
  // of a findMany per customer inside the loop (N+1).
  const candidateIds = candidates.map((c) => c.customerId)
  const allLedgerEntries = await db.creditLedgerEntry.findMany({
    where: { customerId: { in: candidateIds } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
  })
  const ledgerEntriesByCustomer = new Map<number, typeof allLedgerEntries>()
  for (const entry of allLedgerEntries) {
    const list = ledgerEntriesByCustomer.get(entry.customerId)
    if (list) list.push(entry)
    else ledgerEntriesByCustomer.set(entry.customerId, [entry])
  }

  for (const { customerId } of candidates) {
    const ledgerEntries = ledgerEntriesByCustomer.get(customerId) ?? []

    type DebitRecord = { remainingCents: number; transactionId: string | null }
    const outstanding: DebitRecord[] = []
    let creditBalance = 0

    for (const entry of ledgerEntries) {
      if (entry.amountCents < 0) {
        // An opening balance has no sale, but it is the oldest debt, so payments reach it first.
        if (entry.type === 'SALE_CHARGE' || entry.type === 'OPENING_BALANCE') {
          let debitRemaining = -entry.amountCents
          if (creditBalance > 0) {
            const offset = Math.min(creditBalance, debitRemaining)
            creditBalance -= offset
            debitRemaining -= offset
          }
          if (debitRemaining > 0) {
            outstanding.push({ remainingCents: debitRemaining, transactionId: entry.transactionId })
          }
        }
        continue
      }
      let creditRemaining = entry.amountCents
      for (const debit of outstanding) {
        if (creditRemaining <= 0) break
        if (debit.remainingCents <= 0) continue
        const offset = Math.min(creditRemaining, debit.remainingCents)
        debit.remainingCents -= offset
        creditRemaining -= offset
        if (
          debit.remainingCents === 0 &&
          debit.transactionId &&
          entry.createdAt >= from &&
          entry.createdAt <= to
        ) {
          zeroedTransactionIds.push({
            transactionId: debit.transactionId,
            payoffDate: entry.createdAt
          })
        }
      }
      creditBalance += creditRemaining
    }
  }

  if (zeroedTransactionIds.length === 0) return []

  const transactions = await db.transaction.findMany({
    where: { id: { in: zeroedTransactionIds.map((z) => z.transactionId) } },
    include: {
      items: { where: { lineType: 'PRODUCT', isVoided: false }, include: { product: true } }
    }
  })
  const txById = new Map(transactions.map((t) => [t.id, t]))

  const rows: CompleteProductSaleRow[] = []
  for (const { transactionId, payoffDate } of zeroedTransactionIds) {
    const tx = txById.get(transactionId)
    if (!tx || tx.items.length === 0) continue
    rows.push(...buildCompleteProductSaleRows(tx, tx.items, payoffDate))
  }
  return rows
}

/**
 * One row per PRODUCT line item sold in [fromDate, toDate], for a full,
 * exportable product-level sales report. Debt-financed items (transactions
 * with a non-zero `tabAmountCents`) are excluded here and instead surface via
 * `getDebtPayoffAttributedSales`, dated to when their debt was fully paid off.
 */
export async function getCompleteProductSales(
  db: PrismaClient,
  fromDate: string,
  toDate: string
): Promise<CompleteProductSaleRow[]> {
  const cacheKey = `completeProductSales:${fromDate}:${toDate}`
  const cached = getCached<CompleteProductSaleRow[]>(cacheKey)
  if (cached) return cached

  const from = startOfDay(parseDate(fromDate))
  const to = endOfDay(parseDate(toDate))

  const transactions = await db.transaction.findMany({
    where: {
      createdAt: { gte: from, lte: to },
      status: { in: ['COMPLETED', 'REFUNDED'] },
      OR: [{ tabAmountCents: null }, { tabAmountCents: 0 }]
    },
    include: {
      items: { where: { lineType: 'PRODUCT', isVoided: false }, include: { product: true } }
    }
  })

  const rows: CompleteProductSaleRow[] = []
  for (const tx of transactions) {
    if (tx.items.length === 0) continue
    rows.push(...buildCompleteProductSaleRows(tx, tx.items, tx.createdAt))
  }

  rows.push(...(await getDebtPayoffAttributedSales(db, from, to)))
  rows.sort(
    (a, b) => a.date.localeCompare(b.date) || a.receiptNumber.localeCompare(b.receiptNumber)
  )

  setCached(cacheKey, rows)
  return rows
}
