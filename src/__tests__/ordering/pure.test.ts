import { describe, expect, it } from 'vitest'
import {
  autoOrderExclusion,
  avgDailySales,
  canTransition,
  computeAutoRule,
  costPerEach,
  evaluateAutoSend,
  isSuggestionDue,
  matchInvoiceToPo,
  PO_STATUSES,
  PO_TRANSITIONS,
  pickSupplierItem,
  planCostUpdate,
  suggestQuantity
} from '../../shared/ordering'
import { DEFAULT_PRICING_TIERS } from '../../shared/pricingEngine'

describe('reorder maths', () => {
  it('computes velocity and AUTO min/max with lead time and safety stock', () => {
    expect(avgDailySales(56, 28)).toBe(2)
    // 2/day x (1 lead + 3 safety) = 8; cycle 7 days = +14
    expect(computeAutoRule({ avgDaily: 2, leadTimeDays: 1, safetyDays: 3, cycleDays: 7 })).toEqual({
      minQty: 8,
      maxQty: 22
    })
  })
  it('rounds up fractional velocity and ignores float noise', () => {
    // 0.1 x 30 = 3.0000000000000004 must still be 3, not 4
    expect(
      computeAutoRule({ avgDaily: 0.1, leadTimeDays: 27, safetyDays: 3, cycleDays: 0 }).minQty
    ).toBe(3)
    expect(
      computeAutoRule({ avgDaily: 0.3, leadTimeDays: 1, safetyDays: 3, cycleDays: 7 })
    ).toEqual({
      minQty: 2,
      maxQty: 5
    })
  })
  it('zero velocity never triggers an order', () => {
    const r = computeAutoRule({
      avgDaily: avgDailySales(0, 28),
      leadTimeDays: 1,
      safetyDays: 3,
      cycleDays: 7
    })
    expect(r).toEqual({ minQty: 0, maxQty: 0 })
    expect(suggestQuantity({ onHand: 0, onOrder: 0, ...r, packSize: 1 })).toBe(0)
  })
  it('orders up to max, rounded UP to the selling unit', () => {
    // position 2, max 20 -> need 18 each -> 3 packs of 6 (18 exactly)
    expect(suggestQuantity({ onHand: 2, onOrder: 0, minQty: 5, maxQty: 20, packSize: 6 })).toBe(3)
    // need 19 -> ceil(19/6)=4
    expect(suggestQuantity({ onHand: 1, onOrder: 0, minQty: 5, maxQty: 20, packSize: 6 })).toBe(4)
  })
  it('does not order above the reorder point, counts stock already on order', () => {
    expect(suggestQuantity({ onHand: 6, onOrder: 0, minQty: 5, maxQty: 20, packSize: 1 })).toBe(0)
    expect(suggestQuantity({ onHand: 2, onOrder: 18, minQty: 5, maxQty: 20, packSize: 1 })).toBe(0)
    expect(suggestQuantity({ onHand: 2, onOrder: 5, minQty: 5, maxQty: 20, packSize: 1 })).toBe(0) // 7 > min 5
  })
  it('orders at least one pack when at the point and max equals min', () => {
    expect(suggestQuantity({ onHand: 4, onOrder: 0, minQty: 4, maxQty: 4, packSize: 12 })).toBe(1)
  })
  it('unconfigured rule (0/0) never orders', () => {
    expect(suggestQuantity({ onHand: 0, onOrder: 0, minQty: 0, maxQty: 0, packSize: 1 })).toBe(0)
  })
  it('converts pack cost to each cost explicitly', () => {
    expect(costPerEach(1200, 12)).toBe(100)
    expect(costPerEach(1001, 3)).toBe(334)
  })
})

describe('supplier choice', () => {
  const a = {
    id: 1,
    supplierId: 1,
    costCents: 1200,
    packSize: 12,
    isPreferred: false,
    discontinued: false
  } // 100 each
  const b = {
    id: 2,
    supplierId: 2,
    costCents: 110,
    packSize: 1,
    isPreferred: true,
    discontinued: false
  } // 110 each
  it('picks preferred by default and the cheaper per-each when asked', () => {
    expect(pickSupplierItem([a, b], false)?.id).toBe(2)
    expect(pickSupplierItem([a, b], true)?.id).toBe(1)
  })
  it('skips discontinued items', () => {
    expect(pickSupplierItem([{ ...b, discontinued: true }, a], false)?.id).toBe(1)
    expect(pickSupplierItem([{ ...a, discontinued: true }], false)).toBeNull()
  })
})

describe('controlled substance exclusion', () => {
  const base = {
    productControlled: false,
    itemControlled: false,
    din: null,
    dinOrderingAllowed: false
  }
  it('allows plain front-store items', () => expect(autoOrderExclusion(base)).toBeNull())
  it('excludes manually flagged and catalogue-flagged controlled items', () => {
    expect(autoOrderExclusion({ ...base, productControlled: true })).toMatch(/Controlled/)
    expect(autoOrderExclusion({ ...base, itemControlled: true })).toMatch(/Controlled/)
  })
  it('excludes DIN items unless explicitly allowed', () => {
    expect(autoOrderExclusion({ ...base, din: '02245678' })).toMatch(/DIN/)
    expect(autoOrderExclusion({ ...base, din: '02245678', dinOrderingAllowed: true })).toBeNull()
  })
  it('treats an all-zero DIN as no DIN', () => {
    expect(autoOrderExclusion({ ...base, din: '00000000' })).toBeNull()
  })
  it('an allowed DIN never overrides controlled', () => {
    expect(
      autoOrderExclusion({ ...base, productControlled: true, din: '1', dinOrderingAllowed: true })
    ).not.toBeNull()
  })
})

describe('auto-send limits', () => {
  const ok = {
    enabled: true,
    source: 'AUTO' as const,
    totalCents: 10_000,
    lines: [{ qty: 3, isControlled: false }],
    maxOrderCents: 20_000,
    maxLineQty: 5
  }
  it('is off by default', () =>
    expect(evaluateAutoSend({ ...ok, enabled: false }).allowed).toBe(false))
  it('allows within limits', () => expect(evaluateAutoSend(ok).allowed).toBe(true))
  it('waits for approval when over the dollar limit or a line limit', () => {
    expect(evaluateAutoSend({ ...ok, totalCents: 20_001 }).allowed).toBe(false)
    expect(evaluateAutoSend({ ...ok, lines: [{ qty: 6, isControlled: false }] }).allowed).toBe(
      false
    )
  })
  it('limits of 0 (unset) never auto-send', () => {
    expect(evaluateAutoSend({ ...ok, maxOrderCents: 0 }).allowed).toBe(false)
    expect(evaluateAutoSend({ ...ok, maxLineQty: 0 }).allowed).toBe(false)
  })
  it('never auto-sends controlled lines or manual orders', () => {
    expect(evaluateAutoSend({ ...ok, lines: [{ qty: 1, isControlled: true }] }).allowed).toBe(false)
    expect(evaluateAutoSend({ ...ok, source: 'MANUAL' }).allowed).toBe(false)
  })
})

describe('PO state machine', () => {
  it('follows the documented happy path', () => {
    const path = [
      'DRAFT',
      'APPROVED',
      'SENDING',
      'SENT',
      'ACKNOWLEDGED',
      'PARTIALLY_RECEIVED',
      'RECEIVED'
    ] as const
    for (let i = 0; i < path.length - 1; i++) expect(canTransition(path[i], path[i + 1])).toBe(true)
  })
  it('cannot skip approval or send twice', () => {
    expect(canTransition('DRAFT', 'SENDING')).toBe(false)
    expect(canTransition('DRAFT', 'SENT')).toBe(false)
    expect(canTransition('SENT', 'SENDING')).toBe(false)
    expect(canTransition('SENT', 'APPROVED')).toBe(false)
  })
  it('UNKNOWN can only be resolved by a person, never re-sent directly', () => {
    expect(canTransition('UNKNOWN', 'SENDING')).toBe(false)
    expect(canTransition('UNKNOWN', 'SENT')).toBe(true)
    expect(canTransition('UNKNOWN', 'APPROVED')).toBe(true)
  })
  it('terminal states have no exits', () => {
    expect(PO_TRANSITIONS.RECEIVED).toHaveLength(0)
    expect(PO_TRANSITIONS.CANCELLED).toHaveLength(0)
    for (const s of PO_STATUSES) expect(canTransition(s, 'DRAFT')).toBe(s === 'APPROVED')
  })
})

describe('invoice matching', () => {
  const po = [
    {
      id: 1,
      productId: 1,
      supplierItemNumber: '000123',
      upc: '0001234567895',
      qtyOrdered: 10,
      qtyReceived: 0,
      unitCostCents: 100
    },
    {
      id: 2,
      productId: 2,
      supplierItemNumber: '555',
      upc: '999',
      qtyOrdered: 4,
      qtyReceived: 1,
      unitCostCents: 50
    },
    {
      id: 3,
      productId: 3,
      supplierItemNumber: '777',
      upc: null,
      qtyOrdered: 2,
      qtyReceived: 0,
      unitCostCents: 10
    }
  ]
  it('matches by item number ignoring leading zeros, flags short, over and extras', () => {
    const r = matchInvoiceToPo(
      [
        { itemNumber: '123', qtyShipped: 8, unitCostCents: 100 },
        { itemNumber: '555', qtyShipped: 5, unitCostCents: 50 },
        { itemNumber: '999999', qtyShipped: 1, unitCostCents: 5 }
      ],
      po
    )
    expect(r.matched.map((m) => [m.poLineId, m.status])).toEqual([
      [1, 'SHORT'],
      [2, 'OVER']
    ])
    expect(r.extras).toHaveLength(1)
    expect(r.shorts.map((s) => s.poLineId).sort()).toEqual([1, 3])
  })
  it('flags a UPC match with a different item number as a substitution', () => {
    const r = matchInvoiceToPo(
      [{ itemNumber: 'NEW1', upc: '1234567895', qtyShipped: 10, unitCostCents: 100 }],
      po
    )
    expect(r.matched[0]).toMatchObject({ poLineId: 1, kind: 'UPC_SUBSTITUTION' })
  })
  it('merges repeated invoice lines', () => {
    const r = matchInvoiceToPo(
      [
        { itemNumber: '777', qtyShipped: 1, unitCostCents: 10 },
        { itemNumber: '777', qtyShipped: 1, unitCostCents: 10 }
      ],
      po
    )
    expect(r.matched[0].qty).toBe(2)
    expect(r.matched[0].status).toBe('OK')
  })
})

describe('cost update planning', () => {
  const tiers = DEFAULT_PRICING_TIERS
  const base = {
    supplierItem: { costCents: 1000, packSize: 1, useSupplierRetail: false },
    product: { costCents: 1000, priceCents: 2000, isPinned: false, costOverridden: false },
    drivesProductCost: true,
    tiers
  }
  it('recalculates retail from the markup tiers when price is not pinned', () => {
    const p = planCostUpdate({ ...base, newCostCents: 1500 })
    expect(p.productCost).toEqual({ from: 1000, to: 1500 })
    expect(p.productPrice).toMatchObject({ to: 2400, reason: 'MARKUP' }) // 1500 x 1.6
  })
  it('honours pinned price', () => {
    const p = planCostUpdate({
      ...base,
      product: { ...base.product, isPinned: true },
      newCostCents: 1500
    })
    expect(p.productCost).not.toBeNull()
    expect(p.productPrice).toBeNull()
  })
  it('honours the cost override flag (and so does not reprice)', () => {
    const p = planCostUpdate({
      ...base,
      product: { ...base.product, costOverridden: true },
      newCostCents: 1500
    })
    expect(p.supplierCost).toEqual({ from: 1000, to: 1500 })
    expect(p.productCost).toBeNull()
    expect(p.productPrice).toBeNull()
  })
  it('does not touch product cost when this supplier does not drive it', () => {
    const p = planCostUpdate({ ...base, drivesProductCost: false, newCostCents: 1500 })
    expect(p.supplierCost).not.toBeNull()
    expect(p.productCost).toBeNull()
    expect(p.productPrice).toBeNull()
  })
  it('uses supplier retail when chosen, per each', () => {
    const p = planCostUpdate({
      ...base,
      supplierItem: { costCents: 1200, packSize: 12, useSupplierRetail: true },
      product: { ...base.product, costCents: 90 },
      newCostCents: 1200,
      newRetailCents: 2400
    })
    expect(p.productPrice).toMatchObject({ to: 200, reason: 'SUPPLIER_RETAIL' })
  })
  it('no change means an empty plan', () => {
    expect(planCostUpdate({ ...base, newCostCents: 1000 })).toEqual({
      supplierCost: null,
      productCost: null,
      productPrice: null
    })
  })
})

describe('daily job timing', () => {
  const at = (h: number, m: number): Date => new Date(2026, 11, 20, h, m)
  it('runs once after the configured time', () => {
    expect(isSuggestionDue(at(21, 29), '21:30', '')).toBe(false)
    expect(isSuggestionDue(at(21, 30), '21:30', '')).toBe(true)
    expect(isSuggestionDue(at(23, 59), '21:30', '2026-12-19')).toBe(true)
    expect(isSuggestionDue(at(23, 59), '21:30', '2026-12-20')).toBe(false)
  })
  it('ignores a bad time setting', () => expect(isSuggestionDue(at(23, 0), 'soon', '')).toBe(false))
})
