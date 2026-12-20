/**
 * Supplier ordering: pure, framework-agnostic rules (no Electron, no DOM, no DB).
 * Everything here is unit tested; the DB layer in src/main/ordering/ only orchestrates.
 *
 * Units: Product quantities are "each". Orders are placed in the supplier's SELLING UNIT;
 * `packSize` is how many each are in one selling unit. Money is integer cents.
 */
import { calculateRetailPriceCents, type PricingTier } from './pricingEngine'

// ------------------------------------------------------------------ PO state machine

export const PO_STATUSES = [
  'DRAFT',
  'APPROVED',
  'SENDING',
  'SENT',
  'ACKNOWLEDGED',
  'PARTIALLY_RECEIVED',
  'RECEIVED',
  'CANCELLED',
  'FAILED',
  'UNKNOWN'
] as const
export type PoStatus = (typeof PO_STATUSES)[number]

export const PO_TRANSITIONS: Record<PoStatus, readonly PoStatus[]> = {
  DRAFT: ['APPROVED', 'CANCELLED'],
  APPROVED: ['SENDING', 'DRAFT', 'CANCELLED'],
  SENDING: ['SENT', 'FAILED', 'UNKNOWN'],
  SENT: ['ACKNOWLEDGED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'],
  ACKNOWLEDGED: ['PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'],
  PARTIALLY_RECEIVED: ['PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED'],
  RECEIVED: [],
  CANCELLED: [],
  // FAILED means the supplier definitely did not get it, so a resend is safe.
  FAILED: ['APPROVED', 'CANCELLED'],
  // UNKNOWN: the user must check the supplier portal, then confirm SENT or "not sent" (APPROVED).
  UNKNOWN: ['SENT', 'APPROVED', 'CANCELLED']
}

export function canTransition(from: PoStatus, to: PoStatus): boolean {
  return PO_TRANSITIONS[from]?.includes(to) ?? false
}

/** Statuses where the order is out with the supplier and stock is expected. */
export const OPEN_ON_ORDER_STATUSES: readonly PoStatus[] = [
  'SENT',
  'ACKNOWLEDGED',
  'PARTIALLY_RECEIVED',
  'UNKNOWN',
  'SENDING'
]
/** Statuses that can still be received against. */
export const RECEIVABLE_STATUSES: readonly PoStatus[] = [
  'SENT',
  'ACKNOWLEDGED',
  'PARTIALLY_RECEIVED'
]

// ------------------------------------------------------------------ reorder maths

export function avgDailySales(unitsSold: number, windowDays: number): number {
  if (!(windowDays > 0) || !(unitsSold > 0)) return 0
  return unitsSold / windowDays
}

export interface AutoRuleInput {
  avgDaily: number
  leadTimeDays: number
  safetyDays: number
  /** How many days of sales one order should cover on top of the reorder point. */
  cycleDays: number
}

/**
 * AUTO rule: reorder point = velocity x (lead time + safety days); order-up-to = reorder
 * point + velocity x cycle days. Zero velocity gives (0, 0), which never triggers an order.
 */
export function computeAutoRule(i: AutoRuleInput): { minQty: number; maxQty: number } {
  if (!(i.avgDaily > 0)) return { minQty: 0, maxQty: 0 }
  // toFixed guards against float noise (e.g. 0.1 * 30 = 3.0000000000000004).
  const ceil = (n: number): number => Math.ceil(Number(n.toFixed(6)))
  const minQty = ceil(i.avgDaily * (i.leadTimeDays + i.safetyDays))
  const maxQty = minQty + ceil(i.avgDaily * i.cycleDays)
  return { minQty, maxQty }
}

export interface SuggestInput {
  onHand: number
  /** each units already on open orders */
  onOrder: number
  minQty: number
  maxQty: number
  packSize: number
}

/** Selling units to order (0 = nothing). Rounds UP to whole selling units. */
export function suggestQuantity(i: SuggestInput): number {
  const pack = Math.max(1, Math.floor(i.packSize) || 1)
  const target = Math.max(i.maxQty, i.minQty)
  if (target <= 0) return 0
  const position = Math.max(0, i.onHand) + Math.max(0, i.onOrder)
  if (position > i.minQty) return 0
  const need = target - position
  return Math.max(1, Math.ceil(need / pack))
}

export function eachToSellingUnits(each: number, packSize: number): number {
  return Math.ceil(each / Math.max(1, packSize))
}
export function sellingUnitsToEach(units: number, packSize: number): number {
  return units * Math.max(1, packSize)
}
/** Cost per each, from cost per selling unit. */
export function costPerEach(costCents: number, packSize: number): number {
  return Math.round(costCents / Math.max(1, packSize))
}

// ------------------------------------------------------------------ supplier choice

export interface SupplierChoiceItem {
  id: number
  supplierId: number
  costCents: number
  packSize: number
  isPreferred: boolean
  discontinued: boolean
}

export function pickSupplierItem<T extends SupplierChoiceItem>(
  items: T[],
  cheapest: boolean
): T | null {
  const live = items.filter((i) => !i.discontinued)
  if (live.length === 0) return null
  const each = (i: T): number => i.costCents / Math.max(1, i.packSize)
  const byCost = [...live].sort((a, b) => each(a) - each(b) || a.id - b.id)
  if (cheapest) {
    const best = each(byCost[0])
    return byCost.find((i) => each(i) === best && i.isPreferred) ?? byCost[0]
  }
  return live.find((i) => i.isPreferred) ?? byCost[0]
}

// ------------------------------------------------------------------ controlled substances

export interface ExclusionInput {
  productControlled: boolean
  itemControlled: boolean
  din: string | null | undefined
  dinOrderingAllowed: boolean
}

/**
 * Returns the reason an item must NOT be suggested or auto-ordered, or null if allowed.
 * Controlled/narcotic items and any DIN item the pharmacy has not explicitly allowed are out.
 */
export function autoOrderExclusion(i: ExclusionInput): string | null {
  if (i.productControlled || i.itemControlled)
    return 'Controlled substance: manual Manager order only'
  const hasDin = !!i.din && !/^0+$/.test(i.din)
  if (hasDin && !i.dinOrderingAllowed)
    return 'DIN item: stays in the dispensing system unless allowed'
  return null
}

// ------------------------------------------------------------------ auto-send limits

export interface AutoSendInput {
  enabled: boolean
  source: 'AUTO' | 'MANUAL'
  totalCents: number
  lines: { qty: number; isControlled: boolean }[]
  maxOrderCents: number
  maxLineQty: number
}

export function evaluateAutoSend(i: AutoSendInput): { allowed: boolean; reason?: string } {
  if (!i.enabled) return { allowed: false, reason: 'Auto-send is off for this supplier' }
  if (i.source !== 'AUTO') return { allowed: false, reason: 'Only generated drafts can auto-send' }
  if (i.maxOrderCents <= 0 || i.maxLineQty <= 0)
    return { allowed: false, reason: 'Auto-send limits are not set' }
  if (i.lines.length === 0) return { allowed: false, reason: 'Order has no lines' }
  if (i.lines.some((l) => l.isControlled))
    return { allowed: false, reason: 'Contains a controlled item' }
  if (i.totalCents > i.maxOrderCents)
    return { allowed: false, reason: 'Order value is over the auto-send limit' }
  if (i.lines.some((l) => l.qty > i.maxLineQty))
    return { allowed: false, reason: 'A line quantity is over the auto-send limit' }
  return { allowed: true }
}

// ------------------------------------------------------------------ invoice matching

export interface InvoiceLine {
  itemNumber: string
  upc?: string | null
  description?: string
  qtyShipped: number
  unitCostCents: number
  retailCents?: number | null
}

export interface PoLineLite {
  id: number
  productId: number
  supplierItemNumber: string
  upc: string | null
  qtyOrdered: number
  qtyReceived: number
  unitCostCents: number
}

export type MatchKind = 'ITEM_NUMBER' | 'UPC_SUBSTITUTION'

export interface InvoiceMatch {
  invoiceLine: InvoiceLine
  poLineId: number
  kind: MatchKind
  /** selling units to receive now (never above outstanding unless OVER) */
  qty: number
  outstanding: number
  status: 'OK' | 'SHORT' | 'OVER'
}

export interface InvoiceMatchResult {
  matched: InvoiceMatch[]
  extras: InvoiceLine[]
  /** PO lines with outstanding qty that the invoice did not fully cover */
  shorts: { poLineId: number; outstanding: number; shipped: number }[]
}

const normItem = (s: string): string =>
  s
    .trim()
    .replace(/^0+(?=\d)/, '')
    .toUpperCase()
const normUpc = (s?: string | null): string => (s ?? '').replace(/\D/g, '').replace(/^0+/, '')

export function matchInvoiceToPo(lines: InvoiceLine[], poLines: PoLineLite[]): InvoiceMatchResult {
  // Combine repeated invoice lines for the same item so quantities are not double counted.
  const combined = new Map<string, InvoiceLine>()
  for (const l of lines) {
    const key = `${normItem(l.itemNumber)}|${normUpc(l.upc)}`
    const prev = combined.get(key)
    if (prev) prev.qtyShipped += l.qtyShipped
    else combined.set(key, { ...l })
  }
  const taken = new Set<number>()
  const matched: InvoiceMatch[] = []
  const extras: InvoiceLine[] = []
  const shippedByLine = new Map<number, number>()

  const outstandingOf = (p: PoLineLite): number => Math.max(0, p.qtyOrdered - p.qtyReceived)

  for (const inv of combined.values()) {
    let po = poLines.find(
      (p) => !taken.has(p.id) && normItem(p.supplierItemNumber) === normItem(inv.itemNumber)
    )
    let kind: MatchKind = 'ITEM_NUMBER'
    if (!po && normUpc(inv.upc)) {
      po = poLines.find((p) => !taken.has(p.id) && normUpc(p.upc) === normUpc(inv.upc))
      kind = 'UPC_SUBSTITUTION'
    }
    if (!po) {
      extras.push(inv)
      continue
    }
    taken.add(po.id)
    const outstanding = outstandingOf(po)
    shippedByLine.set(po.id, inv.qtyShipped)
    matched.push({
      invoiceLine: inv,
      poLineId: po.id,
      kind,
      qty: inv.qtyShipped,
      outstanding,
      status: inv.qtyShipped > outstanding ? 'OVER' : inv.qtyShipped < outstanding ? 'SHORT' : 'OK'
    })
  }
  const shorts = poLines
    .filter((p) => outstandingOf(p) > 0 && (shippedByLine.get(p.id) ?? 0) < outstandingOf(p))
    .map((p) => ({
      poLineId: p.id,
      outstanding: outstandingOf(p),
      shipped: shippedByLine.get(p.id) ?? 0
    }))
  return { matched, extras, shorts }
}

// ------------------------------------------------------------------ cost update planning

export interface CostPlanInput {
  supplierItem: {
    costCents: number
    packSize: number
    useSupplierRetail: boolean
  }
  product: { costCents: number; priceCents: number; isPinned: boolean; costOverridden: boolean }
  /** True when this supplier is the one whose cost drives Product.costCents. */
  drivesProductCost: boolean
  newCostCents: number
  newRetailCents?: number | null
  tiers: PricingTier[]
}

export interface CostPlan {
  supplierCost: { from: number; to: number } | null
  productCost: { from: number; to: number } | null
  productPrice: { from: number; to: number; reason: 'MARKUP' | 'SUPPLIER_RETAIL' } | null
}

/**
 * Cost change -> what to write. Honours Product.costOverridden (hand-set cost is never
 * overwritten) and Product.isPinned (hand-set price is never recalculated).
 */
export function planCostUpdate(i: CostPlanInput): CostPlan {
  const plan: CostPlan = { supplierCost: null, productCost: null, productPrice: null }
  if (i.newCostCents !== i.supplierItem.costCents)
    plan.supplierCost = { from: i.supplierItem.costCents, to: i.newCostCents }

  let eachCost = i.product.costCents
  if (i.drivesProductCost && !i.product.costOverridden) {
    const next = costPerEach(i.newCostCents, i.supplierItem.packSize)
    if (next !== i.product.costCents) plan.productCost = { from: i.product.costCents, to: next }
    eachCost = next
  }
  if (!i.product.isPinned && i.drivesProductCost) {
    if (i.supplierItem.useSupplierRetail && i.newRetailCents && i.newRetailCents > 0) {
      const next = Math.round(i.newRetailCents / Math.max(1, i.supplierItem.packSize))
      if (next !== i.product.priceCents)
        plan.productPrice = { from: i.product.priceCents, to: next, reason: 'SUPPLIER_RETAIL' }
    } else if (plan.productCost) {
      const next = calculateRetailPriceCents(eachCost, i.tiers)
      if (next !== i.product.priceCents)
        plan.productPrice = { from: i.product.priceCents, to: next, reason: 'MARKUP' }
    }
  }
  return plan
}

// ------------------------------------------------------------------ misc

export function poNumberFor(date: Date, seq: number): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `PO-${y}${m}${d}-${String(seq).padStart(4, '0')}`
}

export function csvEscape(v: string | number): string {
  const s = String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** True when the configured HH:MM has passed today and the daily job has not run yet today. */
export function isSuggestionDue(now: Date, suggestTime: string, lastRunDate: string): boolean {
  const m = /^(\d{1,2}):(\d{2})$/.exec(suggestTime)
  if (!m) return false
  const due = new Date(now)
  due.setHours(Number(m[1]), Number(m[2]), 0, 0)
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  return now >= due && lastRunDate !== today
}
