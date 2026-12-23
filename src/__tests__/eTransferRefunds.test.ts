import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCli } from './helpers/runCli'
import { listPendingMigrations, runPendingMigrations } from '../main/db/migrate'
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
import { listPendingRefunds, markRefundSent, processRefund } from '../main/db/queries/refundQueries'
import { registerRefundHandlers } from '../main/ipc/refundHandlers'
import { buildReportEmailDigest } from '../main/reports/reportEmailTemplate'
import { clearSession, setSession } from '../main/auth/session'
import { PRACTICE_BLOCKED_CHANNELS } from '../shared/practice'
import { IPC } from '../shared/channels'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  app: { getAppPath: () => process.cwd() },
  BrowserWindow: { getAllWindows: () => [] },
  safeStorage: {},
  ipcMain: { handle: (c: string, fn: (...args: unknown[]) => unknown) => handlers.set(c, fn) }
}))
vi.mock('../main/license/licenseRuntime', () => ({ assertLicenseAllows: () => undefined }))
vi.mock('../main/hardware/drawerTriggers', () => ({ drawerAfterRefund: () => undefined }))

const SALE_DAY = '2026-03-02'
const ASKED_DAY = '2026-03-03'
const SENT_DAY = '2026-03-05'

let db: PrismaClient
let workDir: string
let managerId: number
let cashierId: number
let productId: number
let customerId: number
let saleId: string
let refundId: number

const on = (day: string): void => {
  vi.setSystemTime(new Date(`${day}T12:00:00`))
}
const send = (id = refundId): Promise<{ status: string; sentAt: Date | null }> =>
  markRefundSent(db, id, managerId)
const net = async (day: string): Promise<Record<string, number>> => {
  clearReportCache()
  const sum = (cents: number[]): number => cents.reduce((a, b) => a + b, 0)
  return {
    summary: (await getDailySalesSummary(db, day, day)).netCents,
    daily: sum((await getDailySalesBreakdown(db, day, day)).map((r) => r.netCents)),
    tender: sum((await getSalesByTender(db, day, day)).map((r) => r.amountCents)),
    cashiers: sum((await getCashierTotals(db, day, day)).map((r) => r.totalSalesCents)),
    products: sum(
      (await getCompleteProductSales(db, day, day)).map((r) => r.totalPriceCents + r.hstCents)
    )
  }
}
const all = (cents: number): Record<string, number> => ({
  summary: cents,
  daily: cents,
  tender: cents,
  cashiers: cents,
  products: cents
})

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'etransfer-it-'))
  const url = `file:${join(workDir, 'test.db')}`
  runCli(['prisma', 'db', 'push', '--skip-generate', '--accept-data-loss'], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe'
  })
  db = new PrismaClient({ datasources: { db: { url } } })
  const user = (fullName: string, role: 'CASHIER' | 'MANAGER'): Promise<{ id: number }> =>
    db.user.create({ data: { fullName, passwordHash: 'x', role } })
  managerId = (await user('Morgan', 'MANAGER')).id
  cashierId = (await user('Casey', 'CASHIER')).id
  productId = (
    await db.product.create({ data: { sku: 'A', name: 'A', costCents: 2000, priceCents: 4425 } })
  ).id
  customerId = (
    await db.customer.create({
      data: { firstName: 'Sam', lastName: 'Lee', phone: '1', phoneNormalized: '1', address: '' }
    })
  ).id
  registerRefundHandlers(db)
})
afterAll(async () => {
  await db.$disconnect()
  rmSync(workDir, { recursive: true, force: true })
})
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await db.refund.deleteMany()
  await db.transaction.deleteMany()
  on(SALE_DAY)
  saleId = (
    await db.transaction.create({
      data: {
        receiptNumber: 'R-1',
        subtotalCents: 4425,
        taxCents: 575,
        totalCents: 5000,
        tenderType: 'CASH',
        tenderedCents: 5000,
        changeCents: 0,
        cashierId,
        customerId,
        createdAt: new Date(),
        items: {
          create: [
            { productId, quantity: 1, costCents: 2000, unitPriceCents: 4425, totalCents: 4425 }
          ]
        }
      }
    })
  ).id
  on(ASKED_DAY)
  refundId = (
    await processRefund(db, {
      transactionId: saleId,
      type: 'E_TRANSFER',
      amountCents: 5000,
      customerEmail: 'sam@example.com',
      refundedByUserId: managerId
    })
  ).id
  await db.refund.update({ where: { id: refundId }, data: { createdAt: new Date() } })
  on(SENT_DAY)
})
afterEach(() => {
  clearSession()
  vi.useRealTimers()
})

describe('e-transfer refunds', () => {
  it('wait in a list, uncounted, until marked as sent', async () => {
    expect(await listPendingRefunds(db)).toEqual([
      {
        id: refundId,
        receiptNumber: 'R-1',
        customerName: 'Sam Lee',
        customerEmail: 'sam@example.com',
        amountCents: 5000,
        createdAt: new Date(`${ASKED_DAY}T12:00:00`).toISOString(),
        saleVoided: false
      }
    ])
    expect(await net(SALE_DAY)).toEqual(all(5000))
    expect(await net(ASKED_DAY)).toEqual(all(0))
    expect(await net(SENT_DAY)).toEqual(all(0))
  })

  it('come off every report on the day they were marked, never earlier', async () => {
    expect(await send()).toMatchObject({ status: 'COMPLETED', sentAt: new Date() })
    expect(await net(SALE_DAY)).toEqual(all(5000))
    expect(await net(ASKED_DAY)).toEqual(all(0))
    expect(await net(SENT_DAY)).toEqual(all(-5000))
    expect(await listPendingRefunds(db)).toEqual([])
    const tender = await getSalesByTender(db, SENT_DAY, SENT_DAY)
    expect(tender.find((t) => t.tender === 'E-Transfer')?.amountCents).toBe(-5000)
    const [summary] = await getDailySalesBreakdown(db, SENT_DAY, SENT_DAY)
    expect(summary).toMatchObject({ netBeforeHstCents: -4425, marginCents: -4425 })
    const [customer] = await getCustomerActivityReport(db, SALE_DAY, SENT_DAY)
    expect(customer.totalSpentCents).toBe(0)
    expect((await getTopItems(db, SALE_DAY, SENT_DAY))[0].revenueCents).toBe(0)
  })

  it('update the reports at once, not when the short report cache runs out', async () => {
    expect((await getDailySalesSummary(db, SENT_DAY, SENT_DAY)).netCents).toBe(0)
    await send()
    expect((await getDailySalesSummary(db, SENT_DAY, SENT_DAY)).netCents).toBe(-5000)
  })

  it('a double click, or a second click days later, changes nothing', async () => {
    const results = await Promise.all([send(), send(), send()])
    expect(results.every((r) => r.status === 'COMPLETED')).toBe(true)
    const { sentAt } = await db.refund.findUniqueOrThrow({ where: { id: refundId } })
    on('2026-03-09')
    expect((await send()).sentAt).toEqual(sentAt)
    expect(await net(SENT_DAY)).toEqual(all(-5000))
    expect(await net('2026-03-09')).toEqual(all(0))
    expect(await db.refund.count()).toBe(1)
  })

  it('leaves the sale and every other field of the refund alone', async () => {
    const sale = await db.transaction.findUniqueOrThrow({ where: { id: saleId } })
    const before = await db.refund.findUniqueOrThrow({ where: { id: refundId } })
    await send()
    expect(await db.transaction.findUniqueOrThrow({ where: { id: saleId } })).toEqual(sale)
    expect(await db.refund.findUniqueOrThrow({ where: { id: refundId } })).toEqual({
      ...before,
      status: 'COMPLETED',
      sentAt: new Date(),
      sentByUserId: managerId
    })
  })

  it('only a signed-in manager can see the list or mark one', async () => {
    const call = (channel: string): Promise<unknown> =>
      Promise.resolve().then(() => handlers.get(channel)!(null, { refundId, managerId }))
    for (const session of [
      null,
      { userId: cashierId, fullName: 'Casey', role: 'CASHIER' as const }
    ]) {
      if (session) setSession(session)
      await expect(call(IPC.REFUND_LIST_PENDING)).rejects.toThrow()
      await expect(call(IPC.REFUND_MARK_SENT)).rejects.toThrow()
    }
    expect(await listPendingRefunds(db)).toHaveLength(1)
    await expect(markRefundSent(db, refundId, cashierId)).rejects.toThrow('Manager')
    setSession({ userId: managerId, fullName: 'Morgan', role: 'MANAGER' })
    expect(await call(IPC.REFUND_LIST_PENDING)).toHaveLength(1)
    await call(IPC.REFUND_MARK_SENT)
    expect(await listPendingRefunds(db)).toEqual([])
    expect(PRACTICE_BLOCKED_CHANNELS.has(IPC.REFUND_MARK_SENT)).toBe(true)
  })

  it('refuses a refund that is not there', async () => {
    await expect(send(999999)).rejects.toThrow('could not be found')
  })

  it('the report email says how many are waiting, then counts them', async () => {
    on('2026-03-06')
    const before = (await buildReportEmailDigest(db, 'DAILY')).html
    expect(before).toContain('1 e-transfer refund ($50.00) is waiting to be sent')
    on(SENT_DAY)
    await send()
    on('2026-03-06')
    const after = (await buildReportEmailDigest(db, 'DAILY')).html
    expect(after).not.toContain('waiting to be sent')
    expect(after).toMatch(/Returns<\/div><div[^>]*>-\$50\.00</)
  })
})

describe('updating an installed pharmacy', () => {
  it('keeps old refunds as they were, and stuck ones can be marked', async () => {
    const newMigration = '20261223120000_refund_sent'
    const real = join(process.cwd(), 'prisma', 'migrations')
    const older = join(workDir, 'older-migrations')
    for (const name of readdirSync(real))
      if (name < newMigration) cpSync(join(real, name), join(older, name), { recursive: true })
    const old = new PrismaClient({
      datasources: { db: { url: `file:${join(workDir, 'old.db')}` } }
    })
    try {
      await runPendingMigrations(old, older)
      const run = (sql: string): Promise<number> => old.$executeRawUnsafe(sql)
      const day = (d: string): number => new Date(`${d}T12:00:00`).getTime()
      await run(
        `INSERT INTO "User" (id, fullName, passwordHash, role) VALUES (1, 'Morgan', 'x', 'MANAGER')`
      )
      await run(
        `INSERT INTO "Product" (id, sku, name, costCents, priceCents, updatedAt) VALUES (1, 'A', 'A', 2000, 5000, 0)`
      )
      for (const id of ['cash', 'etransfer']) {
        await run(
          `INSERT INTO "Transaction" (id, receiptNumber, status, subtotalCents, taxCents, totalCents, tenderedCents, changeCents, createdAt, updatedAt) VALUES ('${id}', '${id}', 'REFUNDED', 5000, 0, 5000, 5000, 0, ${day(SALE_DAY)}, 0)`
        )
        await run(
          `INSERT INTO "TransactionItem" (id, transactionId, productId, quantity, costCents, unitPriceCents, totalCents) VALUES ('${id}', '${id}', 1, 1, 2000, 5000, 5000)`
        )
      }
      await run(
        `INSERT INTO "Refund" (id, transactionId, type, amountCents, refundedByUserId, status, createdAt) VALUES (1, 'cash', 'CASH', 5000, 1, 'COMPLETED', ${day(ASKED_DAY)}), (2, 'etransfer', 'E_TRANSFER', 5000, 1, 'PENDING', ${day(ASKED_DAY)})`
      )
      const before = await old.$queryRawUnsafe<object[]>('SELECT * FROM "Refund" ORDER BY id')
      const sales = await old.$queryRawUnsafe('SELECT * FROM "Transaction" ORDER BY id')

      expect(await listPendingMigrations(old, real)).toEqual([newMigration])
      await old.$disconnect() // an update restarts the app
      await runPendingMigrations(old, real)

      expect(await old.$queryRawUnsafe('SELECT * FROM "Refund" ORDER BY id')).toEqual(
        before.map((row) => ({ ...row, sentAt: null, sentByUserId: null }))
      )
      expect(await old.$queryRawUnsafe('SELECT * FROM "Transaction" ORDER BY id')).toEqual(sales)

      const netOn = async (d: string): Promise<number> => {
        clearReportCache()
        return (await getDailySalesSummary(old, d, d)).netCents
      }
      expect([await netOn(SALE_DAY), await netOn(ASKED_DAY), await netOn(SENT_DAY)]).toEqual([
        10000, -5000, 0
      ])
      expect((await listPendingRefunds(old)).map((r) => r.id)).toEqual([2])
      await markRefundSent(old, 2, 1)
      expect([await netOn(SALE_DAY), await netOn(ASKED_DAY), await netOn(SENT_DAY)]).toEqual([
        10000, -5000, -5000
      ])
    } finally {
      await old.$disconnect()
    }
  })
})
