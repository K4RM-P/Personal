import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCli } from './helpers/runCli'
import {
  clearReportCache,
  getCompleteProductSales,
  getDailySalesBreakdown,
  getDailySalesSummary,
  getTopItems
} from '../main/db/queries/reportQueries'
import { addFunds, adjustCredit } from '../main/db/queries/customerQueries'
import { createTransaction, voidTransaction } from '../main/db/queries/posQueries'
import { processRefund } from '../main/db/queries/refundQueries'
import { buildReportEmailDigest } from '../main/reports/reportEmailTemplate'
import { buildCompleteProductSalesCsv } from '../shared/completeProductSalesCsv'
import { dailySalesCsv } from '../shared/salesReportCsv'

const DAYS = ['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05']
const [DAY1, DAY2, DAY3, DAY4] = DAYS

let db: PrismaClient
let workDir: string
let managerId: number
let productId: number
let otherId: number
let customerId: number

const on = (day: string, time = '10:00:00'): void => {
  vi.setSystemTime(new Date(`${day}T${time}`))
}
/** The database stamps the real time on new rows. Move them to the pretend day. */
const stamped = async <T>(work: Promise<T>): Promise<T> => {
  const result = await work
  const change = {
    where: { createdAt: { gt: new Date('2026-06-01') } },
    data: { createdAt: new Date() }
  }
  await db.transaction.updateMany(change)
  await db.refund.updateMany(change)
  await db.creditLedgerEntry.updateMany(change)
  return result
}
const credit = (cents: number): Promise<unknown> => stamped(addFunds(db, customerId, cents))
type Payload = Parameters<typeof createTransaction>[1]
const sell = (tenders: Payload['tenders'], more: Partial<Payload> = {}): Promise<{ id: string }> =>
  stamped(
    createTransaction(db, {
      items: [{ productId, quantity: 1, costCents: 2000, unitPriceCents: 5000, hstApplied: false }],
      taxRatePercent: 13,
      tenders,
      customerId,
      ...more
    })
  )
const cash = (amountCents: number): Payload['tenders'] => [{ method: 'CASH', amountCents }]
const tab = (amountCents: number): Payload['tenders'] => [
  { method: 'PHARMACY_CREDIT', amountCents }
]
const refund = (transactionId: string, amountCents: number): Promise<unknown> =>
  stamped(
    processRefund(db, { transactionId, amountCents, type: 'CASH', refundedByUserId: managerId })
  )

/** Margin and sales before HST from every report, in cents. Throws the test if they differ. */
async function margin(from: string, to: string): Promise<{ beforeHst: number; margin: number }> {
  clearReportCache()
  const summary = await getDailySalesSummary(db, from, to)
  const daily = await getDailySalesBreakdown(db, from, to)
  const products = await getCompleteProductSales(db, from, to)
  const sum = <T>(rows: T[], pick: (row: T) => number): number =>
    rows.reduce((total, row) => total + pick(row), 0)
  const result = { beforeHst: summary.netBeforeHstCents, margin: summary.marginCents }
  expect({
    beforeHst: sum(daily, (r) => r.netBeforeHstCents),
    margin: sum(daily, (r) => r.marginCents)
  }).toEqual(result)
  expect({
    beforeHst: sum(products, (r) => r.totalPriceCents),
    margin: sum(products, (r) => r.profitCents)
  }).toEqual(result)
  const csv = dailySalesCsv(daily)
  const column = csv.headers.indexOf('Net before HST')
  expect(Math.round(100 * sum(csv.rows, (r) => Number(r[column])))).toBe(result.beforeHst)
  const productCsv = buildCompleteProductSalesCsv(products, {
    fromDate: from,
    toDate: to,
    generatedAt: new Date()
  })
  const profit = productCsv.split('\n').at(-1)!.split(',').at(-1)
  expect(Math.round(100 * Number(profit))).toBe(result.margin)
  return result
}

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'margin-it-'))
  const url = `file:${join(workDir, 'test.db')}`
  runCli(['prisma', 'db', 'push', '--skip-generate', '--accept-data-loss'], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe'
  })
  db = new PrismaClient({ datasources: { db: { url } } })
  managerId = (
    await db.user.create({ data: { fullName: 'Morgan', passwordHash: 'x', role: 'MANAGER' } })
  ).id
  const product = (sku: string): Promise<{ id: number }> =>
    db.product.create({ data: { sku, name: sku, costCents: 2000, priceCents: 5000 } })
  productId = (await product('A')).id
  otherId = (await product('B')).id
})
afterAll(async () => {
  await db.$disconnect()
  rmSync(workDir, { recursive: true, force: true })
})
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await db.creditLedgerEntry.deleteMany()
  await db.refund.deleteMany()
  await db.discount.deleteMany()
  await db.transaction.deleteMany()
  customerId = (
    await db.customer.create({
      data: {
        firstName: 'Tab',
        lastName: 'Customer',
        phone: '1',
        phoneNormalized: '1',
        address: ''
      }
    })
  ).id
  clearReportCache()
  on(DAY1)
  return () => vi.useRealTimers()
})

describe('margin is sales before HST, less cost', () => {
  it('$50 sale without HST: $30 margin, $10 after a $20 refund, -$20 after a full one', async () => {
    const { id } = await sell(cash(5000))
    expect(await margin(DAY1, DAY1)).toEqual({ beforeHst: 5000, margin: 3000 })
    await refund(id, 2000)
    expect(await margin(DAY1, DAY1)).toEqual({ beforeHst: 3000, margin: 1000 })
    await refund(id, 3000)
    expect(await margin(DAY1, DAY1)).toEqual({ beforeHst: 0, margin: -2000 })
  })

  it('$50 sale including $5.75 HST: the HST part of a refund never touches margin', async () => {
    const { id } = await sell(cash(5000), {
      items: [{ productId, quantity: 1, costCents: 2000, unitPriceCents: 4425 }]
    })
    expect(await margin(DAY1, DAY1)).toEqual({ beforeHst: 4425, margin: 2425 })
    // $20.00 back is $17.70 of sales and $2.30 of HST.
    await refund(id, 2000)
    expect(await margin(DAY1, DAY1)).toEqual({ beforeHst: 2655, margin: 655 })
    const [, back] = await getCompleteProductSales(db, DAY1, DAY1)
    expect(back).toMatchObject({ totalPriceCents: -1770, hstCents: -230, profitCents: -1770 })
    on(DAY2)
    await refund(id, 3000)
    expect(await margin(DAY2, DAY2)).toEqual({ beforeHst: -2655, margin: -2655 })
    expect(await margin(DAY1, DAY2)).toEqual({ beforeHst: 0, margin: -2000 })
  })

  it('agrees to the cent with mixed HST, discounts, a card fee and awkward partial refunds', async () => {
    await db.setting.upsert({
      where: { key: 'payment.cardSurchargePercent' },
      update: { value: '2' },
      create: { key: 'payment.cardSurchargePercent', value: '2' }
    })
    // Goods 3 x 3.33 - 0.10 + 7.77 + 5.55 = 23.21, less 1.00 off the bill = 22.21 before HST.
    const items: Payload['items'] = [
      { productId, quantity: 3, costCents: 111, unitPriceCents: 333, discountCents: 10 },
      { productId: otherId, quantity: 1, costCents: 222, unitPriceCents: 777, hstApplied: false },
      { productId: otherId, quantity: 1, costCents: 333, unitPriceCents: 555 }
    ]
    const cost = 3 * 111 + 222 + 333
    const tax = Math.round(((989 + 555) * (1 - 100 / 2321) * 13) / 100)
    const { id } = await sell(cash(2221 + tax), { items, billDiscountCents: 100 })
    expect(await margin(DAY1, DAY1)).toEqual({ beforeHst: 2221, margin: 2221 - cost })
    for (const cents of [701, 1, 333, 7]) {
      await refund(id, cents)
      await margin(DAY1, DAY1)
      const summary = await getDailySalesSummary(db, DAY1, DAY1)
      const products = await getCompleteProductSales(db, DAY1, DAY1)
      expect(products.reduce((n, r) => n + r.totalPriceCents + r.hstCents, 0)).toBe(
        summary.netCents
      )
    }
    await refund(id, 2221 + tax - 1042)
    expect(await margin(DAY1, DAY1)).toEqual({ beforeHst: 0, margin: -cost })
    const top = await getTopItems(db, DAY1, DAY1)
    expect(top.map((t) => t.revenueCents)).toEqual([0, 0])
    expect(top.reduce((n, t) => n + t.marginCents, 0)).toBe(-cost)
  })

  it('leaves card fees out, because they are not a sale of goods', async () => {
    const { id } = await sell(cash(5000))
    await db.transaction.update({ where: { id }, data: { totalCents: 5100, surchargeCents: 100 } })
    expect(await margin(DAY1, DAY1)).toEqual({ beforeHst: 5000, margin: 3000 })
    await refund(id, 5100)
    expect(await margin(DAY1, DAY1)).toEqual({ beforeHst: 0, margin: -2000 })
  })

  it('the report email shows the same margin', async () => {
    const { id } = await sell(cash(5000), {
      items: [{ productId, quantity: 1, costCents: 2000, unitPriceCents: 4425 }]
    })
    await refund(id, 2000)
    clearReportCache()
    on(DAY2)
    const { html } = await buildReportEmailDigest(db, 'DAILY')
    expect(html).toContain('$6.55 (24.7%)')
    expect(html).toMatch(/Net Before HST<\/div><div[^>]*>\$26\.55</)
  })
})

describe('tab sales in the product sales report', () => {
  const productDays = async (): Promise<[string, number][]> => {
    clearReportCache()
    const whole = await getCompleteProductSales(db, DAY1, DAY4)
    const byDay = []
    for (const day of DAYS) {
      clearReportCache()
      byDay.push(...(await getCompleteProductSales(db, day, day)))
    }
    // Day by day and as one period must list the same rows, so nothing is missed or repeated.
    expect(byDay).toEqual(whole)
    return whole.map((r) => [r.date, r.totalPriceCents])
  }

  it('a sale fully covered by credit appears once, on the day of the sale', async () => {
    await credit(8000)
    on(DAY2)
    await sell(tab(5000))
    expect(await productDays()).toEqual([[DAY2, 5000]])
    on(DAY3)
    await credit(1000)
    expect(await productDays()).toEqual([[DAY2, 5000]])
  })

  it('a sale partly covered by credit appears once, on the day the rest is paid', async () => {
    await credit(2000)
    await sell(tab(5000))
    expect(await productDays()).toEqual([])
    on(DAY2)
    await credit(1000)
    expect(await productDays()).toEqual([])
    on(DAY3)
    await credit(9000)
    expect(await productDays()).toEqual([[DAY3, 5000]])
    // The $70 left over covers the next one at once.
    on(DAY4)
    await sell(tab(5000))
    expect(await productDays()).toEqual([
      [DAY3, 5000],
      [DAY4, 5000]
    ])
  })

  it('a tab line and cash on one sale: one row, whether credit covers it or not', async () => {
    await credit(1000)
    const split = [...cash(4000), ...tab(1000)]
    await sell(split)
    on(DAY2)
    await sell(split)
    on(DAY3)
    await credit(1000)
    expect(await productDays()).toEqual([
      [DAY1, 5000],
      [DAY3, 5000]
    ])
  })

  it('two tab lines on one sale wait until both are covered', async () => {
    await credit(2000)
    await sell([...tab(2000), ...tab(3000)])
    expect(await productDays()).toEqual([])
    on(DAY2)
    await credit(3000)
    expect(await productDays()).toEqual([[DAY2, 5000]])
  })

  it('credit used up by a manual adjustment does not cover a sale', async () => {
    await credit(5000)
    await stamped(adjustCredit(db, customerId, -5000, 'Entered by mistake', true))
    await sell(tab(5000))
    expect(await productDays()).toEqual([])
    on(DAY2)
    await credit(5000)
    expect(await productDays()).toEqual([[DAY2, 5000]])
  })

  it('a refund on a credit-covered sale lands on the refund day, and a voided one is left out', async () => {
    await credit(20000)
    const { id } = await sell(tab(5000))
    const voided = await sell(tab(5000))
    await voidTransaction(db, voided.id, 'mistake')
    on(DAY2)
    await refund(id, 2000)
    expect(await productDays()).toEqual([
      [DAY1, 5000],
      [DAY2, -2000]
    ])
  })
})
