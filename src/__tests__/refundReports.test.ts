import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCli } from './helpers/runCli'
import {
  clearReportCache,
  getCashierTotals,
  getCompleteProductSales,
  getCustomerActivityReport,
  getDailySalesBreakdown,
  getDailySalesSummary,
  getSalesByTender,
  getTopItems
} from '../main/db/queries/reportQueries'
import { processRefund } from '../main/db/queries/refundQueries'
import { exportCompleteSalesReportCsv } from '../main/backup/exporters'
import { buildReportEmailDigest } from '../main/reports/reportEmailTemplate'
import { buildCompleteProductSalesCsv } from '../shared/completeProductSalesCsv'
import { cashierTotalsCsv, dailySalesCsv, tenderCsv } from '../shared/salesReportCsv'

/**
 * Every report has to tell the same story about a refund. The rule: margin is sales before HST, less
 * cost. A refund comes off sales on the day it was given, and its part before HST comes off margin.
 * The cost of the goods stays with the sale.
 */
const DAY1 = '2026-03-02'
const DAY2 = '2026-03-03'
const COST = 2000

let db: PrismaClient
let workDir: string
let cashierId: number
let managerId: number
let customerId: number
let productId: number
let receipt = 0

interface SaleOptions {
  day?: string
  tenderType?: string
  tenders?: { method: 'CASH' | 'CARD' | 'E_TRANSFER' | 'PHARMACY_CREDIT'; amountCents: number }[]
  tabAmountCents?: number
  status?: string
}

/** A $50.00 sale: $44.25 of goods that cost $20.00, plus $5.75 HST. */
const sell = (o: SaleOptions = {}): Promise<{ id: string }> =>
  db.transaction.create({
    data: {
      receiptNumber: `R-${++receipt}`,
      status: o.status ?? 'COMPLETED',
      tenderType: o.tenderType ?? 'CASH',
      subtotalCents: 4425,
      taxCents: 575,
      totalCents: 5000,
      tenderedCents: 5000,
      changeCents: 0,
      userId: cashierId,
      cashierId,
      customerId,
      tabAmountCents: o.tabAmountCents ?? 0,
      createdAt: new Date(`${o.day ?? DAY1}T10:00:00`),
      items: {
        create: [
          { productId, quantity: 1, costCents: COST, unitPriceCents: 4425, totalCents: 4425 }
        ]
      },
      tenders: {
        create: (o.tenders ?? []).map((t, i) => ({ ...t, sequence: i + 1 }))
      }
    }
  })

const refund = async (
  transactionId: string,
  amountCents: number,
  day: string,
  type: 'CASH' | 'TAB_CREDIT' = 'CASH'
): Promise<void> => {
  const { id } = await processRefund(db, {
    transactionId,
    amountCents,
    type,
    refundedByUserId: managerId
  })
  await db.refund.update({ where: { id }, data: { createdAt: new Date(`${day}T15:00:00`) } })
  clearReportCache()
}

/** The figures of every report for a period, read the way the screen, CSV and email read them. */
async function everyReport(from: string, to: string) {
  const summary = await getDailySalesSummary(db, from, to)
  const daily = await getDailySalesBreakdown(db, from, to)
  const tender = await getSalesByTender(db, from, to)
  const cashiers = await getCashierTotals(db, from, to)
  const products = await getCompleteProductSales(db, from, to)
  const customers = await getCustomerActivityReport(db, from, to)
  const top = await getTopItems(db, from, to)
  const sum = <T>(rows: T[], pick: (row: T) => number): number =>
    rows.reduce((total, row) => total + pick(row), 0)
  const column = (csv: { headers: string[]; rows: string[][] }, name: string): number =>
    Math.round(100 * sum(csv.rows, (row) => Number(row[csv.headers.indexOf(name)])))
  return {
    summary,
    daily,
    tender,
    cashiers,
    products,
    customers,
    top,
    net: {
      summary: summary.netCents,
      daily: sum(daily, (r) => r.netCents),
      tender: sum(tender, (r) => r.amountCents),
      cashiers: sum(cashiers, (r) => r.totalSalesCents),
      products: sum(products, (r) => r.totalPriceCents + r.hstCents),
      dailyCsv: column(dailySalesCsv(daily), 'Net'),
      tenderCsv: column(tenderCsv(tender), 'Amount'),
      cashierCsv: column(cashierTotalsCsv(cashiers), 'Total Sales')
    }
  }
}
const allEqual = (cents: number): Record<string, number> => ({
  summary: cents,
  daily: cents,
  tender: cents,
  cashiers: cents,
  products: cents,
  dailyCsv: cents,
  tenderCsv: cents,
  cashierCsv: cents
})

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'refund-reports-it-'))
  const url = `file:${join(workDir, 'test.db')}`
  runCli(['prisma', 'db', 'push', '--skip-generate', '--accept-data-loss'], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe'
  })
  db = new PrismaClient({ datasources: { db: { url } } })
  const user = (fullName: string, role: 'CASHIER' | 'MANAGER'): Promise<{ id: number }> =>
    db.user.create({ data: { fullName, passwordHash: 'x', role } })
  cashierId = (await user('Casey', 'CASHIER')).id
  managerId = (await user('Morgan', 'MANAGER')).id
  customerId = (
    await db.customer.create({
      data: {
        firstName: 'Test',
        lastName: 'Customer',
        phone: '555-0001',
        phoneNormalized: '5550001',
        address: '1 Test St'
      }
    })
  ).id
  // Today's cost differs from the cost at the time of the sale: reports must use the latter.
  productId = (
    await db.product.create({
      data: { sku: 'A', name: 'Vitamin D', costCents: 9999, priceCents: 4425 }
    })
  ).id
})
beforeEach(async () => {
  await db.creditLedgerEntry.deleteMany()
  await db.refund.deleteMany()
  await db.transaction.deleteMany()
  clearReportCache()
})
afterAll(async () => {
  await db.$disconnect()
  rmSync(workDir, { recursive: true, force: true })
})

describe('refunds in reports', () => {
  it('a $50 sale fully refunded the same day nets to $0 everywhere', async () => {
    await refund((await sell()).id, 5000, DAY1)
    const r = await everyReport(DAY1, DAY1)
    expect(r.net).toEqual(allEqual(0))
    expect(r.summary).toMatchObject({ grossCents: 5000, returnsCents: -5000 })
    expect(r.daily).toMatchObject([{ grossCents: 5000, returnsCents: -5000, transactionCount: 1 }])
    expect(r.cashiers).toMatchObject([{ cashierName: 'Casey', totalSalesCents: 0 }])
    expect(r.customers).toMatchObject([{ transactionCount: 1, totalSpentCents: 0 }])
    expect(r.top).toMatchObject([{ quantity: 1, revenueCents: 0 }])
  })

  it('a partial refund the same day comes off every report', async () => {
    await refund((await sell()).id, 2000, DAY1)
    const r = await everyReport(DAY1, DAY1)
    expect(r.net).toEqual(allEqual(3000))
    expect(r.daily[0].returnsCents).toBe(-2000)
    expect(r.customers[0].totalSpentCents).toBe(3000)
    expect(r.top[0].revenueCents).toBe(4425 - 1770)
  })

  it('a next-day refund stays off the sale day and lands on the refund day', async () => {
    await refund((await sell()).id, 5000, DAY2)
    const saleDay = await everyReport(DAY1, DAY1)
    expect(saleDay.net).toEqual(allEqual(5000))
    expect(saleDay.summary.returnsCents).toBe(0)

    const refundDay = await everyReport(DAY2, DAY2)
    expect(refundDay.net).toEqual(allEqual(-5000))
    expect(refundDay.daily).toMatchObject([
      { date: DAY2, transactionCount: 0, grossCents: 0, returnsCents: -5000 }
    ])

    const both = await everyReport(DAY1, DAY2)
    expect(both.net).toEqual(allEqual(0))
    expect(both.daily.map((d) => [d.date, d.netCents])).toEqual([
      [DAY2, -5000],
      [DAY1, 5000]
    ])
  })

  it('keeps the cost with the sale, so a refund comes straight off margin', async () => {
    await refund((await sell()).id, 5000, DAY2)
    const { summary, daily, products, top } = await everyReport(DAY1, DAY2)
    expect(summary).toMatchObject({ cogsCents: COST, marginCents: -COST })
    expect(daily).toMatchObject([
      { date: DAY2, cogsCents: 0, marginCents: -4425 },
      { date: DAY1, cogsCents: COST, marginCents: 4425 - COST }
    ])
    expect(products.reduce((sum, r) => sum + r.profitCents, 0)).toBe(-COST)
    expect(top[0]).toMatchObject({ cogsCents: COST, marginCents: -COST })
  })

  it('several partial refunds add up to exactly the sale, with no stray cents', async () => {
    const { id } = await sell()
    for (const cents of [1667, 1667, 1666]) await refund(id, cents, DAY1)
    const r = await everyReport(DAY1, DAY1)
    expect(r.net).toEqual(allEqual(0))
    expect(r.products).toHaveLength(4)
    expect(r.top[0].revenueCents).toBe(0)
  })

  it('takes a refund off the way it was paid back, and counts every tender once', async () => {
    const { id } = await sell({
      tenderType: 'SPLIT',
      tenders: [
        { method: 'CARD', amountCents: 3000 },
        { method: 'E_TRANSFER', amountCents: 2000 }
      ]
    })
    await refund(id, 1000, DAY1)
    const { tender, net } = await everyReport(DAY1, DAY1)
    expect(Object.fromEntries(tender.map((t) => [t.tender, t.amountCents]))).toEqual({
      Cash: -1000,
      Card: 3000,
      'E-Transfer': 2000,
      'Pharmacy Credit': 0,
      'Points Redeemed': 0
    })
    expect(net).toEqual(allEqual(4000))
  })

  it('ignores refunds on a sale that was voided afterwards', async () => {
    const { id } = await sell()
    await refund(id, 2000, DAY1)
    await db.transaction.update({ where: { id }, data: { status: 'VOIDED' } })
    clearReportCache()
    expect((await everyReport(DAY1, DAY1)).net).toEqual(allEqual(0))
  })

  it('a refund on a tab sale waits for the day the tab was paid, like the sale itself', async () => {
    const { id } = await sell({ tenderType: 'PHARMACY_CREDIT', tabAmountCents: 5000 })
    const entry = (
      type: 'SALE_CHARGE' | 'DEBT_SETTLED',
      cents: number,
      balance: number,
      day: string
    ) =>
      db.creditLedgerEntry.create({
        data: {
          customerId,
          type,
          amountCents: cents,
          balanceAfterCents: balance,
          transactionId: type === 'SALE_CHARGE' ? id : null,
          createdAt: new Date(`${day}T11:00:00`)
        }
      })
    await entry('SALE_CHARGE', -5000, -5000, DAY1)
    await refund(id, 2000, DAY1)
    expect(await getCompleteProductSales(db, DAY1, DAY1)).toHaveLength(0)

    await entry('DEBT_SETTLED', 5000, 0, DAY2)
    clearReportCache()
    const rows = await getCompleteProductSales(db, DAY2, DAY2)
    expect(rows.map((r) => [r.date, r.totalPriceCents])).toEqual([
      [DAY2, 4425],
      [DAY2, -1770]
    ])
  })

  it('shows the refund in the product sales CSV and the copy saved with backups', async () => {
    await refund((await sell()).id, 5000, DAY2)
    const rows = await getCompleteProductSales(db, DAY1, DAY2)
    const meta = { fromDate: DAY1, toDate: DAY2, generatedAt: new Date() }
    for (const csv of [
      buildCompleteProductSalesCsv(rows, meta),
      await exportCompleteSalesReportCsv(db)
    ]) {
      const lines = csv.split('\n')
      expect(lines.at(-3)).toMatch(
        /^2026-03-02,R-\d+,Vitamin D,1,20\.00,44\.25,0\.00,5\.75,44\.25,/
      )
      expect(lines.at(-2)).toMatch(
        /^2026-03-03,R-\d+,Refund: Vitamin D,0,0\.00,0\.00,0\.00,-5\.75,-44\.25,/
      )
      expect(lines.at(-1)).toBe(',,TOTAL,1,,,0.00,0.00,0.00,-20.00')
    }
  })

  it('the report email matches the reports, including the day of a refund', async () => {
    await refund((await sell()).id, 5000, DAY2)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(`2026-03-04T08:00:00`))
      const week = (await buildReportEmailDigest(db, 'WEEKLY')).html
      const cells = (html: string, first: string): string[] => {
        const row = html.split('<tr>').find((r) => r.includes(`>${first}</td>`)) ?? ''
        return [...row.matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1])
      }
      expect(cells(week, DAY1)).toEqual([DAY1, '1', '$50.00', '$0.00', '$50.00', '$44.25', '54.8%'])
      expect(cells(week, DAY2)).toEqual([DAY2, '0', '$0.00', '-$50.00', '-$50.00', '-$44.25', '0.0%'])
      expect(cells(week, 'Cash')[1]).toBe('$0.00')
      expect(cells(week, 'Casey')[2]).toBe('$0.00')
      const day = (await buildReportEmailDigest(db, 'DAILY')).html
      expect(cells(day, 'Cash')[1]).toBe('-$50.00')
      expect(cells(day, 'Casey')[2]).toBe('-$50.00')
    } finally {
      vi.useRealTimers()
    }
  })
})
