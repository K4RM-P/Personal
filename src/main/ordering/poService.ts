/* eslint-disable @typescript-eslint/explicit-function-return-type -- Prisma query results are inferred */
import type { PrismaClient, PurchaseOrder, PurchaseOrderLine, Supplier } from '@prisma/client'
import { canTransition, evaluateAutoSend, poNumberFor, type PoStatus } from '../../shared/ordering'
import { audit } from './audit'
import { getAdapter } from './adapters/registry'
import type { PoForAdapter } from './adapters/types'
import { buildSuggestions } from './suggestions'
import { toAdapterSupplier } from './suppliers'
import { OrderingError, SYSTEM_ACTOR, type Actor, type Db } from './types'
import { formatCurrency } from '../../shared/formatCurrency'
import { setSetting } from '../db/queries/settingsQueries'

export type PoWithLines = PurchaseOrder & { lines: PurchaseOrderLine[]; supplier: Supplier }

export async function nextPoNumber(db: Db, now = new Date()): Promise<string> {
  const prefix = poNumberFor(now, 0).slice(0, -4)
  const last = await db.purchaseOrder.findFirst({
    where: { poNumber: { startsWith: prefix } },
    orderBy: { poNumber: 'desc' },
    select: { poNumber: true }
  })
  const seq = last ? Number(last.poNumber.slice(prefix.length)) + 1 : 1
  return poNumberFor(now, seq)
}

export async function getPo(db: Db, id: number): Promise<PoWithLines> {
  const po = await db.purchaseOrder.findUnique({
    where: { id },
    include: { lines: { orderBy: { id: 'asc' } }, supplier: true }
  })
  if (!po) throw new OrderingError('Order not found')
  return po
}

export function toAdapterPo(po: PoWithLines): PoForAdapter {
  return {
    poNumber: po.poNumber,
    createdAt: po.createdAt,
    totalCents: po.totalCents,
    notes: po.notes,
    lines: po.lines.map((l) => ({
      supplierItemNumber: l.supplierItemNumber,
      upc: l.upc,
      description: l.description,
      qtyOrdered: l.qtyOrdered,
      unitCostCents: l.unitCostCents,
      isControlled: l.isControlled
    }))
  }
}

/**
 * Compare-and-set state change, persisted atomically. If another caller already moved the PO
 * (e.g. two clicks on Send) the update matches 0 rows and this throws: that is what makes a
 * duplicate send impossible.
 */
export async function transition(
  db: Db,
  actor: Actor,
  poId: number,
  from: PoStatus | PoStatus[],
  to: PoStatus,
  extra: Partial<{
    sentAt: Date
    approvedAt: Date
    approvedByUserId: number | null
    sendMethod: string | null
    supplierReference: string | null
    failureReason: string | null
    closedAt: Date | null
  }> = {},
  details: Record<string, unknown> = {}
): Promise<void> {
  const froms = Array.isArray(from) ? from : [from]
  for (const f of froms)
    if (!canTransition(f, to)) throw new OrderingError(`An order cannot go from ${f} to ${to}`)
  const r = await db.purchaseOrder.updateMany({
    where: { id: poId, status: { in: froms } },
    data: { status: to, ...extra }
  })
  if (r.count === 0)
    throw new OrderingError(
      'This order was already changed or is already being sent. Refresh and check its status.'
    )
  await audit(db, actor, 'PO', poId, `STATUS_${to}`, { from: froms, ...details })
}

async function recomputeTotal(db: Db, poId: number): Promise<void> {
  const lines = await db.purchaseOrderLine.findMany({
    where: { poId },
    select: { lineTotalCents: true }
  })
  await db.purchaseOrder.update({
    where: { id: poId },
    data: { totalCents: lines.reduce((s, l) => s + l.lineTotalCents, 0) }
  })
}

function assertDraft(po: { status: string }): void {
  if (po.status !== 'DRAFT') throw new OrderingError('Only a draft order can be edited')
}

export interface NewLine {
  supplierItemId: number
  qty: number
}

async function lineData(db: Db, supplierId: number, l: NewLine) {
  if (!Number.isInteger(l.qty) || l.qty < 1)
    throw new OrderingError('Quantity must be a whole number, 1 or more')
  const si = await db.supplierItem.findUnique({
    where: { id: l.supplierItemId },
    include: { product: true }
  })
  if (!si || si.supplierId !== supplierId)
    throw new OrderingError('That item is not linked to this supplier')
  return {
    productId: si.productId,
    supplierItemId: si.id,
    supplierItemNumber: si.supplierItemNumber,
    upc: si.upc,
    description: si.description || si.product.name,
    qtyOrdered: l.qty,
    packSize: si.packSize,
    unitCostCents: si.costCents,
    lineTotalCents: l.qty * si.costCents,
    isControlled: si.isControlled || si.product.isControlled
  }
}

export async function createDraft(
  db: PrismaClient,
  actor: Actor,
  input: {
    supplierId: number
    lines: NewLine[]
    source?: 'MANUAL' | 'AUTO'
    notes?: string
    now?: Date
  }
): Promise<PoWithLines> {
  if (input.lines.length === 0) throw new OrderingError('Add at least one line')
  const id = await db.$transaction(async (tx) => {
    const data: Awaited<ReturnType<typeof lineData>>[] = []
    for (const l of input.lines) data.push(await lineData(tx, input.supplierId, l))
    const po = await tx.purchaseOrder.create({
      data: {
        poNumber: await nextPoNumber(tx, input.now),
        supplierId: input.supplierId,
        source: input.source ?? 'MANUAL',
        notes: input.notes ?? '',
        createdByUserId: actor.userId,
        totalCents: data.reduce((s, d) => s + d.lineTotalCents, 0),
        lines: { create: data }
      }
    })
    await audit(tx, actor, 'PO', po.id, 'CREATE', {
      source: input.source ?? 'MANUAL',
      lines: data.length
    })
    return po.id
  })
  return getPo(db, id)
}

export async function addLine(
  db: PrismaClient,
  actor: Actor,
  poId: number,
  l: NewLine
): Promise<void> {
  await db.$transaction(async (tx) => {
    const po = await getPo(tx, poId)
    assertDraft(po)
    const dup = po.lines.find((x) => x.supplierItemId === l.supplierItemId)
    if (dup) {
      await updateLineQty(tx, actor, dup.id, dup.qtyOrdered + l.qty)
      return
    }
    await tx.purchaseOrderLine.create({ data: { poId, ...(await lineData(tx, po.supplierId, l)) } })
    await recomputeTotal(tx, poId)
    await audit(tx, actor, 'PO', poId, 'LINE_ADD', { ...l })
  })
}

export async function updateLineQty(
  db: Db,
  actor: Actor,
  lineId: number,
  qty: number
): Promise<void> {
  if (!Number.isInteger(qty) || qty < 1)
    throw new OrderingError('Quantity must be a whole number, 1 or more')
  const line = await db.purchaseOrderLine.findUnique({
    where: { id: lineId },
    include: { po: true }
  })
  if (!line) throw new OrderingError('Line not found')
  assertDraft(line.po)
  await db.purchaseOrderLine.update({
    where: { id: lineId },
    data: { qtyOrdered: qty, lineTotalCents: qty * line.unitCostCents }
  })
  await recomputeTotal(db, line.poId)
  await audit(db, actor, 'PO', line.poId, 'LINE_QTY', { lineId, from: line.qtyOrdered, to: qty })
}

export async function removeLine(db: PrismaClient, actor: Actor, lineId: number): Promise<void> {
  const line = await db.purchaseOrderLine.findUnique({
    where: { id: lineId },
    include: { po: true }
  })
  if (!line) throw new OrderingError('Line not found')
  assertDraft(line.po)
  await db.purchaseOrderLine.delete({ where: { id: lineId } })
  await recomputeTotal(db, line.poId)
  await audit(db, actor, 'PO', line.poId, 'LINE_REMOVE', { lineId, item: line.supplierItemNumber })
}

export async function approvePo(db: PrismaClient, actor: Actor, poId: number): Promise<void> {
  const po = await getPo(db, poId)
  if (po.lines.length === 0) throw new OrderingError('An order with no lines cannot be approved')
  await transition(db, actor, poId, 'DRAFT', 'APPROVED', {
    approvedAt: new Date(),
    approvedByUserId: actor.userId
  })
}

export async function unapprovePo(db: PrismaClient, actor: Actor, poId: number): Promise<void> {
  await transition(db, actor, poId, 'APPROVED', 'DRAFT', { approvedAt: undefined })
}

export async function cancelPo(
  db: PrismaClient,
  actor: Actor,
  poId: number,
  reason: string
): Promise<void> {
  const po = await getPo(db, poId)
  await transition(
    db,
    actor,
    poId,
    po.status as PoStatus,
    'CANCELLED',
    { closedAt: new Date() },
    { reason }
  )
}

/** Send state UNKNOWN or FAILED is resolved by a person, never silently retried. */
export async function resolveUnknown(
  db: PrismaClient,
  actor: Actor,
  poId: number,
  result: 'SENT' | 'NOT_SENT'
): Promise<void> {
  if (result === 'SENT')
    await transition(
      db,
      actor,
      poId,
      'UNKNOWN',
      'SENT',
      { sentAt: new Date() },
      { confirmedBy: 'person, via supplier portal' }
    )
  else await transition(db, actor, poId, 'UNKNOWN', 'APPROVED', {}, { confirmedNotSent: true })
}

export async function reopenFailed(db: PrismaClient, actor: Actor, poId: number): Promise<void> {
  await transition(db, actor, poId, 'FAILED', 'APPROVED', { failureReason: null })
}

/** Manual / export suppliers: the person placed the order themselves, then marks it sent. */
export async function markSentManually(
  db: PrismaClient,
  actor: Actor,
  poId: number,
  reference?: string
): Promise<void> {
  await transition(db, actor, poId, 'APPROVED', 'SENDING', { sendMethod: 'MANUAL' })
  await transition(db, actor, poId, 'SENDING', 'SENT', {
    sentAt: new Date(),
    supplierReference: reference?.trim() || null
  })
}

/** At startup: anything left SENDING (crash mid-send) becomes UNKNOWN, never auto-resent. */
export async function recoverStuckSending(db: PrismaClient): Promise<number> {
  const stuck = await db.purchaseOrder.findMany({
    where: { status: 'SENDING' },
    select: { id: true }
  })
  for (const p of stuck)
    await transition(
      db,
      SYSTEM_ACTOR,
      p.id,
      'SENDING',
      'UNKNOWN',
      {},
      { reason: 'app stopped during send' }
    )
  return stuck.length
}

/**
 * Sends through the supplier's adapter. Order of events (each persisted):
 *   APPROVED -> SENDING (compare-and-set; a second caller is refused here)
 *   adapter.send -> SENT | FAILED (definitely not sent) | UNKNOWN (maybe sent: check the portal)
 */
export async function sendPo(
  db: PrismaClient,
  actor: Actor,
  poId: number
): Promise<{ status: PoStatus; message: string }> {
  const po = await getPo(db, poId)
  if (po.status !== 'APPROVED')
    throw new OrderingError(`Only an approved order can be sent (this one is ${po.status})`)
  const adapter = getAdapter(po.supplier.orderingMethod)
  const sup = await toAdapterSupplier(db, po.supplier)
  const caps = adapter.capabilities(sup)
  if (!caps.canSend || caps.status !== 'READY')
    throw new OrderingError(`${po.supplier.name}: ${caps.statusDetail}`)
  const hasControlled = po.lines.some((l) => l.isControlled)
  if (hasControlled) {
    if (actor.userId == null)
      throw new OrderingError('Controlled items can only be ordered by a Manager')
    if (caps.requiresLicenceForControlled && !sup.has('licenceNumber'))
      throw new OrderingError(
        'This order has controlled items: enter the pharmacist licence number in Settings first'
      )
  }

  await transition(db, actor, poId, 'APPROVED', 'SENDING', { sendMethod: adapter.key })
  let outcome
  try {
    outcome = await adapter.send(toAdapterPo(po), sup)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    // Our own refusals (OrderingError/NeedsSpec) happen before anything is transmitted.
    outcome =
      e instanceof OrderingError
        ? ({ outcome: 'FAILED', reason: msg } as const)
        : ({ outcome: 'UNKNOWN', reason: msg } as const)
  }
  if (outcome.outcome === 'SENT') {
    await transition(db, actor, poId, 'SENDING', 'SENT', {
      sentAt: new Date(),
      supplierReference: outcome.reference ?? null
    })
    return { status: 'SENT', message: 'Order sent.' }
  }
  if (outcome.outcome === 'FAILED') {
    await transition(db, actor, poId, 'SENDING', 'FAILED', { failureReason: outcome.reason })
    return { status: 'FAILED', message: `Not sent: ${outcome.reason}. It is safe to retry.` }
  }
  await transition(db, actor, poId, 'SENDING', 'UNKNOWN', { failureReason: outcome.reason })
  return {
    status: 'UNKNOWN',
    message: `The result of sending is unknown (${outcome.reason}). Check the supplier portal before sending again.`
  }
}

export async function listPos(
  db: PrismaClient,
  f: { status?: PoStatus[]; supplierId?: number; limit?: number }
) {
  return db.purchaseOrder.findMany({
    where: { status: f.status ? { in: f.status } : undefined, supplierId: f.supplierId },
    include: { supplier: { select: { name: true } }, _count: { select: { lines: true } } },
    orderBy: { id: 'desc' },
    take: f.limit ?? 200
  })
}

// ------------------------------------------------------------------ daily suggestions + auto-send

export interface DraftSummary {
  poId: number
  supplierName: string
  items: number
  totalCents: number
  autoSent: boolean
  autoSendNote?: string
}

export function noticeText(drafts: DraftSummary[]): string {
  const waiting = drafts.filter((d) => !d.autoSent)
  const sent = drafts.filter((d) => d.autoSent)
  const fmt = (d: DraftSummary): string =>
    `${d.supplierName} (${d.items} items, ${formatCurrency(d.totalCents)})`
  const parts: string[] = []
  if (waiting.length)
    parts.push(
      `${waiting.length} draft order${waiting.length === 1 ? '' : 's'} ready: ${waiting.map(fmt).join(', ')}`
    )
  if (sent.length) parts.push(`Auto-sent: ${sent.map(fmt).join(', ')}`)
  return parts.join('. ')
}

/**
 * The daily job body. One draft per supplier from the suggestions. A supplier that already
 * has a DRAFT is skipped (never clobber a manager's edits). Auto-send applies only when the
 * supplier has it ON, the adapter can really send, and the draft is inside the limits.
 */
export async function runDailySuggestions(
  db: PrismaClient,
  now: Date = new Date()
): Promise<{ drafts: DraftSummary[]; notice: string }> {
  const s = await buildSuggestions(db, now)
  const drafts: DraftSummary[] = []
  for (const g of s.groups) {
    const existing = await db.purchaseOrder.findFirst({
      where: { supplierId: g.supplierId, status: 'DRAFT' }
    })
    if (existing) continue
    const po = await createDraft(db, SYSTEM_ACTOR, {
      supplierId: g.supplierId,
      source: 'AUTO',
      now,
      lines: g.lines.map((l) => ({ supplierItemId: l.supplierItemId, qty: l.suggestedQty }))
    })
    const summary: DraftSummary = {
      poId: po.id,
      supplierName: g.supplierName,
      items: po.lines.length,
      totalCents: po.totalCents,
      autoSent: false
    }
    const sup = po.supplier
    const verdict = evaluateAutoSend({
      enabled: sup.autoSendEnabled,
      source: 'AUTO',
      totalCents: po.totalCents,
      lines: po.lines.map((l) => ({ qty: l.qtyOrdered, isControlled: l.isControlled })),
      maxOrderCents: sup.autoSendMaxOrderCents,
      maxLineQty: sup.autoSendMaxLineQty
    })
    if (verdict.allowed) {
      const caps = getAdapter(sup.orderingMethod).capabilities(await toAdapterSupplier(db, sup))
      if (caps.canSend && caps.status === 'READY') {
        await approvePo(db, SYSTEM_ACTOR, po.id)
        const r = await sendPo(db, SYSTEM_ACTOR, po.id)
        summary.autoSent = r.status === 'SENT'
        if (!summary.autoSent) summary.autoSendNote = r.message
      } else summary.autoSendNote = 'Supplier adapter cannot send yet'
    } else summary.autoSendNote = verdict.reason
    drafts.push(summary)
  }
  const notice = noticeText(drafts)
  if (notice)
    await setSetting(
      db,
      'ordering.lastNotice',
      JSON.stringify({ at: now.toISOString(), text: notice })
    )
  return { drafts, notice }
}
