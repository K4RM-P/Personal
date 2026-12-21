/**
 * Practice mode. Sales are written only to PracticeSale: no Transaction, ledger, points or stock
 * rows exist for them, so nothing that reports on those tables can ever include them.
 */
import type { PrismaClient, Product } from '@prisma/client'
import type { CreateTransactionPayload, TransactionWithItems } from '../../shared/types'
import { PRACTICE_BLOCKED_MESSAGE } from '../../shared/practice'
import { getSetting, setSetting } from '../db/queries/settingsQueries'
import { computeSaleTotals } from '../db/queries/posQueries'
import { getCustomerDebtBreakdown } from '../db/queries/customerQueries'
import { getSession } from '../auth/session'
import type { SaleTracker } from '../license/saleTracker'

const KEY = 'practice.enabled'
let enabled = false
/** Custom items added at checkout while practising: held in memory, never saved. */
const tempProducts = new Map<number, Product>()

export const isPracticeMode = (): boolean => enabled

export async function loadPracticeMode(db: PrismaClient): Promise<boolean> {
  enabled = (await getSetting(db, KEY)) === 'true'
  return enabled
}

export function assertNotPractice(): void {
  if (enabled) throw new Error(PRACTICE_BLOCKED_MESSAGE)
}

export async function setPracticeMode(
  db: PrismaClient,
  on: boolean,
  sales: Pick<SaleTracker, 'isInProgress'>
): Promise<boolean> {
  if (sales.isInProgress()) throw new Error('Finish or cancel the current sale first.')
  if (on) {
    const unresolved = await db.paymentAttempt.count({
      where: { state: { in: ['PENDING', 'UNKNOWN'] } }
    })
    if (unresolved > 0)
      throw new Error('A real card payment still needs to be resolved on Checkout first.')
  }
  await setSetting(db, KEY, on ? 'true' : 'false')
  enabled = on
  if (!on) tempProducts.clear()
  return enabled
}

export const countPracticeSales = (db: PrismaClient): Promise<number> => db.practiceSale.count()

export async function clearPracticeSales(db: PrismaClient): Promise<number> {
  return (await db.practiceSale.deleteMany()).count
}

export function createPracticeProduct(data: {
  sku: string
  name: string
  costCents: number
  priceCents?: number
}): Product {
  const now = new Date()
  const id = -(tempProducts.size + 1)
  const product = {
    id,
    sku: `PRACTICE${id}`,
    name: data.name,
    costCents: data.costCents,
    priceCents: data.priceCents ?? data.costCents,
    barcode: null,
    isPinned: true,
    fallbackPinned: false,
    createdAt: now,
    updatedAt: now,
    currentOnHand: 0,
    reorderPoint: 0,
    categoryCode: null,
    origin: 'MANUAL',
    sourceItemNumber: null,
    lastCatalogSyncAt: null,
    lastSeenBatchId: null,
    discontinued: false,
    discontinuedAt: null,
    nameOverridden: false,
    costOverridden: false,
    barcodeOverridden: false,
    excludeFromCatalog: true,
    isControlled: false,
    dinOrderingAllowed: false,
    stockZeroSince: null,
    zeroStockDays: 0
  } satisfies Product
  tempProducts.set(id, product)
  return product
}

export async function createPracticeSale(
  db: PrismaClient,
  payload: CreateTransactionPayload
): Promise<TransactionWithItems> {
  const tenders = payload.tenders ?? []
  if (tenders.some((t) => t.paymentAttemptId))
    throw new Error('That card payment is real. Turn off Practice mode to finish it.')

  const { itemDiscountTotal, subtotalCents, billDiscountCents, taxCents, preTaxCents } =
    computeSaleTotals(payload)

  let debtCents = 0
  const debtIds = payload.debtSettlementLedgerEntryIds ?? []
  if (debtIds.length && payload.customerId) {
    const { entries } = await getCustomerDebtBreakdown(db, payload.customerId)
    debtCents = entries
      .filter((e) => debtIds.includes(e.ledgerEntryId))
      .reduce((sum, e) => sum + e.amountCents, 0)
  }
  const surchargeCents = tenders.reduce((sum, t) => sum + (t.surchargeCents ?? 0), 0)
  const totalCents = preTaxCents + taxCents + debtCents + surchargeCents
  if (tenders.reduce((sum, t) => sum + t.amountCents, 0) !== totalCents)
    throw new Error('Every cent must be covered before completing the sale.')

  const userId = getSession()?.userId ?? null
  const row = await db.practiceSale.create({ data: { totalCents, userId } })
  const id = `PRACTICE-${row.id}`
  const now = row.createdAt

  const items: TransactionWithItems['items'] = []
  for (const [i, item] of payload.items.entries()) {
    const product =
      tempProducts.get(item.productId) ??
      (await db.product.findUnique({ where: { id: item.productId } }))
    const discountCents = item.discountCents ?? 0
    items.push({
      id: `${id}-${i + 1}`,
      transactionId: id,
      productId: item.productId,
      product,
      quantity: item.quantity,
      costCents: item.costCents,
      unitPriceCents: item.unitPriceCents,
      discountCents,
      totalCents: item.unitPriceCents * item.quantity - discountCents,
      isVoided: false,
      hstApplied: item.hstApplied !== false,
      lineType: 'PRODUCT'
    })
  }
  if (debtCents > 0) {
    items.push({
      id: `${id}-balance`,
      transactionId: id,
      productId: null,
      product: null,
      quantity: 1,
      costCents: 0,
      unitPriceCents: debtCents,
      discountCents: 0,
      totalCents: debtCents,
      isVoided: false,
      hstApplied: false,
      lineType: 'DEBT_SETTLEMENT'
    })
  }

  const sale = {
    id,
    isPractice: true,
    receiptNumber: `PRACTICE-${String(row.id).padStart(5, '0')}`,
    status: 'COMPLETED',
    subtotalCents,
    taxCents,
    totalCents,
    tenderType:
      tenders.length === 0 ? 'NONE' : tenders.length === 1 ? tenders[0].method : 'SPLIT',
    tenderedCents: tenders.reduce(
      (sum, t) => sum + (t.method === 'CASH' ? (t.cashGivenCents ?? t.amountCents) : t.amountCents),
      0
    ),
    changeCents: tenders.reduce((sum, t) => sum + (t.changeCents ?? 0), 0),
    billDiscountCents,
    discountApplied: itemDiscountTotal + billDiscountCents,
    surchargeCents,
    voidReason: null,
    customerId: payload.customerId ?? null,
    customer: payload.customerId
      ? await db.customer.findUnique({ where: { id: payload.customerId } })
      : null,
    tabAmountCents: tenders
      .filter((t) => t.method === 'PHARMACY_CREDIT')
      .reduce((sum, t) => sum + t.amountCents, 0),
    email: payload.email ?? null,
    userId,
    cashierId: userId,
    voidedByUserId: null,
    discountIssuedByUserId: null,
    processorTransactionId: null,
    cardLast4: null,
    category: null,
    saleType: 'NORMAL',
    createdAt: now,
    updatedAt: now,
    items,
    tenders: tenders.map((t, i) => ({
      ...t,
      id: i + 1,
      transactionId: id,
      sequence: i + 1,
      status: 'COMPLETED',
      createdAt: now,
      completedAt: now
    }))
  } as unknown as TransactionWithItems

  await db.practiceSale.update({ where: { id: row.id }, data: { data: JSON.stringify(sale) } })
  return sale
}
