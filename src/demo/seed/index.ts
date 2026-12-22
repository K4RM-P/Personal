/** Fills the demo database with an invented pharmacy, using the app's own functions throughout. */
import type { PrismaClient, Product } from '@prisma/client'
import bcrypt from 'bcryptjs'
import schema from 'virtual:demo-schema'
import { clearSession, setSession, type Session } from '../../main/auth/session'
import { promoteCatalogProduct } from '../../main/catalog/catalogQueries'
import { createBlisterPack } from '../../main/db/queries/blisterQueries'
import {
  addFunds,
  adjustCredit,
  createCustomer,
  getCustomerDetail
} from '../../main/db/queries/customerQueries'
import { createProduct, createTransaction } from '../../main/db/queries/posQueries'
import { processRefund } from '../../main/db/queries/refundQueries'
import {
  saveStoreInfo,
  seedDefaultSettings,
  setSetting
} from '../../main/db/queries/settingsQueries'
import { approvePo, createDraft, getPo, markSentManually } from '../../main/ordering/poService'
import { receiveManual } from '../../main/ordering/receiving'
import { upsertRule } from '../../main/ordering/rules'
import { ensureDefaultSuppliers, linkFromWebcat } from '../../main/ordering/suppliers'
import { DEFAULT_PRICING_TIERS } from '../../shared/pricingEngine'
import type { TenderLineInput } from '../../shared/types'
import { DEMO_CASHIER, DEMO_MANAGER, DEMO_PHARMACY, DEMO_PIN } from '../constants'
import { createMemoryClient } from '../db/memoryClient'
import { buildCatalogue, isStocked } from './catalogue'

const HISTORY_DAYS = 45
const DAY = 86_400_000

/** Same "random" numbers on every visit, so the demo always looks the same. */
function randomizer(seed: number): (max: number) => number {
  let a = seed
  return (max) => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) % max
  }
}

const RealDate = Date
/** Lets past sales go through the normal sale code: "now" is whatever the seed says it is. */
function setClock(at: Date | null): void {
  if (!at) {
    globalThis.Date = RealDate
    return
  }
  const time = at.getTime()
  class SeedDate extends RealDate {
    constructor(...args: [] | [string | number | Date]) {
      super(...((args.length ? args : [time]) as [number]))
    }
    static now(): number {
      return time
    }
    static [Symbol.hasInstance](value: unknown): boolean {
      return Object.prototype.toString.call(value) === '[object Date]'
    }
  }
  globalThis.Date = new Proxy(SeedDate, {
    construct: (target, args, newTarget) =>
      args.length > 1
        ? new RealDate(...(args as [number, number, number]))
        : (Reflect.construct(target, args, newTarget) as object)
  }) as unknown as DateConstructor
}

const FLAGS: [key: string, label: string, description: string, enabled: boolean][] = [
  [
    'otcMode',
    'OTC-Only Mode',
    'Hide prescription workflow and operate strictly as OTC retail POS.',
    false
  ],
  [
    'lowStockAlerts',
    'Low-Stock Alerts',
    'Show warning badge and alerts when product stock falls below minimum threshold.',
    true
  ],
  [
    'customerLookup',
    'Customer Lookup',
    'Enable searching and linking customer profiles at checkout.',
    true
  ],
  [
    'rewardPoints',
    'Reward Points',
    'Enable loyalty points and redemption flows for participating pharmacies.',
    true
  ],
  [
    'lotteryTickets',
    'Ontario Lottery Tickets',
    'Enable lottery ticket sales and win tracking modules.',
    false
  ],
  [
    'chargeAccounts',
    'Charge Accounts',
    'Enable invoicing, statements, and on-account billing.',
    false
  ],
  [
    'customerTabs',
    'Customer Tabs / Store Credit',
    'Enable tab balances, advance fills, and store credit ledger flows.',
    true
  ]
]

// Invented people. Numbers use the 555-01xx range, which is reserved for fiction.
const CUSTOMERS: [first: string, last: string, street: string][] = [
  ['Avery', 'Sample', '12 Example Crescent'],
  ['Morgan', 'Testwell', '48 Placeholder Lane'],
  ['Rowan', 'Fictus', '7 Imaginary Court'],
  ['Quinn', 'Demoson', '230 Specimen Street'],
  ['Harper', 'Mockridge', '91 Sample Avenue'],
  ['Emerson', 'Trialby', '15 Prototype Road'],
  ['Sage', 'Pretendre', '66 Example Crescent'],
  ['Marlow', 'Notreel', '302 Placeholder Lane'],
  ['Finley', 'Madeup', '19 Specimen Street'],
  ['Reese', 'Inventson', '84 Imaginary Court'],
  ['Jules', 'Standin', '5 Prototype Road'],
  ['Blair', 'Examplar', '140 Sample Avenue']
]

async function seedSettings(db: PrismaClient): Promise<void> {
  await seedDefaultSettings(db)
  await saveStoreInfo(db, {
    name: DEMO_PHARMACY,
    address: '100 Sample Street, Toronto, ON M0M 0M0',
    phone: '416-555-0100',
    email: 'hello@example.com',
    hstNumber: '00000 0000 RT0001 (demo)',
    receiptHeader: 'DEMO RECEIPT - NOT A REAL SALE',
    receiptFooter: 'Thank you for trying the Vantis demo.'
  } as Parameters<typeof saveStoreInfo>[1])
  const settings: Record<string, string> = {
    'setup.state': JSON.stringify({ completed: true, current: 'done', steps: {} }),
    'payment.provider': 'simulator',
    'drawer.connection': 'printer',
    'printer.type': 'SYSTEM',
    'printer.deviceName': 'Demo receipt printer',
    'inventory.trackStockOnSale': 'true',
    'backup.promptOnLogout': 'false',
    'backup.drivePath': 'Demo USB drive',
    'backup.driveName': 'Demo USB drive'
  }
  for (const [key, value] of Object.entries(settings)) await setSetting(db, key, value)
  for (const [key, label, description, enabled] of FLAGS)
    await db.featureFlag.create({ data: { key, label, description, enabled } })
  for (const [orderIndex, tier] of DEFAULT_PRICING_TIERS.entries())
    await db.pricingTier.create({
      data: {
        id: tier.id,
        minCostCents: tier.minCostCents,
        maxCostCents: tier.maxCostCents,
        markupPercent: tier.markupPercent,
        orderIndex
      }
    })
}

async function seedProducts(db: PrismaClient, random: (max: number) => number): Promise<Product[]> {
  const rows = buildCatalogue()
  const batch = await db.catalogImportBatch.create({
    data: {
      filename: 'demo-catalogue.txt',
      fileSizeBytes: rows.length * 398,
      status: 'committed',
      completedAt: new Date(),
      totalLines: rows.length,
      productsNew: rows.length,
      isActive: true
    }
  })
  await db.catalogProduct.createMany({
    data: rows.map((r) => ({
      ...r,
      province: 'ONT',
      effectiveDate: '20260901',
      gtinPrimaryNorm: r.gtinPrimary.replace(/^0+/, ''),
      importBatchId: batch.id
    }))
  })
  const seen = new Set<string>()
  for (const [i, row] of rows.entries()) {
    if (!isStocked(row, seen)) continue
    const { productId } = await promoteCatalogProduct(db, i + 1)
    // A few items run low or out, so alerts and order suggestions have something to show.
    const low = seen.size % 9 === 0
    await db.product.update({
      where: { id: productId },
      data: {
        categoryCode: row.categoryCode,
        currentOnHand: low ? 28 + random(8) : 90 + random(60),
        reorderPoint: 8
      }
    })
  }
  const products = await db.product.findMany({ orderBy: { id: 'asc' } })
  for (const [sku, name, costCents] of [
    ['CARD-001', 'Greeting card, blank', 140],
    ['GIFT-001', 'Gift bag, medium', 165],
    ['PILL-007', 'Weekly pill organizer', 320]
  ] as const)
    await createProduct(db, { sku, name, costCents })
  return products
}

async function cardTender(
  db: PrismaClient,
  n: number,
  amountCents: number
): Promise<TenderLineInput> {
  const providerTxnId = `DEMO-PAST-${n}`
  const attempt = await db.paymentAttempt.create({
    data: {
      idempotencyKey: `seed-${n}`,
      kind: 'CHARGE',
      provider: 'simulator',
      registerId: 'demo-register',
      orderRef: `seed-${n}`,
      amountCents,
      state: 'APPROVED',
      providerTxnId,
      cardBrand: 'Demo card',
      cardLast4: '0000',
      cardKind: 'CREDIT',
      entryMethod: 'SIMULATED',
      authCode: 'DEMO',
      completedAt: new Date()
    }
  })
  return {
    method: 'CARD',
    amountCents,
    cardType: 'CREDIT',
    processorTransactionId: providerTxnId,
    cardLastFour: '0000',
    paymentAttemptId: attempt.id,
    cardBrand: 'Demo card',
    entryMethod: 'SIMULATED',
    authCode: 'DEMO'
  }
}

function cashTender(amountCents: number): TenderLineInput {
  const cashGivenCents = Math.ceil(amountCents / 500) * 500
  return { method: 'CASH', amountCents, cashGivenCents, changeCents: cashGivenCents - amountCents }
}

/** Sale times for one day, during opening hours and never in the future. */
function saleTimes(day: Date, now: number, random: (max: number) => number): number[] {
  const busy = [4, 9, 8, 7, 9, 11, 7][day.getDay()]
  const open = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9).getTime()
  const times = Array.from(
    { length: busy + random(4) },
    () => open + random(9 * 60) * 60_000 + random(60) * 1000
  )
  return times.filter((t) => t < now - 60_000).sort((a, b) => a - b)
}

async function seedSales(
  db: PrismaClient,
  products: Product[],
  customerIds: number[],
  staff: Session[],
  random: (max: number) => number,
  now: number
): Promise<void> {
  const tabCustomers = customerIds.slice(0, 4)
  let n = 0
  for (let ago = HISTORY_DAYS; ago >= 0; ago--) {
    for (const time of saleTimes(new RealDate(now - ago * DAY), now, random)) {
      n++
      setClock(new RealDate(time))
      setSession(staff[random(4) === 0 ? 0 : 1])
      const picked = new Set<Product>()
      const lines = 1 + random(3)
      // Squaring favours the first products, so there are clear best sellers.
      while (picked.size < lines)
        picked.add(products[Math.floor((random(1000) ** 2 / 1_000_000) * products.length)])
      const items = [...picked].map((p) => ({
        productId: p.id,
        quantity: random(5) === 0 ? 2 : 1,
        costCents: p.costCents,
        unitPriceCents: p.priceCents,
        hstApplied: true
      }))
      const subtotal = items.reduce((s, i) => s + i.quantity * i.unitPriceCents, 0)
      const billDiscountCents = random(14) === 0 ? Math.round(subtotal * 0.1) : 0
      const total = subtotal - billDiscountCents + Math.round((subtotal - billDiscountCents) * 0.13)

      const kind = random(20)
      const onTab = kind === 0
      const customerId = onTab
        ? tabCustomers[random(tabCustomers.length)]
        : random(3) === 0
          ? customerIds[random(customerIds.length)]
          : undefined
      let tenders: TenderLineInput[]
      if (onTab) tenders = [{ method: 'PHARMACY_CREDIT', amountCents: total }]
      else if (kind < 8) tenders = [cashTender(total)]
      else if (kind < 10 && total > 2000) {
        const cash = Math.floor(total / 2000) * 1000
        tenders = [cashTender(cash), await cardTender(db, n, total - cash)]
      } else tenders = [await cardTender(db, n, total)]

      const sale = await createTransaction(db, {
        items,
        taxRatePercent: 13,
        customerId,
        billDiscountCents,
        tenders
      })
      if (ago > 0 && n % 67 === 0 && !onTab)
        await processRefund(db, {
          transactionId: sale.id,
          type: 'CASH',
          amountCents: Math.min(items[0].unitPriceCents, sale.totalCents),
          reason: 'Unopened item returned',
          refundedByUserId: staff[0].userId
        })
    }
  }
  // Tabs start tidy: one customer has credit on file, three owe a round amount.
  setClock(new RealDate(now - 60_000))
  setSession(staff[0])
  const targets = [-4250, -1875, -960, 0]
  for (const [i, id] of tabCustomers.entries()) {
    const { currentBalanceCents } = await getCustomerDetail(db, id)
    const change = targets[i] - currentBalanceCents
    if (change !== 0) await adjustCredit(db, id, change, 'Opening demo balance', true)
  }
  await addFunds(db, customerIds[4], 5000, 'Prepaid at the counter')
}

async function seedOrdering(
  db: PrismaClient,
  products: Product[],
  manager: Session,
  now: number
): Promise<void> {
  const actor = { userId: manager.userId, name: manager.fullName }
  await ensureDefaultSuppliers(db)
  const mckesson = await db.supplier.findUniqueOrThrow({ where: { code: 'MCKESSON' } })
  // The built-in practice supplier: orders look sent, but go nowhere.
  await db.supplier.update({ where: { id: mckesson.id }, data: { orderingMethod: 'fake' } })
  await linkFromWebcat(db, actor, mckesson.id)
  for (const p of products)
    await upsertRule(db, actor, { productId: p.id, mode: 'MINMAX', minQty: 8, maxQty: 30 })

  const links = await db.supplierItem.findMany({ orderBy: { id: 'asc' } })
  const lines = (from: number, count: number): { supplierItemId: number; qty: number }[] =>
    links.slice(from, from + count).map((l, i) => ({ supplierItemId: l.id, qty: 6 + (i % 3) * 6 }))
  const order = (from: number, count: number): ReturnType<typeof createDraft> =>
    createDraft(db, actor, { supplierId: mckesson.id, lines: lines(from, count) })

  setClock(new RealDate(now - 6 * DAY))
  const received = await order(0, 6)
  await approvePo(db, actor, received.id)
  await markSentManually(db, actor, received.id, 'DEMO-1001')
  setClock(new RealDate(now - 5 * DAY))
  const detail = await getPo(db, received.id)
  await receiveManual(
    db,
    actor,
    received.id,
    detail.lines.map((l) => ({ poLineId: l.id, qty: l.qtyOrdered }))
  )
  setClock(new RealDate(now - DAY))
  const sent = await order(8, 5)
  await approvePo(db, actor, sent.id)
  await markSentManually(db, actor, sent.id, 'DEMO-1002')
  setClock(new RealDate(now - 60 * 60_000))
  await order(15, 4)

  // Two sold-out shelves for the alerts and the order pad.
  for (const p of [products[11], products[25]])
    await db.product.update({
      where: { id: p.id },
      data: { currentOnHand: 0, stockZeroSince: new RealDate(now - 2 * DAY) }
    })
}

export async function createDemoDatabase(): Promise<PrismaClient> {
  const db = createMemoryClient(schema) as PrismaClient
  const random = randomizer(20_260)
  const now = Date.now()
  try {
    setClock(new RealDate(now - (HISTORY_DAYS + 5) * DAY))
    await seedSettings(db)
    const passwordHash = await bcrypt.hash(DEMO_PIN, 4)
    const staff: Session[] = []
    for (const [fullName, role] of [
      [DEMO_MANAGER, 'MANAGER'],
      [DEMO_CASHIER, 'CASHIER']
    ] as const) {
      const { id } = await db.user.create({ data: { fullName, role, passwordHash } })
      staff.push({ userId: id, fullName, role })
    }
    setSession(staff[0])

    const customerIds: number[] = []
    for (const [i, [firstName, lastName, street]] of CUSTOMERS.entries()) {
      const customer = await createCustomer(db, {
        firstName,
        lastName,
        phone: `416-555-01${String(i + 10)}`,
        address: `${street}, Toronto, ON`,
        email: `${firstName.toLowerCase()}@example.com`
      })
      customerIds.push(customer.id)
    }
    const products = await seedProducts(db, random)
    await seedSales(db, products, customerIds, staff, random, now)
    await seedOrdering(db, products, staff[0], now)

    setClock(new RealDate(now))
    for (const [i, customerId] of customerIds.slice(5, 9).entries())
      await createBlisterPack(db, {
        customerId,
        intervalDays: 28,
        dueDate: new RealDate(now + (i * 4 - 2) * DAY),
        numPrescriptions: 3 + i,
        preparedBy: i % 2 ? 'DM' : 'DC'
      })
  } finally {
    setClock(null)
    clearSession()
  }
  return db
}
