import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCli } from './helpers/runCli'
import {
  addFunds,
  adjustCredit,
  createCustomer,
  getCustomerDebtBreakdown
} from '../main/db/queries/customerQueries'
import { createTransaction } from '../main/db/queries/posQueries'
import { markRefundSent, processRefund } from '../main/db/queries/refundQueries'
import {
  clearReportCache,
  getCashierTotals,
  getCompleteProductSales,
  getCustomerDebtReport,
  getDailySalesBreakdown,
  getDailySalesSummary,
  getSalesByTender,
  localDateString
} from '../main/db/queries/reportQueries'

/** Everything here goes through the real checkout and refund code, never hand-written rows. */
let db: PrismaClient
let workDir: string
let productId: number
let managerId: number
let customerId: number
let phone = 0

type Method = 'CASH' | 'CARD' | 'E_TRANSFER' | 'PHARMACY_CREDIT'

/** One sale without HST, paid the ways given. */
const sell = (paid: Partial<Record<Method, number>>): Promise<{ id: string }> => {
  const total = Object.values(paid).reduce((sum, cents) => sum + cents, 0)
  return createTransaction(db, {
    items: [{ productId, quantity: 1, costCents: 2000, unitPriceCents: total }],
    taxRatePercent: 0,
    customerId,
    tenders: Object.entries(paid).map(([method, amountCents]) => ({
      method: method as Method,
      amountCents,
      ...(method === 'CARD' && { processorTransactionId: `card-${++phone}` }),
      ...(method === 'E_TRANSFER' && { eTransferConfirmed: true })
    }))
  })
}
const charge = (cents: number): Promise<{ id: string }> => sell({ PHARMACY_CREDIT: cents })
const pay = (cents: number): Promise<unknown> => addFunds(db, customerId, cents)
const refund = (
  transactionId: string,
  amountCents: number,
  type: 'CASH' | 'TAB_CREDIT' | 'E_TRANSFER'
): Promise<{ id: number }> =>
  processRefund(db, {
    transactionId,
    amountCents,
    type,
    customerEmail: 'someone@example.com',
    refundedByUserId: managerId
  })

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'tabs-owing-it-'))
  const url = `file:${join(workDir, 'test.db')}`
  runCli(['prisma', 'db', 'push', '--skip-generate', '--accept-data-loss'], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe'
  })
  db = new PrismaClient({ datasources: { db: { url } } })
  productId = (
    await db.product.create({ data: { sku: 'A', name: 'A', costCents: 2000, priceCents: 10000 } })
  ).id
  managerId = (
    await db.user.create({ data: { fullName: 'Morgan', passwordHash: 'x', role: 'MANAGER' } })
  ).id
}, 60_000)
beforeEach(async () => {
  await db.creditLedgerEntry.deleteMany()
  await db.refund.deleteMany()
  await db.transaction.deleteMany()
  clearReportCache()
  customerId = (
    await createCustomer(db, {
      firstName: 'Test',
      lastName: 'Customer',
      phone: `555-${1000 + ++phone}`,
      address: '1 Test St'
    })
  ).id
})
afterAll(async () => {
  await db.$disconnect()
  rmSync(workDir, { recursive: true, force: true })
})

describe('customers who owe the most', () => {
  /** What the report says is owed, after checking it against checkout and the tab balance. */
  const owed = async (): Promise<number> => {
    clearReportCache()
    const row = (await getCustomerDebtReport(db)).byBalance.find((r) => r.customerId === customerId)
    const cents = row?.balanceOwedCents ?? 0
    expect(cents).toBe((await getCustomerDebtBreakdown(db, customerId)).totalOutstandingCents)
    const last = await db.creditLedgerEntry.findFirstOrThrow({
      where: { customerId },
      orderBy: { id: 'desc' }
    })
    expect(cents).toBe(Math.max(0, -last.balanceAfterCents))
    return cents
  }

  it('a $60 prepayment, then a $100 charge: owes $40', async () => {
    await pay(6000)
    await charge(10000)
    expect(await owed()).toBe(4000)
  })

  it('a $100 charge, then a $60 payment: owes $40', async () => {
    await charge(10000)
    await pay(6000)
    expect(await owed()).toBe(4000)
  })

  it('money left over from paying one charge comes off the next', async () => {
    await charge(5000)
    await pay(8000)
    await charge(10000)
    expect(await owed()).toBe(7000)
  })

  it('a prepayment spread over several charges, then a part payment', async () => {
    await pay(6000)
    await charge(2500)
    await charge(2500)
    expect(await owed()).toBe(0)
    await charge(10000)
    expect(await owed()).toBe(9000)
    await pay(3000)
    expect(await owed()).toBe(6000)
  })

  it('a refund to the tab lowers what is owed, and credit from one covers a later charge', async () => {
    await pay(6000)
    const { id } = await charge(10000)
    await refund(id, 2500, 'TAB_CREDIT')
    expect(await owed()).toBe(1500)
    await refund(id, 7500, 'TAB_CREDIT')
    expect(await owed()).toBe(0)
    await charge(10000)
    expect(await owed()).toBe(4000)
  })

  it('a cash refund leaves the tab alone', async () => {
    const { id } = await charge(10000)
    await refund(id, 3000, 'CASH')
    expect(await owed()).toBe(10000)
  })

  it('leaves out a customer in credit, or one who owes exactly nothing', async () => {
    await pay(10000)
    await charge(4000)
    expect(await owed()).toBe(0)
    await charge(6000)
    expect(await owed()).toBe(0)
    expect((await getCustomerDebtReport(db)).byBalance).toEqual([])
  })

  it('counts manual adjustments both ways', async () => {
    await adjustCredit(db, customerId, 5000, 'Goodwill', true)
    await adjustCredit(db, customerId, -2000, 'Correction', true)
    await charge(10000)
    expect(await owed()).toBe(7000)
  })

  it('dates the debt from the first charge the prepayment did not cover', async () => {
    const daysAgo = async (days: number): Promise<void> => {
      const last = await db.creditLedgerEntry.findFirstOrThrow({ orderBy: { id: 'desc' } })
      await db.creditLedgerEntry.update({
        where: { id: last.id },
        data: { createdAt: new Date(Date.now() - days * 86_400_000) }
      })
    }
    await pay(6000)
    await daysAgo(90)
    await charge(6000)
    await daysAgo(60)
    await charge(1000)
    await daysAgo(5)
    expect(await owed()).toBe(1000)
    const report = await getCustomerDebtReport(db)
    expect(report.byBalance[0].daysOverdue).toBe(5)
    // The covered $60 charge from 60 days ago must not raise an overdue warning.
    expect(report.warnings).toEqual([])
  })
})

describe('sales reports on real checkout sales', () => {
  const today = localDateString(new Date())
  const reports = async (): Promise<{
    net: Record<string, number>
    by: Record<string, number>
    returns: number
  }> => {
    clearReportCache()
    const summary = await getDailySalesSummary(db, today, today)
    const [daily] = await getDailySalesBreakdown(db, today, today)
    const tender = await getSalesByTender(db, today, today)
    const cashiers = await getCashierTotals(db, today, today)
    const products = await getCompleteProductSales(db, today, today)
    const net = {
      summary: summary.netCents,
      daily: daily.netCents,
      tender: tender.reduce((sum, t) => sum + t.amountCents, 0),
      cashiers: cashiers.reduce((sum, c) => sum + c.totalSalesCents, 0),
      products: products.reduce((sum, p) => sum + p.totalPriceCents + p.hstCents, 0)
    }
    const by = Object.fromEntries(tender.map((t) => [t.tender, t.amountCents]))
    expect(daily.returnsCents).toBe(summary.returnsCents)
    expect(daily.marginCents).toBe(summary.marginCents)
    return { net, by, returns: daily.returnsCents }
  }
  const all = (cents: number): Record<string, number> => ({
    summary: cents,
    daily: cents,
    tender: cents,
    cashiers: cents,
    products: cents
  })

  it('four $100 sales, one refunded in two parts: $370, then $300', async () => {
    const sales: { id: string }[] = []
    for (let i = 0; i < 4; i++) sales.push(await sell({ CASH: 10000 }))
    await refund(sales[0].id, 3000, 'CASH')
    expect(await reports()).toMatchObject({ net: all(37000), returns: -3000 })
    await refund(sales[0].id, 7000, 'CASH')
    expect(await reports()).toMatchObject({ net: all(30000), returns: -10000 })
  })

  it('four $100 sales, one refunded all at once: $300', async () => {
    const sales: { id: string }[] = []
    for (let i = 0; i < 4; i++) sales.push(await sell({ CASH: 10000 }))
    await refund(sales[0].id, 10000, 'CASH')
    expect(await reports()).toMatchObject({ net: all(30000), returns: -10000 })
  })

  it('$40 cash and $60 card is $40 cash and $60 card', async () => {
    await sell({ CASH: 4000, CARD: 6000 })
    expect(await reports()).toMatchObject({ net: all(10000), by: { Cash: 4000, Card: 6000 } })
  })

  it('e-transfer sales show, and so does an e-transfer refund once it is marked as sent', async () => {
    const { id } = await sell({ E_TRANSFER: 10000 })
    await sell({ CASH: 2000, CARD: 3000, E_TRANSFER: 5000 })
    const { id: refundId } = await refund(id, 4000, 'E_TRANSFER')
    const by = { Cash: 2000, Card: 3000 }
    expect(await reports()).toMatchObject({ net: all(20000), by: { ...by, 'E-Transfer': 15000 } })
    await markRefundSent(db, refundId, managerId)
    expect(await reports()).toMatchObject({ net: all(16000), by: { ...by, 'E-Transfer': 11000 } })
  })
})
