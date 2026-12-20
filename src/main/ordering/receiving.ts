/* eslint-disable @typescript-eslint/explicit-function-return-type -- Prisma query results are inferred */
import type { PrismaClient } from '@prisma/client'
import {
  matchInvoiceToPo,
  planCostUpdate,
  RECEIVABLE_STATUSES,
  sellingUnitsToEach,
  type InvoiceLine,
  type InvoiceMatchResult,
  type PoStatus
} from '../../shared/ordering'
import type { PricingTier } from '../../shared/pricingEngine'
import { getAllPricingTiers } from '../db/queries/posQueries'
import { audit } from './audit'
import { getPo, transition } from './poService'
import { applyStockDelta } from './stock'
import { OrderingError, type Actor, type Db } from './types'

export interface ReceiveLineInput {
  poLineId: number
  /** selling units arriving now */
  qty: number
  /** what to do with any shortfall: keep as a backorder, or close the line short */
  shortAction?: 'BACKORDER' | 'CLOSE'
  /** invoice unit cost, for the goods-receipt record only */
  unitCostCents?: number
}

/** Bridge an order the person never marked sent (manual suppliers) before receiving against it. */
async function ensureReceivable(db: Db, actor: Actor, poId: number): Promise<void> {
  const po = await db.purchaseOrder.findUnique({ where: { id: poId } })
  if (!po) throw new OrderingError('Order not found')
  const s = po.status as PoStatus
  if (RECEIVABLE_STATUSES.includes(s)) return
  if (s === 'APPROVED') {
    await transition(db, actor, poId, 'APPROVED', 'SENDING', { sendMethod: 'MANUAL' })
    await transition(
      db,
      actor,
      poId,
      'SENDING',
      'SENT',
      { sentAt: new Date() },
      { note: 'goods arrived' }
    )
    return
  }
  if (s === 'UNKNOWN') {
    await transition(
      db,
      actor,
      poId,
      'UNKNOWN',
      'SENT',
      { sentAt: new Date() },
      { note: 'confirmed by receipt of goods' }
    )
    return
  }
  throw new OrderingError(`This order is ${s} and cannot be received`)
}

/** Receive inside an existing transaction. Used by manual receiving and invoice apply. */
export async function receiveInTx(
  tx: Db,
  actor: Actor,
  poId: number,
  lines: ReceiveLineInput[],
  meta: { source: 'MANUAL' | 'INVOICE'; invoiceId?: number }
): Promise<{ receiptId: number; status: PoStatus }> {
  await ensureReceivable(tx, actor, poId)
  const po = await getPo(tx, poId)
  const receipt = await tx.goodsReceipt.create({
    data: {
      poId,
      supplierId: po.supplierId,
      source: meta.source,
      invoiceId: meta.invoiceId ?? null,
      userId: actor.userId,
      userName: actor.name
    }
  })
  for (const input of lines) {
    if (!Number.isInteger(input.qty) || input.qty < 0)
      throw new OrderingError('Received quantity must be 0 or more')
    const line = po.lines.find((l) => l.id === input.poLineId)
    if (!line) throw new OrderingError('That line is not on this order')
    const received = line.qtyReceived + input.qty
    const outstanding = Math.max(0, line.qtyOrdered - received)
    const close = outstanding > 0 && input.shortAction === 'CLOSE'
    await tx.purchaseOrderLine.update({
      where: { id: line.id },
      data: {
        qtyReceived: received,
        qtyBackordered: close ? 0 : outstanding,
        closedShort: close || line.closedShort
      }
    })
    if (input.qty > 0) {
      const each = sellingUnitsToEach(input.qty, line.packSize)
      await applyStockDelta(tx, line.productId, each, {
        reason: `Received ${po.poNumber}`,
        userId: actor.userId,
        record: true
      })
      await tx.goodsReceiptLine.create({
        data: {
          receiptId: receipt.id,
          productId: line.productId,
          poLineId: line.id,
          qtySellingUnits: input.qty,
          qtyEach: each,
          unitCostCents: input.unitCostCents ?? line.unitCostCents
        }
      })
    }
  }
  const after = await tx.purchaseOrderLine.findMany({ where: { poId } })
  const done = after.every((l) => l.closedShort || l.qtyReceived >= l.qtyOrdered)
  const next: PoStatus = done ? 'RECEIVED' : 'PARTIALLY_RECEIVED'
  const cur = (await tx.purchaseOrder.findUnique({ where: { id: poId } }))!.status as PoStatus
  await transition(tx, actor, poId, cur, next, done ? { closedAt: new Date() } : {}, {
    receiptId: receipt.id,
    source: meta.source
  })
  return { receiptId: receipt.id, status: next }
}

export async function receiveManual(
  db: PrismaClient,
  actor: Actor,
  poId: number,
  lines: ReceiveLineInput[]
): Promise<{ receiptId: number; status: PoStatus }> {
  if (lines.length === 0) throw new OrderingError('Nothing to receive')
  return db.$transaction((tx) => receiveInTx(tx, actor, poId, lines, { source: 'MANUAL' }))
}

// ------------------------------------------------------------------ electronic invoice

export interface InvoiceInput {
  supplierId: number
  poId: number
  invoiceNumber: string
  fileHash: string
  declaredTotalCents?: number | null
  lines: InvoiceLine[]
}

export interface PriceChangeRow {
  supplierItemId: number
  productId: number
  name: string
  itemNumber: string
  supplierCost: { from: number; to: number } | null
  productCost: { from: number; to: number } | null
  productPrice: { from: number; to: number; reason: 'MARKUP' | 'SUPPLIER_RETAIL' } | null
  retailFromInvoice: number | null
}

export interface InvoicePreview {
  duplicate: string | null
  match: InvoiceMatchResult
  priceChanges: PriceChangeRow[]
  computedTotalCents: number
  totalsMatch: boolean | null
}

export async function invoiceDuplicateReason(
  db: Db,
  i: Pick<InvoiceInput, 'supplierId' | 'invoiceNumber' | 'fileHash'>
): Promise<string | null> {
  const byNum = await db.supplierInvoice.findUnique({
    where: {
      supplierId_invoiceNumber: { supplierId: i.supplierId, invoiceNumber: i.invoiceNumber }
    }
  })
  if (byNum)
    return `Invoice ${i.invoiceNumber} was already applied on ${byNum.appliedAt.toLocaleDateString()}`
  const byHash = await db.supplierInvoice.findUnique({ where: { fileHash: i.fileHash } })
  if (byHash) return `This exact file was already applied as invoice ${byHash.invoiceNumber}`
  return null
}

async function buildPlan(db: PrismaClient, i: InvoiceInput, tiers: PricingTier[]) {
  const po = await getPo(db, i.poId)
  if (po.supplierId !== i.supplierId)
    throw new OrderingError('That order belongs to a different supplier')
  const match = matchInvoiceToPo(
    i.lines,
    po.lines.map((l) => ({
      id: l.id,
      productId: l.productId,
      supplierItemNumber: l.supplierItemNumber,
      upc: l.upc,
      qtyOrdered: l.qtyOrdered,
      qtyReceived: l.qtyReceived,
      unitCostCents: l.unitCostCents
    }))
  )
  const changes: PriceChangeRow[] = []
  for (const m of match.matched) {
    if (m.kind !== 'ITEM_NUMBER') continue // substitutions never update cost
    const line = po.lines.find((l) => l.id === m.poLineId)!
    const si = await db.supplierItem.findUnique({
      where: { id: line.supplierItemId },
      include: { product: true }
    })
    if (!si) continue
    const siblings = await db.supplierItem.count({
      where: { productId: si.productId, id: { not: si.id } }
    })
    const plan = planCostUpdate({
      supplierItem: si,
      product: si.product,
      drivesProductCost: si.isPreferred || siblings === 0,
      newCostCents: m.invoiceLine.unitCostCents,
      newRetailCents: m.invoiceLine.retailCents,
      tiers
    })
    const retailChanged =
      m.invoiceLine.retailCents != null && m.invoiceLine.retailCents !== si.supplierRetailCents
    if (plan.supplierCost || plan.productCost || plan.productPrice || retailChanged)
      changes.push({
        supplierItemId: si.id,
        productId: si.productId,
        name: si.product.name,
        itemNumber: si.supplierItemNumber,
        supplierCost: plan.supplierCost,
        productCost: plan.productCost,
        productPrice: plan.productPrice,
        retailFromInvoice: m.invoiceLine.retailCents ?? null
      })
  }
  return { po, match, changes }
}

export async function previewInvoice(db: PrismaClient, i: InvoiceInput): Promise<InvoicePreview> {
  const tiers = await getAllPricingTiers(db)
  const { match, changes } = await buildPlan(db, i, tiers)
  const computed = i.lines.reduce((s, l) => s + l.qtyShipped * l.unitCostCents, 0)
  return {
    duplicate: await invoiceDuplicateReason(db, i),
    match,
    priceChanges: changes,
    computedTotalCents: computed,
    totalsMatch: i.declaredTotalCents == null ? null : i.declaredTotalCents === computed
  }
}

/**
 * Apply an invoice exactly once: the invoice number and file hash are unique rows written in
 * the same transaction as the stock and cost changes, so a repeat (or a race) is refused.
 */
export async function applyInvoice(
  db: PrismaClient,
  actor: Actor,
  i: InvoiceInput,
  opts: { applyCosts: boolean; shortAction: 'BACKORDER' | 'CLOSE' }
): Promise<{ receiptId: number; status: PoStatus; costChanges: number }> {
  const dup = await invoiceDuplicateReason(db, i)
  if (dup) throw new OrderingError(dup)
  const tiers = await getAllPricingTiers(db)
  const { match, changes } = await buildPlan(db, i, tiers)
  if (match.matched.length === 0) throw new OrderingError('No invoice lines match this order')

  return db.$transaction(async (tx) => {
    let invoice
    try {
      invoice = await tx.supplierInvoice.create({
        data: {
          supplierId: i.supplierId,
          poId: i.poId,
          invoiceNumber: i.invoiceNumber,
          fileHash: i.fileHash,
          totalCents:
            i.declaredTotalCents ?? i.lines.reduce((s, l) => s + l.qtyShipped * l.unitCostCents, 0),
          appliedByUserId: actor.userId
        }
      })
    } catch {
      throw new OrderingError('This invoice was already applied')
    }
    const received = await receiveInTx(
      tx,
      actor,
      i.poId,
      match.matched.map((m) => ({
        poLineId: m.poLineId,
        qty: m.qty,
        shortAction: opts.shortAction,
        unitCostCents: m.invoiceLine.unitCostCents
      })),
      { source: 'INVOICE', invoiceId: invoice.id }
    )
    let n = 0
    if (opts.applyCosts) {
      for (const c of changes) {
        if (c.supplierCost || c.retailFromInvoice != null) {
          await tx.supplierItem.update({
            where: { id: c.supplierItemId },
            data: {
              costCents: c.supplierCost?.to,
              supplierRetailCents: c.retailFromInvoice ?? undefined,
              lastCostChangeAt: c.supplierCost ? new Date() : undefined
            }
          })
        }
        const pdata: { costCents?: number; priceCents?: number } = {}
        if (c.productCost) pdata.costCents = c.productCost.to
        if (c.productPrice) pdata.priceCents = c.productPrice.to
        if (Object.keys(pdata).length)
          await tx.product.update({ where: { id: c.productId }, data: pdata })
        if (c.supplierCost) {
          const si = await tx.supplierItem.findUnique({ where: { id: c.supplierItemId } })
          await tx.supplierCostChange.create({
            data: {
              supplierItemId: c.supplierItemId,
              productId: c.productId,
              supplierId: si!.supplierId,
              oldCostCents: c.supplierCost.from,
              newCostCents: c.supplierCost.to,
              source: 'INVOICE',
              reference: i.invoiceNumber,
              userName: actor.name
            }
          })
          await audit(tx, actor, 'COST', c.supplierItemId, 'COST_CHANGE', {
            invoice: i.invoiceNumber,
            supplierCost: c.supplierCost,
            productCost: c.productCost,
            productPrice: c.productPrice
          })
          n++
        }
      }
    }
    await audit(tx, actor, 'INVOICE', invoice.id, 'APPLY', {
      invoiceNumber: i.invoiceNumber,
      poId: i.poId,
      matched: match.matched.length,
      extras: match.extras.length,
      costsApplied: opts.applyCosts
    })
    return { receiptId: received.receiptId, status: received.status, costChanges: n }
  })
}
