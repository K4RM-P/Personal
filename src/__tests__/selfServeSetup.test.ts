import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { runCli } from './helpers/runCli'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { deflateRawSync } from 'zlib'
import { ensureSetupState, saveSetupState } from '../main/setup/setupState'
import {
  advanceStep,
  formatLicenseKeyTyping,
  initialSetupState,
  isCompleteLicenseKey,
  previousStep,
  priceExamples,
  STARTER_PRICING_TIERS
} from '../shared/setup'
import {
  guessMapping,
  parseBalanceCents,
  TEMPLATE_HEADERS,
  validateImportRows
} from '../shared/customerImport'
import { parseSpreadsheet } from '../main/customers/spreadsheet'
import { commitImport, previewImport, undoImport } from '../main/customers/importService'
import {
  createCustomer,
  getCustomerDebtBreakdown,
  getCustomerDetail,
  addFunds
} from '../main/db/queries/customerQueries'
import { createTransaction } from '../main/db/queries/posQueries'
import { wipeAllData } from '../main/db/queries/dangerZoneQueries'
import * as reports from '../main/db/queries/reportQueries'
import {
  clearPracticeSales,
  createPracticeProduct,
  createPracticeSale,
  setPracticeMode
} from '../main/practice/practice'
import { PRACTICE_BLOCKED_CHANNELS } from '../shared/practice'
import { IPC } from '../shared/channels'
import { buildReceiptHtml } from '../main/receipt/receiptTemplate'

vi.mock('../main/customerDisplay/slideMediaStore', () => ({ deleteAllSlideMedia: async () => {} }))

// These tests wipe every table, so they use a database no other test file shares.
const url = `file:${join(mkdtempSync(join(tmpdir(), 'vantis-setup-')), 'setup.db')}`
const db = new PrismaClient({ datasources: { db: { url } } })
const HEADER = TEMPLATE_HEADERS.join(',')
const csv = (...rows: string[]): Buffer => Buffer.from([HEADER, ...rows].join('\n'))
const mapping = guessMapping(TEMPLATE_HEADERS)

beforeAll(() => {
  runCli(['prisma', 'migrate', 'deploy'], { stdio: 'ignore', env: { ...process.env, DATABASE_URL: url } })
}, 60_000)
beforeEach(async () => {
  await wipeAllData(db)
  reports.clearReportCache()
})
afterAll(async () => db.$disconnect())

const manager = () =>
  db.user.create({ data: { fullName: 'Owner', passwordHash: 'x', role: 'MANAGER' } })
const product = (onHand = 10) =>
  db.product.create({
    data: { sku: 'A1', name: 'Thing', costCents: 500, priceCents: 1000, currentOnHand: onHand }
  })

describe('setup detection and progress', () => {
  it('starts setup on a fresh database', async () => {
    expect(await ensureSetupState(db)).toEqual(initialSetupState())
  })

  it.each([
    ['a user', () => manager()],
    ['a product', () => product()],
    [
      'a sale',
      () =>
        db.transaction.create({
          data: {
            receiptNumber: '1',
            subtotalCents: 1,
            taxCents: 0,
            totalCents: 1,
            tenderedCents: 1,
            changeCents: 0
          }
        })
    ]
  ])('never shows for an existing install with %s', async (_label, make) => {
    await make()
    expect((await ensureSetupState(db)).completed).toBe(true)
  })

  it('resumes where it stopped, even after the owner and products exist', async () => {
    let state = await ensureSetupState(db)
    state = advanceStep(advanceStep(state, 'done'), 'done')
    await saveSetupState(db, state)
    await manager()
    await product()
    const resumed = await ensureSetupState(db)
    expect(resumed.completed).toBe(false)
    expect(resumed.current).toBe('pharmacy')
    expect(resumed.steps).toEqual({ welcome: 'done', license: 'done' })
  })

  it('stays finished once finished', async () => {
    const state = await ensureSetupState(db)
    await saveSetupState(db, { ...state, completed: true })
    expect((await saveSetupState(db, initialSetupState())).completed).toBe(true)
  })

  it('moves back and forth without losing completed steps', () => {
    let s = advanceStep(initialSetupState(), 'done')
    s = advanceStep(previousStep(s), 'skipped')
    expect(s.steps.welcome).toBe('done')
    expect(s.current).toBe('license')
  })

  it('formats license keys while typing or pasting', () => {
    expect(formatLicenseKeyTyping('vn')).toBe('VN')
    expect(formatLicenseKeyTyping('vnts 7k2qd')).toBe('VNTS-7K2QD')
    const full = formatLicenseKeyTyping('  vnts7k2qd0m9xr7k2qd0m9xr7k2qdOilxr ')
    expect(full).toBe('VNTS-7K2QD-0M9XR-7K2QD-0M9XR-7K2QD-011XR')
    expect(isCompleteLicenseKey(full)).toBe(true)
  })

  it('shows price examples in whole cents', () => {
    expect(priceExamples(STARTER_PRICING_TIERS).map((e) => e.priceCents)).toEqual([750, 1600, 3840])
  })
})

describe('customer import', () => {
  it('parses money without floating point', () => {
    expect(parseBalanceCents('$1,204.05')).toBe(120405)
    expect(parseBalanceCents('0.29')).toBe(29)
    expect(parseBalanceCents('-5')).toBe(-500)
    expect(parseBalanceCents('(5.50)')).toBe(-550)
    expect(parseBalanceCents('')).toBe(0)
    expect(parseBalanceCents('abc')).toBeNull()
    expect(parseBalanceCents('1.005')).toBeNull()
  })

  it('reports row-level problems', () => {
    const rows = validateImportRows(
      [
        ['A', 'One', '416-555-0001', 'a@x.ca', '10', ''],
        ['B', 'Two', '123', '', 'lots', ''],
        ['C', 'Three', '(416) 555-0001', '', '', ''],
        ['D', 'Four', '416 555 9999', '', '', ''],
        ['', '', '', '', '', ''],
        ['E', 'Five', '', 'OLD@x.ca', '', '']
      ],
      mapping,
      [{ phoneNormalized: '4165559999', email: 'old@x.ca' }]
    )
    expect(rows[0].errors).toEqual([])
    expect(rows[1].errors.join(' ')).toMatch(/Phone.*not a number/)
    expect(rows[2].errors[0]).toMatch(/row 2/)
    expect(rows[3].errors[0]).toMatch(/already exists/)
    expect(rows[4].errors[0]).toMatch(/name/)
    expect(rows[5].errors[0]).toMatch(/email already exists/)
  })

  it('reads xlsx files', () => {
    const xlsx = zip({
      'xl/sharedStrings.xml':
        '<sst><si><t>first name</t></si><si><t>Ann &amp; Co</t></si><si><t>current tab balance</t></si></sst>',
      'xl/worksheets/sheet1.xml':
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>2</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"/><c r="C2"><v>12.300000000000001</v></c></row></sheetData></worksheet>'
    })
    expect(parseSpreadsheet(xlsx, 'a.xlsx')).toEqual([
      ['first name', '', 'current tab balance'],
      ['Ann & Co', '', '12.3']
    ])
  })

  it('creates exactly one opening ledger entry per balance, in cents', async () => {
    const user = await manager()
    const file = csv(
      'Owes,Money,416-555-0001,,12.34,',
      'Has,Credit,416-555-0002,,-5.00,',
      'No,Balance,416-555-0003,,,'
    )
    expect((await previewImport(db, file, 'c.csv', mapping)).owedCents).toBe(734)
    const result = await commitImport(db, file, 'c.csv', mapping, user.id)
    expect(result).toMatchObject({ customers: 3, balances: 2, skipped: 0, owedCents: 734 })

    const entries = await db.creditLedgerEntry.findMany({ orderBy: { customerId: 'asc' } })
    expect(entries.map((e) => [e.type, e.amountCents, e.balanceAfterCents])).toEqual([
      ['OPENING_BALANCE', -1234, -1234],
      ['OPENING_BALANCE', 500, 500]
    ])
    expect(entries[0]).toMatchObject({
      note: 'Opening balance carried over',
      createdByUserId: user.id,
      importBatchId: result.batchId
    })

    const debt = await getCustomerDebtBreakdown(db, entries[0].customerId)
    expect(debt.totalOutstandingCents).toBe(1234)
    expect(debt.entries[0].type).toBe('OPENING_BALANCE')

    // Paying part of it through a sale uses the normal debt settlement path.
    const p = await product()
    await createTransaction(db, {
      items: [{ productId: p.id, quantity: 1, costCents: 500, unitPriceCents: 1000 }],
      taxRatePercent: 0,
      customerId: entries[0].customerId,
      debtSettlementLedgerEntryIds: [debt.entries[0].ledgerEntryId],
      tenders: [{ method: 'CASH', amountCents: 2234 }]
    })
    expect((await getCustomerDetail(db, entries[0].customerId)).currentBalanceCents).toBe(0)
  })

  it('skips people who already exist, so a second import adds nothing', async () => {
    const user = await manager()
    const file = csv('A,One,416-555-0001,,1,')
    await commitImport(db, file, 'c.csv', mapping, user.id)
    await expect(commitImport(db, file, 'c.csv', mapping, user.id)).rejects.toThrow(/No rows/)
    expect(await db.customer.count()).toBe(1)
  })

  it('undo removes only the untouched customers of that batch', async () => {
    const user = await manager()
    const other = await createCustomer(db, {
      firstName: 'Already',
      lastName: 'Here',
      phone: '416-555-0100',
      address: 'x'
    })
    await addFunds(db, other.id, 100)
    const { batchId } = await commitImport(
      db,
      csv('A,One,416-555-0001,,1,', 'B,Two,416-555-0002,,2,'),
      'c.csv',
      mapping,
      user.id
    )
    const touched = await db.customer.findFirstOrThrow({ where: { firstName: 'B' } })
    await addFunds(db, touched.id, 100)

    expect(await undoImport(db, batchId)).toEqual({ removed: 1, kept: 1 })
    expect((await db.customer.findMany()).map((c) => c.firstName).sort()).toEqual(['Already', 'B'])
    expect(await db.creditLedgerEntry.count()).toBe(3)
    await expect(undoImport(db, batchId)).rejects.toThrow(/already/)
  })
})

describe('practice mode', () => {
  const today = () => new Date().toISOString()
  async function snapshot() {
    reports.clearReportCache()
    const from = new Date(Date.now() - 86_400_000).toISOString()
    const to = new Date(Date.now() + 86_400_000).toISOString()
    return {
      daily: await reports.getDailySalesSummary(db, today()),
      top: await reports.getTopItems(db, from, to),
      slow: await reports.getSlowItems(db, from, to),
      breakdown: await reports.getDailySalesBreakdown(db, from, to),
      tender: await reports.getSalesByTender(db, from, to),
      cashiers: await reports.getCashierTotals(db, from, to),
      inventory: await reports.getCurrentInventoryValuation(db),
      credit: await reports.getCreditHealth(db),
      activity: await reports.getCustomerActivityReport(db, from, to),
      debts: await reports.getCustomerDebtReport(db),
      alerts: await reports.getAlerts(db),
      dashboard: await reports.getDashboardData(db),
      complete: await reports.getCompleteProductSales(db, from, to),
      products: await db.product.findMany(),
      ledger: await db.creditLedgerEntry.findMany(),
      points: await db.loyaltyPointEvent.findMany(),
      transactions: await db.transaction.count(),
      tenders: await db.transactionTender.count(),
      sequence: await db.receiptSequence.findMany()
    }
  }
  // Timestamps generated inside a report differ between runs and are not totals.
  const stable = (v: unknown): string =>
    JSON.stringify(v).replace(/"(generatedAt|asOf|lastUpdated)":"[^"]*"/g, '')

  it('never changes any report, tab balance, loyalty or stock count', async () => {
    await db.featureFlag.create({ data: { key: 'customerTabs', enabled: true, label: 't' } })
    await db.featureFlag.create({ data: { key: 'rewardPoints', enabled: true, label: 'r' } })
    await db.setting.create({ data: { key: 'inventory.trackStockOnSale', value: 'true' } })
    const p = await product()
    const c = await createCustomer(db, {
      firstName: 'Tab',
      lastName: 'Holder',
      phone: '416-555-0001',
      address: 'x'
    })
    // One real tab sale so the reports have something to show.
    await createTransaction(db, {
      items: [{ productId: p.id, quantity: 1, costCents: 500, unitPriceCents: 1000 }],
      taxRatePercent: 13,
      customerId: c.id,
      tenders: [{ method: 'PHARMACY_CREDIT', amountCents: 1130 }]
    })
    const before = stable(await snapshot())

    const custom = createPracticeProduct({ sku: 'X', name: 'Custom', costCents: 100 })
    const debt = await getCustomerDebtBreakdown(db, c.id)
    const sale = await createPracticeSale(db, {
      items: [
        { productId: p.id, quantity: 3, costCents: 500, unitPriceCents: 1000 },
        { productId: custom.id, quantity: 1, costCents: 100, unitPriceCents: 100 }
      ],
      taxRatePercent: 13,
      customerId: c.id,
      debtSettlementLedgerEntryIds: [debt.entries[0].ledgerEntryId],
      tenders: [{ method: 'CASH', amountCents: 3503 + 1130 }]
    })
    expect(sale.isPractice).toBe(true)
    expect(sale.totalCents).toBe(4633)
    expect(buildReceiptHtml({ transaction: sale })).toContain('PRACTICE - NOT A SALE')
    expect(await db.practiceSale.count()).toBe(1)
    expect(stable(await snapshot())).toBe(before)

    expect(await clearPracticeSales(db)).toBe(1)
    expect(stable(await snapshot())).toBe(before)
  })

  it('refuses a real terminal payment and cannot be toggled mid-sale', async () => {
    const p = await product()
    await expect(
      createPracticeSale(db, {
        items: [{ productId: p.id, quantity: 1, costCents: 500, unitPriceCents: 1000 }],
        taxRatePercent: 0,
        tenders: [{ method: 'CARD', amountCents: 1000, paymentAttemptId: 1 }]
      })
    ).rejects.toThrow(/real/)
    await expect(setPracticeMode(db, true, { isInProgress: () => true })).rejects.toThrow(/sale/)
  })

  it('blocks every channel that would change real records', () => {
    for (const channel of [
      IPC.TERMINAL_CHARGE,
      IPC.REFUND_PROCESS,
      IPC.REFUND_MARK_SENT,
      IPC.TRANSACTION_VOID,
      IPC.CUSTOMER_ADD_FUNDS,
      IPC.BLISTER_DISPENSE,
      IPC.ORD_PO_SEND
    ])
      expect(PRACTICE_BLOCKED_CHANNELS.has(channel)).toBe(true)
    expect(PRACTICE_BLOCKED_CHANNELS.has(IPC.TRANSACTION_CREATE)).toBe(false)
  })
})

/** Just enough of a zip writer to build an .xlsx in memory. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text))
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(8, 10)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(offset, 42)
    locals.push(local, Buffer.from(name), data)
    central.push(entry, Buffer.from(name))
    offset += 30 + name.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...central, end])
}
