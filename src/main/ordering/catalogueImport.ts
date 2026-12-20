import type { PrismaClient } from '@prisma/client'
import type { InvoiceLine } from '../../shared/ordering'
import { planCostUpdate } from '../../shared/ordering'
import { getAllPricingTiers } from '../db/queries/posQueries'
import { audit } from './audit'
import {
  parseIntStrict,
  parseMoneyToCents,
  readMapped,
  sha256,
  type TabularMapping
} from './tabular'
import { OrderingError, type Actor } from './types'

/**
 * Supplier catalogue import via a user-defined column mapping (K&F and any future supplier).
 * Same safe-refresh design as WEBCAT: staged in a NEW INACTIVE batch, previewed, then
 * committed; override flags are respected; items that drop out are flagged discontinued
 * (still sellable); nothing is ever deleted.
 */
export const CATALOGUE_FIELDS = [
  'itemNumber',
  'description',
  'upc',
  'cost',
  'retail',
  'packSize',
  'din',
  'controlled'
] as const

export const INVOICE_FIELDS = [
  'invoiceNumber',
  'itemNumber',
  'upc',
  'description',
  'qty',
  'unitCost',
  'lineTotal',
  'retail'
] as const

const mapKey = (kind: 'catalogue' | 'invoice', supplierId: number): string =>
  `ordering.mapping.${kind}.${supplierId}`

export async function saveMapping(
  db: PrismaClient,
  kind: 'catalogue' | 'invoice',
  supplierId: number,
  mapping: TabularMapping
): Promise<void> {
  await db.setting.upsert({
    where: { key: mapKey(kind, supplierId) },
    update: { value: JSON.stringify(mapping) },
    create: { key: mapKey(kind, supplierId), value: JSON.stringify(mapping) }
  })
}

export async function loadMapping(
  db: PrismaClient,
  kind: 'catalogue' | 'invoice',
  supplierId: number
): Promise<TabularMapping | null> {
  const row = await db.setting.findUnique({ where: { key: mapKey(kind, supplierId) } })
  return row ? (JSON.parse(row.value) as TabularMapping) : null
}

const normUpc = (s?: string | null): string => (s ?? '').replace(/\D/g, '').replace(/^0+/, '')

export interface CataloguePreview {
  batchId: number
  totalRows: number
  rejectedRows: number
  newItems: number
  priceChanged: number
  unchanged: number
  missingFromFile: number
  linkable: number
  sample: { itemNumber: string; description: string; costCents: number }[]
}

export async function previewCatalogueImport(
  db: PrismaClient,
  actor: Actor,
  i: { supplierId: number; filename: string; buffer: Buffer; mapping: TabularMapping }
): Promise<CataloguePreview> {
  if (!i.mapping.fields.itemNumber || !i.mapping.fields.cost)
    throw new OrderingError('Map at least the item number and cost columns')
  const { rows, rejected } = readMapped(i.buffer, i.mapping)
  const seen = new Set<string>()
  const items: {
    itemNumber: string
    description: string
    upc: string | null
    costCents: number
    retailCents: number | null
    packSize: number
    din: string | null
    isControlled: boolean
  }[] = []
  let bad = rejected
  for (const r of rows) {
    const itemNumber = (r.itemNumber ?? '').trim()
    const cost = parseMoneyToCents(r.cost)
    if (!itemNumber || cost == null || seen.has(itemNumber)) {
      bad++
      continue
    }
    seen.add(itemNumber)
    const pack = parseIntStrict(r.packSize)
    items.push({
      itemNumber,
      description: r.description ?? '',
      upc: r.upc ? r.upc.replace(/\D/g, '') || null : null,
      costCents: cost,
      retailCents: parseMoneyToCents(r.retail),
      packSize: pack && pack > 0 ? pack : 1,
      din: r.din?.replace(/^0+$/, '') || null,
      isControlled: /^(y|yes|true|1)$/i.test((r.controlled ?? '').trim())
    })
  }
  await db.supplierCatalogBatch.updateMany({
    where: { supplierId: i.supplierId, status: 'previewing' },
    data: { status: 'discarded' }
  })
  const batch = await db.supplierCatalogBatch.create({
    data: {
      supplierId: i.supplierId,
      filename: i.filename,
      totalRows: rows.length + rejected,
      rejectedRows: bad,
      mappingJson: JSON.stringify(i.mapping)
    }
  })
  for (let k = 0; k < items.length; k += 500)
    await db.supplierCatalogItem.createMany({
      data: items.slice(k, k + 500).map((it) => ({ ...it, batchId: batch.id }))
    })

  const linked = await db.supplierItem.findMany({
    where: { supplierId: i.supplierId },
    select: { supplierItemNumber: true, costCents: true }
  })
  const linkedMap = new Map(linked.map((l) => [l.supplierItemNumber, l.costCents]))
  const fileNums = new Set(items.map((x) => x.itemNumber))
  let priceChanged = 0
  let unchanged = 0
  for (const it of items) {
    const cur = linkedMap.get(it.itemNumber)
    if (cur == null) continue
    if (cur !== it.costCents) priceChanged++
    else unchanged++
  }
  const missing = linked.filter((l) => !fileNums.has(l.supplierItemNumber)).length
  let linkable = 0
  if (items.some((x) => x.upc)) {
    const prods = await db.product.findMany({
      where: { barcode: { not: null } },
      select: { id: true, barcode: true }
    })
    const have = new Set(
      (
        await db.supplierItem.findMany({
          where: { supplierId: i.supplierId },
          select: { productId: true }
        })
      ).map((x) => x.productId)
    )
    const byUpc = new Map(prods.map((p) => [normUpc(p.barcode), p.id]))
    for (const it of items) {
      const pid = it.upc ? byUpc.get(normUpc(it.upc)) : undefined
      if (pid && !have.has(pid) && !linkedMap.has(it.itemNumber)) linkable++
    }
  }
  await audit(db, actor, 'CATALOGUE', batch.id, 'PREVIEW', {
    supplierId: i.supplierId,
    rows: items.length
  })
  return {
    batchId: batch.id,
    totalRows: rows.length + rejected,
    rejectedRows: bad,
    newItems: items.length - priceChanged - unchanged,
    priceChanged,
    unchanged,
    missingFromFile: missing,
    linkable,
    sample: items.slice(0, 8).map((x) => ({
      itemNumber: x.itemNumber,
      description: x.description,
      costCents: x.costCents
    }))
  }
}

export async function discardCatalogueImport(db: PrismaClient, batchId: number): Promise<void> {
  await db.supplierCatalogBatch.updateMany({
    where: { id: batchId, status: 'previewing' },
    data: { status: 'discarded' }
  })
}

export async function commitCatalogueImport(
  db: PrismaClient,
  actor: Actor,
  batchId: number
): Promise<{ costUpdated: number; discontinued: number; linked: number }> {
  const batch = await db.supplierCatalogBatch.findUnique({ where: { id: batchId } })
  if (!batch || batch.status !== 'previewing')
    throw new OrderingError('That import is no longer waiting to be committed')
  const tiers = await getAllPricingTiers(db)
  const items = await db.supplierCatalogItem.findMany({ where: { batchId } })
  const byNum = new Map(items.map((x) => [x.itemNumber, x]))

  return db.$transaction(async (tx) => {
    await tx.supplierCatalogBatch.updateMany({
      where: { supplierId: batch.supplierId, isActive: true },
      data: { isActive: false }
    })
    await tx.supplierCatalogBatch.update({
      where: { id: batchId },
      data: { status: 'committed', isActive: true }
    })

    let costUpdated = 0
    let discontinued = 0
    const existing = await tx.supplierItem.findMany({
      where: { supplierId: batch.supplierId },
      include: { product: true }
    })
    for (const si of existing) {
      const cat = byNum.get(si.supplierItemNumber)
      if (!cat) {
        // Dropped from the catalogue: flag, keep sellable, never delete.
        if (!si.discontinued) {
          await tx.supplierItem.update({ where: { id: si.id }, data: { discontinued: true } })
          discontinued++
        }
        continue
      }
      const siblings = existing.filter((x) => x.productId === si.productId && x.id !== si.id).length
      const plan = planCostUpdate({
        supplierItem: si,
        product: si.product,
        drivesProductCost: si.isPreferred || siblings === 0,
        newCostCents: cat.costCents,
        newRetailCents: cat.retailCents,
        tiers
      })
      await tx.supplierItem.update({
        where: { id: si.id },
        data: {
          discontinued: false,
          costCents: cat.costCents,
          supplierRetailCents: cat.retailCents ?? si.supplierRetailCents,
          upc: si.upc ?? cat.upc,
          din: si.din ?? cat.din,
          lastCostChangeAt: plan.supplierCost ? new Date() : undefined
        }
      })
      const pdata: { costCents?: number; priceCents?: number } = {}
      if (plan.productCost) pdata.costCents = plan.productCost.to
      if (plan.productPrice) pdata.priceCents = plan.productPrice.to
      if (Object.keys(pdata).length)
        await tx.product.update({ where: { id: si.productId }, data: pdata })
      if (plan.supplierCost) {
        await tx.supplierCostChange.create({
          data: {
            supplierItemId: si.id,
            productId: si.productId,
            supplierId: si.supplierId,
            oldCostCents: plan.supplierCost.from,
            newCostCents: plan.supplierCost.to,
            source: 'CATALOGUE',
            reference: batch.filename,
            userName: actor.name
          }
        })
        costUpdated++
      }
    }

    // New links: catalogue UPC matches an existing Product that has no link to this supplier.
    const have = new Set(existing.map((x) => x.productId))
    const haveNums = new Set(existing.map((x) => x.supplierItemNumber))
    const prods = await tx.product.findMany({
      where: { barcode: { not: null } },
      select: { id: true, barcode: true }
    })
    const byUpc = new Map(prods.map((p) => [normUpc(p.barcode), p.id]))
    let linked = 0
    for (const it of items) {
      if (haveNums.has(it.itemNumber) || !it.upc) continue
      const pid = byUpc.get(normUpc(it.upc))
      if (!pid || have.has(pid)) continue
      const others = await tx.supplierItem.count({ where: { productId: pid } })
      await tx.supplierItem.create({
        data: {
          supplierId: batch.supplierId,
          productId: pid,
          supplierItemNumber: it.itemNumber,
          upc: it.upc,
          description: it.description,
          packSize: it.packSize,
          costCents: it.costCents,
          supplierRetailCents: it.retailCents,
          isControlled: it.isControlled,
          din: it.din,
          isPreferred: others === 0
        }
      })
      have.add(pid)
      linked++
    }
    await audit(tx, actor, 'CATALOGUE', batchId, 'COMMIT', { costUpdated, discontinued, linked })
    return { costUpdated, discontinued, linked }
  })
}

// ------------------------------------------------------------------ mapped invoice file

export interface ParsedInvoiceFile {
  invoiceNumber: string
  lines: InvoiceLine[]
  declaredTotalCents: number
  fileHash: string
  rejected: number
  /** qty x unit cost != the mapped line-total column */
  lineTotalMismatches: number
}

export function parseMappedInvoice(
  buffer: Buffer,
  mapping: TabularMapping,
  fallbackNumber?: string
): ParsedInvoiceFile {
  if (!mapping.fields.itemNumber || !mapping.fields.qty || !mapping.fields.unitCost)
    throw new OrderingError('Map at least the item number, quantity and unit cost columns')
  const { rows, rejected } = readMapped(buffer, mapping)
  const lines: InvoiceLine[] = []
  let bad = rejected
  let mismatches = 0
  let invoiceNumber = fallbackNumber?.trim() ?? ''
  let declared = 0
  for (const r of rows) {
    const qty = parseIntStrict(r.qty)
    const cost = parseMoneyToCents(r.unitCost)
    if (!r.itemNumber || qty == null || cost == null || qty < 0) {
      bad++
      continue
    }
    if (!invoiceNumber && r.invoiceNumber) invoiceNumber = r.invoiceNumber.trim()
    const total = parseMoneyToCents(r.lineTotal)
    if (total != null) {
      declared += total
      if (total !== qty * cost) mismatches++
    } else declared += qty * cost
    lines.push({
      itemNumber: r.itemNumber,
      upc: r.upc || null,
      description: r.description,
      qtyShipped: qty,
      unitCostCents: cost,
      retailCents: parseMoneyToCents(r.retail)
    })
  }
  if (!invoiceNumber)
    throw new OrderingError('No invoice number found: map the column or type it in')
  return {
    invoiceNumber,
    lines,
    declaredTotalCents: declared,
    fileHash: sha256(buffer),
    rejected: bad,
    lineTotalMismatches: mismatches
  }
}
