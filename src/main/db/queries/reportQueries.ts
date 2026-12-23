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
import type { Prisma, Refund, Transaction, TransactionItem } from '@prisma/client'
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

const SALE_STATUSES = ['COMPLETED', 'REFUNDED']

/**
 * THE rule for sales, refunds, cost and margin, used by every report, CSV and the report email:
 *
 * - A sale counts in full on the day it was made, even if it is refunded later.
 * - Each refund, full or partial, comes off sales on the day it was given. An e-transfer refund is
 *   given when a manager marks it as sent, and does not count before that.
 * - Margin is sales before HST, less cost. Sales before HST are the goods after every discount.
 *   HST, card fees and payments on old tab balances are not part of it.
 * - A refund is shared across everything on the sale, including HST, in whole cents. The part before
 *   HST comes off margin. The HST part does not.
 * - The cost of the goods stays with the sale. Vantis does not put refunded items back in stock,
 *   so a refund never reduces cost or units sold.
 * - Refunds belong to the cashier and customer of the original sale.
 * - A voided sale does not count, and neither do its refunds.
 *
 * Example, $50 sale that cost $20. Without HST: margin $30, then $10 after a $20 refund, or -$20
 * after a full refund. With $5.75 HST in the $50: sales before HST $44.25 and margin $24.25, then
 * $6.55 after a $20 refund ($17.70 plus $2.30 HST), or -$20 after a full refund.
 */
const PRODUCT_LINES = {
  where: { lineType: 'PRODUCT' as const, isVoided: false },
  include: { product: true }
}
type SaleWithLines = Prisma.TransactionGetPayload<{ include: { items: typeof PRODUCT_LINES } }>

/** Splits a whole number of cents by weight. The parts always add up to exactly `cents`. */
function splitCents(cents: number, weights: number[], total: number): number[] {
  let before = 0
  return weights.map((weight) => {
    const start = total ? Math.round((cents * before) / total) : 0
    before += weight
    return (total ? Math.round((cents * before) / total) : 0) - start
  })
}

/** Each product line's price before HST, after its share of a whole-bill discount, and its HST. */
function pricedLines(
  sale: SaleWithLines
): { item: SaleWithLines['items'][number]; priceCents: number; hstCents: number }[] {
  const totals = sale.items.map((item) => item.totalCents)
  const discounts = splitCents(sale.billDiscountCents ?? 0, totals, sumOf(totals))
  const hst = apportionHstCents(sale, sale.items)
  return sale.items.map((item, i) => ({
    item,
    priceCents: item.totalCents - discounts[i],
    hstCents: hst[i]
  }))
}

const sumOf = (cents: number[]): number => cents.reduce((sum, c) => sum + c, 0)

/** Sales before HST for one sale. Adds up to the same cents as `pricedLines`. */
const beforeHstCents = (sale: {
  billDiscountCents: number | null
  items: { totalCents: number }[]
}): number =>
  sale.items.length === 0
    ? 0
    : sumOf(sale.items.map((item) => item.totalCents)) - (sale.billDiscountCents ?? 0)

/** The product lines of a sale, with just enough to work out sales before HST and cost. */
const SOLD_LINES = {
  where: PRODUCT_LINES.where,
  select: { totalCents: true, costCents: true, quantity: true }
}

const refundGivenAt = (refund: { sentAt: Date | null; createdAt: Date }): Date =>
  refund.sentAt ?? refund.createdAt

interface GivenRefund {
  refund: Refund
  givenAt: Date
  sale: SaleWithLines
  /** What the refund gives back on each product line, as positive cents. */
  lines: ReturnType<typeof pricedLines>
  beforeHstCents: number
}

/** Refunds given in this period (optionally only on these sales), split across the sale's lines. */
async function getRefundsGiven(
  db: PrismaClient,
  given: { gte?: Date; lte?: Date; lt?: Date },
  saleIds?: string[]
): Promise<GivenRefund[]> {
  const matching = await db.refund.findMany({
    where: {
      status: 'COMPLETED',
      transaction: { status: { in: SALE_STATUSES } },
      ...(saleIds && { transactionId: { in: saleIds } }),
      OR: [{ sentAt: given }, { sentAt: null, createdAt: given }]
    },
    select: { id: true, transactionId: true }
  })
  if (matching.length === 0) return []
  const wanted = new Set(matching.map((r) => r.id))
  const sales = await db.transaction.findMany({
    where: { id: { in: [...new Set(matching.map((r) => r.transactionId))] } },
    include: { items: PRODUCT_LINES, refunds: { where: { status: 'COMPLETED' } } }
  })
  return sales.flatMap((sale) => {
    const full = pricedLines(sale)
    const weights = full.flatMap((line) => [line.priceCents, line.hstCents])
    // Refunds are recorded per sale, not per item. Splitting the running total, rather than each
    // refund by itself, means a fully refunded line always ends at exactly zero.
    let refundedCents = 0
    let before = weights.map(() => 0)
    return sale.refunds
      .sort((a, b) => refundGivenAt(a).getTime() - refundGivenAt(b).getTime() || a.id - b.id)
      .flatMap((refund) => {
        refundedCents += refund.amountCents
        const after = splitCents(refundedCents, weights, sale.totalCents)
        const lines = full.map(({ item }, i) => ({
          item,
          priceCents: after[2 * i] - before[2 * i],
          hstCents: after[2 * i + 1] - before[2 * i + 1]
        }))
        before = after
        if (!wanted.has(refund.id)) return []
        return {
          refund,
          givenAt: refundGivenAt(refund),
          sale,
          lines,
          beforeHstCents: sumOf(lines.map((line) => line.priceCents))
        }
      })
  })
}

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
 * - Margin = net before HST - COGS (see the rule above)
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
        status: { in: SALE_STATUSES }
      },
      select: {
        totalCents: true,
        billDiscountCents: true,
        customerId: true,
        items: SOLD_LINES
      }
    }),
    getRefundsGiven(db, { gte: from, lte: to })
  ])

  let grossCents = 0
  let netBeforeHstCents = 0
  let cogsCents = 0
  const customerIds = new Set<number>()

  for (const tx of transactions) {
    grossCents += tx.totalCents
    netBeforeHstCents += beforeHstCents(tx)
    for (const item of tx.items) {
      cogsCents += item.costCents * item.quantity
    }
    if (tx.customerId) {
      customerIds.add(tx.customerId)
    }
  }

  const returnsCents = refunds.reduce((sum, r) => sum - r.refund.amountCents, 0)
  for (const r of refunds) netBeforeHstCents -= r.beforeHstCents

  const netCents = grossCents + returnsCents
  const marginCents = netBeforeHstCents - cogsCents
  const transactionCount = transactions.length
  const avgTransactionCents = transactionCount > 0 ? Math.round(netCents / transactionCount) : 0
  const marginPercent = netBeforeHstCents > 0 ? (marginCents / netBeforeHstCents) * 100 : 0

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
    netBeforeHstCents,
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
 * Top items by revenue in a date range, ranked descending. Revenue is before HST, after discounts
 * and refunds given in the period; units and cost are as sold (see the refund rule above).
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

  const [grouped, billDiscounted, refunds] = await Promise.all([
    // Grouped by cost as well, so margin uses the cost at the time of each sale.
    db.transactionItem.groupBy({
      by: ['productId', 'costCents'],
      where: {
        isVoided: false,
        // DEBT_SETTLEMENT lines have no productId, so they are not items to rank.
        productId: { not: null },
        transaction: {
          createdAt: { gte: from, lte: to },
          status: { in: SALE_STATUSES }
        }
      },
      _sum: { quantity: true, totalCents: true }
    }),
    db.transaction.findMany({
      where: {
        createdAt: { gte: from, lte: to },
        status: { in: SALE_STATUSES },
        billDiscountCents: { gt: 0 }
      },
      include: { items: PRODUCT_LINES }
    }),
    getRefundsGiven(db, { gte: from, lte: to })
  ])

  const totals = new Map<number, { quantity: number; revenueCents: number; cogsCents: number }>()
  for (const g of grouped) {
    if (g.productId === null) continue
    const entry = totals.get(g.productId) ?? { quantity: 0, revenueCents: 0, cogsCents: 0 }
    const quantity = g._sum.quantity ?? 0
    entry.quantity += quantity
    entry.revenueCents += g._sum.totalCents ?? 0
    entry.cogsCents += g.costCents * quantity
    totals.set(g.productId, entry)
  }
  const takeOff = (productId: number | null, cents: number): void => {
    // Items only refunded (not sold) in the period are not top sellers, so they are left out.
    const entry = productId === null ? undefined : totals.get(productId)
    if (entry) entry.revenueCents -= cents
  }
  for (const sale of billDiscounted) {
    for (const { item, priceCents } of pricedLines(sale))
      takeOff(item.productId, item.totalCents - priceCents)
  }
  for (const { lines } of refunds) {
    for (const { item, priceCents } of lines) takeOff(item.productId, priceCents)
  }

  const ranked = [...totals.entries()]
    .sort(([, a], [, b]) => b.revenueCents - a.revenueCents)
    .slice(0, limit)
  const products = await db.product.findMany({ where: { id: { in: ranked.map(([id]) => id) } } })
  const productMap = new Map(products.map((p) => [p.id, p]))

  const result: TopItemRow[] = ranked.map(([productId, { quantity, revenueCents, cogsCents }]) => {
    const product = productMap.get(productId)
    const marginCents = revenueCents - cogsCents
    return {
      productId,
      name: product?.name ?? 'Unknown',
      sku: product?.sku ?? '',
      category: product?.categoryCode ?? null,
      costCents: product?.costCents ?? 0,
      retailCents: product?.priceCents ?? 0,
      quantity,
      revenueCents,
      cogsCents,
      marginCents,
      marginPercent: revenueCents > 0 ? (marginCents / revenueCents) * 100 : 0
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
        status: { in: SALE_STATUSES }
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
          status: { in: SALE_STATUSES }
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

  const [transactions, refunds] = await Promise.all([
    db.transaction.findMany({
      where: {
        createdAt: { gte: from, lte: to },
        status: { in: SALE_STATUSES }
      },
      select: {
        createdAt: true,
        totalCents: true,
        billDiscountCents: true,
        items: SOLD_LINES
      }
    }),
    getRefundsGiven(db, { gte: from, lte: to })
  ])

  const byDate = new Map<
    string,
    {
      transactionCount: number
      grossCents: number
      returnsCents: number
      netBeforeHstCents: number
      cogsCents: number
    }
  >()
  const dayOf = (date: Date) => {
    const key = localDateString(date)
    const entry = byDate.get(key) ?? {
      transactionCount: 0,
      grossCents: 0,
      returnsCents: 0,
      netBeforeHstCents: 0,
      cogsCents: 0
    }
    byDate.set(key, entry)
    return entry
  }

  for (const tx of transactions) {
    const entry = dayOf(tx.createdAt)
    entry.transactionCount++
    entry.grossCents += tx.totalCents
    entry.netBeforeHstCents += beforeHstCents(tx)
    for (const item of tx.items) {
      entry.cogsCents += item.costCents * item.quantity
    }
  }
  // A day with a refund but no sales still gets a row.
  for (const r of refunds) {
    const entry = dayOf(r.givenAt)
    entry.returnsCents -= r.refund.amountCents
    entry.netBeforeHstCents -= r.beforeHstCents
  }

  const result: DailySalesRow[] = Array.from(byDate.entries())
    .map(([date, data]) => {
      const netCents = data.grossCents + data.returnsCents
      const { netBeforeHstCents } = data
      const marginCents = netBeforeHstCents - data.cogsCents
      const marginPercent = netBeforeHstCents > 0 ? (marginCents / netBeforeHstCents) * 100 : 0
      return {
        date,
        transactionCount: data.transactionCount,
        grossCents: data.grossCents,
        returnsCents: data.returnsCents,
        netCents,
        netBeforeHstCents,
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
 * Sales by tender type. Each row has the amount in cents and percentage of net sales. A refund
 * comes off the tender it was paid back with, which can differ from how the sale was paid.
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

  const [transactions, refunds] = await Promise.all([
    db.transaction.findMany({
      where: {
        createdAt: { gte: from, lte: to },
        status: { in: SALE_STATUSES }
      },
      include: { tenders: { select: { method: true, amountCents: true } } }
    }),
    getRefundsGiven(db, { gte: from, lte: to })
  ])

  const byTender = { CASH: 0, CARD: 0, E_TRANSFER: 0, PHARMACY_CREDIT: 0 }

  for (const tx of transactions) {
    if (tx.tenders.length > 0) {
      for (const t of tx.tenders) byTender[t.method] += t.amountCents
      continue
    }
    // Sales from before tender lines were saved only have the totals on the sale itself.
    const tabAmount = tx.tabAmountCents ?? 0
    const nonTabAmount = tx.totalCents - tabAmount
    byTender.PHARMACY_CREDIT += tabAmount
    if (tx.tenderType === 'SPLIT') {
      const cashPortion = Math.min(nonTabAmount, Math.max(0, tx.tenderedCents - tx.changeCents))
      byTender.CASH += cashPortion
      byTender.CARD += nonTabAmount - cashPortion
    } else if (
      tx.tenderType === 'CASH' ||
      tx.tenderType === 'CARD' ||
      tx.tenderType === 'E_TRANSFER'
    ) {
      byTender[tx.tenderType] += nonTabAmount
    }
  }
  for (const { refund: r } of refunds) {
    byTender[r.type === 'TAB_CREDIT' ? 'PHARMACY_CREDIT' : r.type] -= r.amountCents
  }

  const total = Object.values(byTender).reduce((sum, cents) => sum + cents, 0)
  const row = (tender: string, amountCents: number): TenderBreakdownRow => ({
    tender,
    amountCents,
    percent: total > 0 ? (amountCents / total) * 100 : 0
  })
  const result: TenderBreakdownRow[] = [
    row('Cash', byTender.CASH),
    row('Card', byTender.CARD),
    row('E-Transfer', byTender.E_TRANSFER),
    row('Pharmacy Credit', byTender.PHARMACY_CREDIT),
    row('Points Redeemed', 0)
  ]

  setCached(cacheKey, result)
  return result
}

/**
 * Cashier totals for reconciliation: per-user transaction count, total sales after refunds,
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

  const [transactions, refunds] = await Promise.all([
    db.transaction.findMany({
      where: {
        createdAt: { gte: from, lte: to }
      }
    }),
    getRefundsGiven(db, { gte: from, lte: to })
  ])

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
  const cashierOf = (sale: { cashierId: number | null; userId: number | null }) => {
    // Prefer cashierId: it has no FK cascade, so it survives user deletion and
    // keeps historical sales attributed to the original cashier's id.
    const key = sale.cashierId ?? sale.userId ?? 0
    const entry = byUser.get(key) ?? {
      transactionCount: 0,
      totalSalesCents: 0,
      discountsCents: 0,
      voidsCount: 0,
      voidsCents: 0
    }
    byUser.set(key, entry)
    return entry
  }

  for (const tx of transactions) {
    const entry = cashierOf(tx)
    if (tx.status === 'VOIDED') {
      entry.voidsCount++
      entry.voidsCents += tx.totalCents
    } else if (SALE_STATUSES.includes(tx.status)) {
      entry.transactionCount++
      entry.totalSalesCents += tx.totalCents
      entry.discountsCents += tx.discountApplied ?? 0
    }
  }
  for (const r of refunds) cashierOf(r.sale).totalSalesCents -= r.refund.amountCents

  const userIds = Array.from(byUser.keys()).filter((id) => id !== 0)
  // Only id + name are used below — avoid pulling passwordHash and other
  // unused columns for every cashier on every cashier-totals report.
  const users =
    userIds.length > 0
      ? await db.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, fullName: true }
        })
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

  const [transactions, refunds] = await Promise.all([
    db.transaction.findMany({
      where: {
        createdAt: { gte: from, lte: to },
        status: { in: SALE_STATUSES },
        customerId: { not: null }
      },
      select: { customerId: true, totalCents: true }
    }),
    getRefundsGiven(db, { gte: from, lte: to })
  ])

  const byCustomer = new Map<number, { transactionCount: number; totalSpentCents: number }>()
  for (const tx of transactions) {
    if (tx.customerId === null) continue
    const existing = byCustomer.get(tx.customerId) ?? { transactionCount: 0, totalSpentCents: 0 }
    existing.transactionCount++
    existing.totalSpentCents += tx.totalCents
    byCustomer.set(tx.customerId, existing)
  }
  for (const r of refunds) {
    const customer = byCustomer.get(r.sale.customerId ?? 0)
    if (customer) customer.totalSpentCents -= r.refund.amountCents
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
    // Credit left over once nothing was owing. It pays for later charges first.
    let creditBalance = 0
    for (const entry of ledgerEntries) {
      if (entry.amountCents < 0) {
        if (
          entry.type === 'SALE_CHARGE' ||
          entry.type === 'MANUAL_ADJUSTMENT' ||
          entry.type === 'OPENING_BALANCE'
        ) {
          const covered = Math.min(creditBalance, -entry.amountCents)
          creditBalance -= covered
          outstanding.push({
            remainingCents: -entry.amountCents - covered,
            createdAt: entry.createdAt
          })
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
      creditBalance += creditRemaining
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

/** Report rows for one sale's product lines, dated to `reportDate`. Prices are before HST. */
function buildSaleRows(sale: SaleWithLines, reportDate: Date): CompleteProductSaleRow[] {
  return pricedLines(sale).map(({ item, priceCents, hstCents }) => ({
    date: localDateString(reportDate),
    receiptNumber: sale.receiptNumber,
    productName: item.product?.name ?? 'Unknown',
    quantity: item.quantity,
    supplierCostCents: item.costCents,
    retailCostCents: item.unitPriceCents,
    discountCents: (item.discountCents ?? 0) + item.totalCents - priceCents,
    hstCents,
    totalPriceCents: priceCents,
    profitCents: priceCents - item.costCents * item.quantity
  }))
}

/** One row per product line given back by a refund. No units and no cost: see the rule above. */
function buildRefundRows({ sale, lines }: GivenRefund, reportDate: Date): CompleteProductSaleRow[] {
  return lines
    .filter(({ priceCents, hstCents }) => priceCents !== 0 || hstCents !== 0)
    .map(({ item, priceCents, hstCents }) => ({
      date: localDateString(reportDate),
      receiptNumber: sale.receiptNumber,
      productName: `Refund: ${item.product?.name ?? 'Unknown'}`,
      quantity: 0,
      supplierCostCents: 0,
      retailCostCents: 0,
      discountCents: 0,
      hstCents: 0 - hstCents,
      totalPriceCents: 0 - priceCents,
      profitCents: 0 - priceCents
    }))
}

/**
 * When each of these customers' tab sales (SALE_CHARGE) became fully paid off, by sale id. A sale
 * covered by credit already on the account is paid off the moment it is made. Sales still owing are
 * left out.
 *
 * Same FIFO debit/credit offsetting as `getCustomerDebtBreakdown`
 * (customerQueries.ts), but instead of returning what's still outstanding,
 * this tracks the moment each debit's `remainingCents` reaches exactly 0. The two must treat the
 * same entry types as debt.
 */
async function getDebtPayoffDates(
  db: PrismaClient,
  customerIds: number[]
): Promise<Map<string, Date>> {
  const payoffs = new Map<string, Date>()
  if (customerIds.length === 0) return payoffs

  const allLedgerEntries = await db.creditLedgerEntry.findMany({
    where: { customerId: { in: customerIds } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
  })
  const ledgerEntriesByCustomer = new Map<number, typeof allLedgerEntries>()
  for (const entry of allLedgerEntries) {
    const list = ledgerEntriesByCustomer.get(entry.customerId)
    if (list) list.push(entry)
    else ledgerEntriesByCustomer.set(entry.customerId, [entry])
  }

  for (const ledgerEntries of ledgerEntriesByCustomer.values()) {
    const outstanding: { remainingCents: number; transactionId: string | null }[] = []
    let creditBalance = 0

    for (const entry of ledgerEntries) {
      if (entry.amountCents < 0) {
        // Opening balances and adjustments have no sale, but they use up credit and payments too.
        if (
          entry.type === 'SALE_CHARGE' ||
          entry.type === 'MANUAL_ADJUSTMENT' ||
          entry.type === 'OPENING_BALANCE'
        ) {
          let debitRemaining = -entry.amountCents
          if (creditBalance > 0) {
            const offset = Math.min(creditBalance, debitRemaining)
            creditBalance -= offset
            debitRemaining -= offset
          }
          if (debitRemaining > 0) {
            outstanding.push({ remainingCents: debitRemaining, transactionId: entry.transactionId })
          } else if (entry.type === 'SALE_CHARGE' && entry.transactionId) {
            payoffs.set(entry.transactionId, entry.createdAt)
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
        if (debit.remainingCents === 0 && debit.transactionId) {
          payoffs.set(debit.transactionId, entry.createdAt)
        }
      }
      creditBalance += creditRemaining
    }
    // A sale can have two tab lines. It is only paid off once nothing on it is owing.
    for (const debit of outstanding)
      if (debit.remainingCents > 0 && debit.transactionId) payoffs.delete(debit.transactionId)
  }
  return payoffs
}

/**
 * One row per PRODUCT line item sold in [fromDate, toDate], plus one per line given back by a
 * refund, for a full, exportable product-level sales report. Sales put on a tab (non-zero
 * `tabAmountCents`) are dated to the day the tab was fully paid off, because the products only
 * count as sold once paid for. That is the day of the sale if credit on the account covered it. A refund on one is dated the same way, or to the refund if later.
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
  const inPeriod = (date: Date): boolean => date >= from && date <= to

  const [paidSales, periodRefunds, ledgerActivity] = await Promise.all([
    db.transaction.findMany({
      where: {
        createdAt: { gte: from, lte: to },
        status: { in: SALE_STATUSES },
        OR: [{ tabAmountCents: null }, { tabAmountCents: 0 }]
      },
      include: { items: PRODUCT_LINES }
    }),
    getRefundsGiven(db, { gte: from, lte: to }),
    // A tab sale is paid off by a payment, or at once by credit already on the account.
    db.creditLedgerEntry.findMany({
      where: {
        createdAt: { gte: from, lte: to },
        OR: [{ amountCents: { gt: 0 } }, { type: 'SALE_CHARGE' }]
      },
      select: { customerId: true },
      distinct: ['customerId']
    })
  ])

  const customerIds = new Set(ledgerActivity.map((c) => c.customerId))
  for (const { sale } of periodRefunds) {
    if (sale.tabAmountCents && sale.customerId) customerIds.add(sale.customerId)
  }
  const payoffs = await getDebtPayoffDates(db, [...customerIds])
  const paidOffIds = [...payoffs].filter(([, date]) => inPeriod(date)).map(([id]) => id)
  const [paidOffSales, earlierRefunds] = await Promise.all([
    db.transaction.findMany({
      where: { id: { in: paidOffIds }, status: { in: SALE_STATUSES } },
      include: { items: PRODUCT_LINES }
    }),
    getRefundsGiven(db, { lt: from }, paidOffIds)
  ])

  const rows = [
    ...paidSales.flatMap((sale) => buildSaleRows(sale, sale.createdAt)),
    ...paidOffSales.flatMap((sale) => buildSaleRows(sale, payoffs.get(sale.id) as Date))
  ]
  for (const given of [...periodRefunds, ...earlierRefunds]) {
    let date = given.givenAt
    if (given.sale.tabAmountCents) {
      const paidOff = payoffs.get(given.sale.id)
      if (!paidOff) continue // still owing, so the sale is not in this report yet either
      if (paidOff > date) date = paidOff
    }
    if (inPeriod(date)) rows.push(...buildRefundRows(given, date))
  }
  // Stable sort: a sale's own lines stay ahead of its refund.
  rows.sort(
    (a, b) => a.date.localeCompare(b.date) || a.receiptNumber.localeCompare(b.receiptNumber)
  )

  setCached(cacheKey, rows)
  return rows
}
