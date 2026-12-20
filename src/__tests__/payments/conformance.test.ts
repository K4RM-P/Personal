import { describe, expect, it } from 'vitest'
import { PaymentEngine, type Outcome, type StatusEvent } from '../../main/payment/core/engine'
import { InMemoryAttemptStore } from '../../main/payment/core/store'
import type { Harness } from './harness'
import { stripeHarness } from './fixtures/stripe.fixture'
import { squareHarness } from './fixtures/square.fixture'
import { helcimHarness } from './fixtures/helcim.fixture'
import { cloverHarness } from './fixtures/clover.fixture'
import { monerisHarness } from './fixtures/monerisGo.fixture'
import { simulatorHarness } from './fixtures/simulator.fixture'

/**
 * ONE conformance suite every adapter must pass, run against recorded-shape fixtures of each provider's
 * documented responses. Expectations that depend on what a provider can do read adapter.capabilities(),
 * never the provider name, except where a provider cannot report an outcome at all (documented per case).
 */
const HARNESSES: [string, () => Harness][] = [
  ['stripe', stripeHarness],
  ['square', squareHarness],
  ['helcim', helcimHarness],
  ['clover', cloverHarness],
  ['moneris_go', monerisHarness],
  ['simulator', simulatorHarness]
]

const key = (): string => crypto.randomUUID().replace(/-/g, '')
const tick = (): Promise<void> => new Promise((r) => setImmediate(r))
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await tick()
  for (let i = 0; i < 5; i++) await tick()
}

function rig(
  h: Harness,
  store = new InMemoryAttemptStore(),
  adapter = h.adapter
): {
  engine: PaymentEngine
  store: InMemoryAttemptStore
  events: StatusEvent[]
  advance: (ms: number) => void
  caps: ReturnType<typeof adapter.capabilities>
} {
  let t = 1_800_000_000_000
  const events: StatusEvent[] = []
  const engine = new PaymentEngine({
    store,
    adapter: () => adapter,
    registerId: 'reg-1',
    terminalId: 'T1',
    now: () => new Date(t),
    sleep: async (ms) => {
      t += ms
      await tick()
    },
    emit: (e) => events.push(e)
  })
  return {
    engine,
    store,
    events,
    advance: (ms: number) => void (t += ms),
    caps: adapter.capabilities()
  }
}

/** "Check again" until the provider gives a final answer (the recovery screen's button). */
async function settle(
  engine: PaymentEngine,
  id: number,
  advance: (ms: number) => void
): Promise<Outcome> {
  let o: Outcome = await engine.resolveUnknown(id)
  for (let i = 0; i < 6 && o.status === 'UNKNOWN'; i++) {
    advance(40_000)
    o = await engine.resolveUnknown(id)
  }
  return o
}

const BASE = 12_000
const charge = (
  e: PaymentEngine,
  over: Partial<Parameters<PaymentEngine['charge']>[0]> = {}
): Promise<Outcome> =>
  e.charge({
    idempotencyKey: key(),
    orderRef: 'SALE-1',
    amountCents: BASE,
    expectedCardType: 'CREDIT',
    ...over
  })

describe.each(HARNESSES)('payment conformance: %s', (name, make) => {
  it('approve: provider-confirmed, card details stored, every transition persisted, no card data', async () => {
    const h = make()
    const { engine, store } = rig(h)
    const o = await charge(engine)
    expect(o.status).toBe('APPROVED')
    expect(o.attempt?.state).toBe('APPROVED')
    expect(o.attempt?.providerTxnId).toBeTruthy()
    // Clover reports no debit/credit flag (only INTERAC is identifiable): documented VERIFY.
    expect(o.attempt?.cardKind).toBe(name === 'clover' ? 'UNKNOWN' : 'CREDIT')
    expect(o.attempt?.cardLast4).toMatch(/^\d{4}$/)
    const evs = await store.events(o.attempt!.id)
    expect(evs.map((e) => e.toState)).toEqual(['APPROVED']) // PENDING is the row's initial state
    const dump = JSON.stringify([...store.rows.values()]) + JSON.stringify(store.evs)
    expect(dump).not.toMatch(/(?<![A-Za-z0-9])\d{13,19}(?![A-Za-z0-9])/) // never a full card number (an AID like A0000000031010 is not one)
    expect(h.charges()).toBe(1)
  })

  it('decline: DECLINED, nothing approved', async () => {
    const h = make()
    h.behavior.outcome = 'decline'
    const { engine } = rig(h)
    const o = await charge(engine)
    expect(o.status).toBe('DECLINED')
    expect(o.attempt?.state).toBe('DECLINED')
  })

  it('customer cancels on the terminal: CANCELLED only if the provider confirms not charged', async () => {
    const h = make()
    h.behavior.outcome = 'customerCancel'
    const { engine, advance } = rig(h)
    const o = await charge(engine)
    if (name === 'helcim') {
      // Helcim cannot report a cancelled terminal request (webhook only): it stays UNKNOWN and a Manager settles it.
      expect(o.status).toBe('UNKNOWN')
      const m = await engine.manualResolve(
        o.attempt!.id,
        'NOT_CHARGED',
        'Terminal shows cancelled, no Helcim transaction',
        'Manager'
      )
      expect(m.attempt?.state).toBe('CANCELLED')
      expect(m.attempt?.manualResolutionNote).toContain('NOT_CHARGED')
      void advance
    } else {
      expect(o.status).toBe('CANCELLED')
      expect(o.attempt?.state).toBe('CANCELLED')
    }
  })

  it('cashier cancels: sends the provider cancel, then confirms the final state', async () => {
    const h = make()
    h.behavior.hold = true
    const { engine, caps } = rig(h)
    const k = key()
    const pending = engine.charge({
      idempotencyKey: k,
      orderRef: 'S',
      amountCents: BASE,
      expectedCardType: 'CREDIT'
    })
    await until(() => h.charges() > 0)
    const c = await engine.cancel(k)
    if (caps.supportsCancel) {
      expect(c.ok).toBe(true)
      const o = await pending
      expect(o.status).toBe('CANCELLED')
      expect(o.attempt?.state).toBe('CANCELLED')
      expect(o.attempt?.cancelRequested).toBe(true)
    } else {
      // Not cancellable from the POS: the tender is never marked cancelled, it ends UNKNOWN for recovery.
      expect(c.ok).toBe(false)
      const o = await pending
      expect(o.status).toBe('UNKNOWN')
      expect(o.attempt?.state).toBe('UNKNOWN')
    }
  })

  it('timeout (no response) is resolved by querying the provider, with exactly one charge', async () => {
    const h = make()
    h.behavior.fault = 'timeoutAfterProcessing'
    const { engine, store, advance } = rig(h)
    let o = await charge(engine)
    if (o.status === 'UNKNOWN') o = await settle(engine, o.attempt!.id, advance)
    expect(o.status).toBe('APPROVED')
    expect(h.charges()).toBe(1)
    const evs = (await store.events(o.attempt!.id)).map((e) => e.toState)
    expect(evs).toContain('UNKNOWN')
    expect(evs.at(-1)).toBe('APPROVED')
  })

  it('network drop before the request landed: never more than one charge, never guessed', async () => {
    const h = make()
    h.behavior.fault = 'dropBeforeProcessing'
    const { engine, advance } = rig(h)
    let o = await charge(engine)
    if (o.status === 'UNKNOWN') o = await settle(engine, o.attempt!.id, advance)
    expect(h.charges()).toBeLessThanOrEqual(1)
    if (h.charges() === 0) {
      // Provider has no record: only providers that can answer definitively may call it "not charged".
      expect(
        o.status === 'CANCELLED' || (o.status === 'UNKNOWN' && !rig(h).caps.notFoundIsDefinitive)
      ).toBe(true)
    }
    expect(o.status).not.toBe('DECLINED')
  })

  it('duplicate submit with the same idempotency key creates exactly one charge', async () => {
    const h = make()
    const { engine } = rig(h)
    const k = key()
    const input = {
      idempotencyKey: k,
      orderRef: 'S',
      amountCents: BASE,
      expectedCardType: 'CREDIT' as const
    }
    const [a, b] = await Promise.all([engine.charge(input), engine.charge(input)])
    const c = await engine.charge(input) // after completion too
    expect(a.attempt?.id).toBe(b.attempt?.id)
    expect(c.attempt?.id).toBe(a.attempt?.id)
    expect(c.status).toBe('APPROVED')
    expect(h.charges()).toBe(1)
  })

  it('void: only where the provider supports it', async () => {
    const h = make()
    const { engine, caps } = rig(h)
    const o = await charge(engine)
    const v = await engine.void({ parentAttemptId: o.attempt!.id, idempotencyKey: key() })
    if (caps.supportsVoid) {
      expect(v.status).toBe('APPROVED')
      expect(
        (await engine.void({ parentAttemptId: o.attempt!.id, idempotencyKey: key() })).status
      ).toBe('ERROR') // already voided
      expect(h.voids()).toBe(1)
    } else {
      expect(v.status).toBe('ERROR')
      expect(h.voids()).toBe(0)
    }
  })

  it('full and partial refund', async () => {
    const h = make()
    const { engine, store, caps } = rig(h)
    const o = await charge(engine)
    const id = o.attempt!.id
    if (caps.supportsPartialRefund) {
      const p = await engine.refund({
        idempotencyKey: key(),
        parentAttemptId: id,
        amountCents: 3000
      })
      expect(p.status).toBe('APPROVED')
      expect((await store.get(id))!.refundedCents).toBe(3000)
      expect((await store.get(id))!.state).toBe('APPROVED')
    }
    const over = await engine.refund({
      idempotencyKey: key(),
      parentAttemptId: id,
      amountCents: BASE + 1
    })
    expect(over.status).toBe('ERROR')
    const rest = BASE - (caps.supportsPartialRefund ? 3000 : 0)
    const f = await engine.refund({ idempotencyKey: key(), parentAttemptId: id, amountCents: rest })
    expect(f.status).toBe('APPROVED')
    const parent = (await store.get(id))!
    expect(parent.refundedCents).toBe(BASE)
    expect(parent.state).toBe('REFUNDED')
    expect(h.refunds().reduce((s, r) => s + r.amountCents, 0)).toBe(BASE)
  })

  it('Interac refund is card-present on the terminal and tells the cashier', async () => {
    const h = make()
    h.behavior.cardKind = 'INTERAC'
    const { engine, events, caps } = rig(h)
    const o = await charge(engine, { expectedCardType: 'DEBIT' })
    expect(o.attempt?.cardKind).toBe('INTERAC')
    const r = await engine.refund({
      idempotencyKey: key(),
      parentAttemptId: o.attempt!.id,
      amountCents: 4000
    })
    if (caps.cardPresentOnlyInteracRefund) {
      expect(h.refunds().at(-1)?.cardPresent).toBe(true)
      expect(
        events.some(
          (e) => e.kind === 'REFUND' && e.cardPresentPrompt && /tap or insert/i.test(e.message)
        )
      ).toBe(true)
    }
    if (name === 'helcim')
      expect(r.status).toBe('UNKNOWN') // device refund result is webhook-only; Manager confirms from the receipt
    else expect(r.status).toBe('APPROVED')
  })

  it('surcharge mismatch: an Interac card on a credit line never keeps the surcharge', async () => {
    const h = make()
    h.behavior.cardKind = 'INTERAC'
    const { engine, store, caps } = rig(h)
    const surcharge = Math.floor((BASE * 2) / 100)
    const o = await charge(engine, {
      amountCents: BASE + surcharge,
      surchargeCents: surcharge,
      expectedCardType: 'CREDIT'
    })
    expect(o.status).toBe('APPROVED')
    expect(o.surcharge).toBeDefined()
    expect(o.effectiveAmountCents).toBe(BASE)
    if (caps.supportsVoid) {
      expect(o.surcharge!.action).toBe('VOIDED_AND_RERUN')
      expect(h.voids()).toBe(1)
      expect(o.attempt!.amountCents).toBe(BASE)
    } else if (name === 'helcim') {
      expect(o.surcharge!.action).toBe('SURCHARGE_REFUND_PENDING')
      expect(h.refunds().at(-1)).toEqual({ amountCents: surcharge, cardPresent: true })
    } else {
      expect(o.surcharge!.action).toBe('SURCHARGE_REFUNDED')
      expect(h.refunds().at(-1)?.amountCents).toBe(surcharge)
      expect((await store.get(o.attempt!.id))!.refundedCents).toBe(surcharge)
    }
    expect(o.surcharge!.message).toMatch(/surcharge/i)
  })

  it('two cards on one sale: line 2 fails, line 1 stays approved and is never auto-voided', async () => {
    const h = make()
    const { engine, store } = rig(h)
    const first = await charge(engine, { orderRef: 'SALE-2', amountCents: 6000 })
    expect(first.status).toBe('APPROVED')
    h.behavior.outcome = 'decline'
    const second = await charge(engine, { orderRef: 'SALE-2', amountCents: 6000 })
    expect(second.status).toBe('DECLINED')
    expect((await store.get(first.attempt!.id))!.state).toBe('APPROVED')
    expect(h.voids()).toBe(0)
    expect(h.refunds()).toHaveLength(0)
    h.behavior.outcome = 'approve' // cashier retries with another card
    const third = await charge(engine, { orderRef: 'SALE-2', amountCents: 6000 })
    expect(third.status).toBe('APPROVED')
    expect(await engine.unresolved()).toHaveLength(0)
  })

  it('app restart with an UNKNOWN tender: new payments are blocked until it is resolved by asking the provider', async () => {
    const h = make()
    h.behavior.fault = 'timeoutAfterProcessing'
    const store = new InMemoryAttemptStore()
    const first = rig(h, store)
    const o = await charge(first.engine)
    const stuck = o.status === 'UNKNOWN' ? o : null
    if (!stuck) return // provider resolved it inline (Clover/Moneris replay): nothing left to recover
    // "Restart": a brand new engine and adapter over the same persisted store and provider.
    const second = rig(h, store, h.restart())
    const blocked = await charge(second.engine)
    expect(blocked.status).toBe('BLOCKED')
    expect(h.charges()).toBe(1)
    let outs = await second.engine.recoverOnStartup()
    for (let i = 0; i < 6 && outs.some((x) => x.status === 'UNKNOWN'); i++) {
      second.advance(40_000)
      outs = await second.engine.recoverOnStartup()
    }
    expect(outs[0]?.status ?? 'APPROVED').toBe('APPROVED')
    expect(h.charges()).toBe(1)
    const after = await charge(second.engine)
    expect(after.status).toBe('APPROVED')
  })

  it('a PENDING row left by a crash becomes UNKNOWN on startup and is resolved without a second charge', async () => {
    const h = make()
    const store = new InMemoryAttemptStore()
    const k = key()
    await store.insert(
      {
        idempotencyKey: k,
        kind: 'CHARGE',
        provider: name,
        registerId: 'reg-1',
        orderRef: 'S',
        amountCents: BASE
      },
      new Date(1_800_000_000_000 - 120_000)
    )
    const r = rig(h, store)
    r.advance(0)
    let outs = await r.engine.recoverOnStartup()
    for (let i = 0; i < 6 && outs.some((x) => x.status === 'UNKNOWN'); i++) {
      r.advance(40_000)
      outs = await r.engine.recoverOnStartup()
    }
    expect(h.charges()).toBeLessThanOrEqual(1)
    const row = await store.findByKey(k)
    expect(row!.state).not.toBe('PENDING')
  })
})
