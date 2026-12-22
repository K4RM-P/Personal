/** The browser demo's in-memory database must behave like Prisma for the calls the app makes. */
import { readFileSync } from 'node:fs'
import type { PrismaClient } from '@prisma/client'
import { beforeEach, describe, expect, it } from 'vitest'
import { createMemoryClient } from '../demo/db/memoryClient'
import { parseSchema } from '../demo/db/parseSchema'
import {
  addFunds,
  createCustomer,
  getCustomerDebtBreakdown,
  getCustomerDetail
} from '../main/db/queries/customerQueries'
import { createTransaction, voidTransaction } from '../main/db/queries/posQueries'
import { processRefund } from '../main/db/queries/refundQueries'

const schema = parseSchema(readFileSync('prisma/schema.prisma', 'utf8'))
let db: PrismaClient

const product = (sku: string, priceCents = 1000): Promise<{ id: number }> =>
  db.product.create({ data: { sku, name: `Item ${sku}`, costCents: 400, priceCents } })

beforeEach(() => {
  db = createMemoryClient(schema) as PrismaClient
})

describe('schema parser', () => {
  it('reads defaults, unique keys and both sides of a relation', () => {
    expect(schema.Product.fields.costOverridden.default).toEqual({ kind: 'literal', value: false })
    expect(schema.SupplierItem.uniques).toContainEqual(['supplierId', 'productId'])
    expect(schema.TransactionItem.fields.transaction.relation).toMatchObject({
      localField: 'transactionId',
      foreignField: 'id',
      owner: true,
      onDelete: 'Cascade'
    })
    expect(schema.Transaction.fields.items.relation).toMatchObject({
      localField: 'id',
      foreignField: 'transactionId',
      owner: false
    })
  })
})

describe('in-memory database', () => {
  it('fills defaults and refuses duplicates', async () => {
    const p = await db.product.create({
      data: { sku: 'A', name: 'A', costCents: 1, priceCents: 2, barcode: '1' }
    })
    expect(p).toMatchObject({ id: 1, currentOnHand: 0, origin: 'MANUAL', discontinuedAt: null })
    expect(p.createdAt).toBeInstanceOf(Date)
    await expect(
      db.product.create({ data: { sku: 'A', name: 'B', costCents: 1, priceCents: 2 } })
    ).rejects.toMatchObject({ code: 'P2002' })
  })

  it('filters, sorts, pages and groups', async () => {
    for (const [i, sku] of ['c', 'a', 'b'].entries()) await product(sku, (i + 1) * 100)
    const page = await db.product.findMany({
      where: { OR: [{ sku: { contains: 'A' } }, { priceCents: { gte: 300 } }], NOT: { sku: 'x' } },
      orderBy: { sku: 'desc' }
    })
    expect(page.map((p) => p.sku)).toEqual(['b', 'a'])
    expect(await db.product.findMany({ orderBy: { sku: 'asc' }, skip: 1, take: 1 })).toHaveLength(1)
    const [group] = await db.product.groupBy({
      by: ['origin'],
      _sum: { priceCents: true },
      _count: true
    })
    expect(group).toMatchObject({ origin: 'MANUAL', _sum: { priceCents: 600 }, _count: 3 })
  })

  it('undoes everything when a transaction fails', async () => {
    const { id } = await product('A')
    await expect(
      db.$transaction(async (tx) => {
        await tx.product.update({ where: { id }, data: { currentOnHand: { increment: 5 } } })
        await tx.product.create({ data: { sku: 'B', name: 'B', costCents: 1, priceCents: 1 } })
        throw new Error('stop')
      })
    ).rejects.toThrow('stop')
    expect(await db.product.findMany({ select: { sku: true, currentOnHand: true } })).toEqual([
      { sku: 'A', currentOnHand: 0 }
    ])
  })

  it('deletes children that cascade and keeps rows that are still referenced', async () => {
    const { id: productId } = await product('A')
    const sale = await createTransaction(db, {
      items: [{ productId, quantity: 1, costCents: 400, unitPriceCents: 1000 }],
      taxRatePercent: 0,
      tenders: [{ method: 'CASH', amountCents: 1000 }]
    })
    await db.transactionTender.deleteMany({ where: { transactionId: sale.id } })
    await db.transaction.delete({ where: { id: sale.id } })
    expect(await db.transactionItem.count()).toBe(0)
    expect(await db.product.count()).toBe(1)
  })
})

describe("the app's own sale code on the demo database", () => {
  it('handles a split sale with a tab, then a refund to the tab', async () => {
    const { id: productId } = await product('A')
    const customer = await createCustomer(db, {
      firstName: 'Avery',
      lastName: 'Sample',
      phone: '416-555-0110',
      address: '12 Example Crescent'
    })
    const manager = await db.user.create({
      data: { fullName: 'Demo Manager', passwordHash: '', role: 'MANAGER' }
    })
    const sale = await createTransaction(db, {
      items: [{ productId, quantity: 2, costCents: 400, unitPriceCents: 1000 }],
      taxRatePercent: 13,
      customerId: customer.id,
      tenders: [
        { method: 'CASH', amountCents: 1000 },
        { method: 'PHARMACY_CREDIT', amountCents: 1260 }
      ]
    })
    expect(sale).toMatchObject({ totalCents: 2260, tenderType: 'SPLIT', tabAmountCents: 1260 })
    expect((await getCustomerDebtBreakdown(db, customer.id)).totalOutstandingCents).toBe(1260)

    await processRefund(db, {
      transactionId: sale.id,
      type: 'TAB_CREDIT',
      amountCents: 260,
      refundedByUserId: manager.id
    })
    await addFunds(db, customer.id, 500)
    expect((await getCustomerDetail(db, customer.id)).currentBalanceCents).toBe(-500)
  })

  it('voids a sale', async () => {
    const { id: productId } = await product('A')
    const sale = await createTransaction(db, {
      items: [{ productId, quantity: 1, costCents: 400, unitPriceCents: 1000 }],
      taxRatePercent: 0,
      tenders: [{ method: 'CASH', amountCents: 1000 }]
    })
    await voidTransaction(db, sale.id, 'Rung up by mistake')
    expect(await db.transaction.findUnique({ where: { id: sale.id } })).toMatchObject({
      status: 'VOIDED'
    })
  })
})
