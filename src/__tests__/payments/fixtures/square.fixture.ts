/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import { SquareAdapter } from '../../../main/payment/adapters/square'
import {
  defaultBehavior,
  drop,
  fakeHttp,
  res,
  timeout,
  type Behavior,
  type Harness,
  type RefundCall
} from '../harness'

/**
 * Recorded-shape fake of the Square Terminal API (CAD), following:
 *  https://developer.squareup.com/reference/square/terminal-api , .../payments-api/get-payment ,
 *  https://developer.squareup.com/docs/terminal-api/square-terminal-refunds
 */
type CO = {
  id: string
  key: string
  ref: string
  amount: number
  status: string
  polls: number
  pay?: string
  card: 'CREDIT' | 'INTERAC'
  outcome: Behavior['outcome']
  cancelReason?: string
}

export function squareHarness(): Harness {
  const behavior = defaultBehavior()
  const cos = new Map<string, CO>()
  const byKey = new Map<string, string>()
  const pays = new Map<string, CO>()
  const refunds: RefundCall[] = []
  const trefunds = new Map<string, { id: string; status: string; polls: number; amount: number }>()
  let n = 0
  const h: Harness = {
    id: 'square',
    behavior,
    adapter: undefined as never,
    charges: () => cos.size,
    refunds: () => refunds,
    voids: () => 0,
    amountFor: () => 12345,
    restart: () => make()
  }
  const coBody = (c: CO): any => {
    c.polls++
    if (c.status === 'PENDING' && c.polls >= 2 && !behavior.hold) {
      if (c.outcome === 'customerCancel') {
        c.status = 'CANCELED'
        c.cancelReason = 'BUYER_CANCELED'
      } else {
        c.status = 'COMPLETED'
        c.pay = `pay_${++n}`
        pays.set(c.pay, c)
      }
    }
    return {
      id: c.id,
      status: c.status,
      reference_id: c.ref,
      cancel_reason: c.cancelReason,
      amount_money: { amount: c.amount, currency: 'CAD' },
      payment_ids: c.pay ? [c.pay] : undefined
    }
  }
  const make = (): SquareAdapter => {
    const a = new SquareAdapter(
      fakeHttp(async (req) => {
        const path = new URL(req.url).pathname.replace(/^\/v2/, '')
        const body = req.json as any
        if (req.method === 'POST' && path === '/terminals/checkouts') {
          if (
            body.checkout.amount_money.currency !== 'CAD' ||
            !Number.isInteger(body.checkout.amount_money.amount)
          )
            throw new Error('Square fixture: amount_money must be integer CAD')
          if (byKey.has(body.idempotency_key))
            return res(200, { checkout: coBody(cos.get(byKey.get(body.idempotency_key)!)!) })
          if (behavior.fault === 'dropBeforeProcessing') {
            behavior.fault = undefined
            drop()
          }
          const c: CO = {
            id: `co_${++n}`,
            key: body.idempotency_key,
            ref: body.checkout.reference_id,
            amount: body.checkout.amount_money.amount,
            status: 'PENDING',
            polls: 0,
            card: behavior.cardKind,
            outcome: behavior.outcome
          }
          cos.set(c.id, c)
          byKey.set(c.key, c.id)
          if (behavior.fault === 'timeoutAfterProcessing') {
            behavior.fault = undefined
            timeout()
          }
          return res(200, { checkout: { id: c.id, status: 'PENDING' } })
        }
        if (req.method === 'POST' && path === '/terminals/checkouts/search')
          return res(200, {
            checkouts: [...cos.values()].map((c) => ({
              id: c.id,
              status: c.status,
              reference_id: c.ref
            }))
          })
        let m = path.match(/^\/terminals\/checkouts\/([^/]+)$/)
        if (req.method === 'GET' && m) return res(200, { checkout: coBody(cos.get(m[1])!) })
        m = path.match(/^\/terminals\/checkouts\/([^/]+)\/cancel$/)
        if (req.method === 'POST' && m) {
          const c = cos.get(m[1])!
          if (c.status === 'PENDING') {
            c.status = 'CANCELED'
            c.cancelReason = 'SELLER_CANCELED'
          }
          return res(200, { checkout: { id: c.id, status: c.status } })
        }
        m = path.match(/^\/payments\/([^/]+)$/)
        if (req.method === 'GET' && m) {
          const c = pays.get(m[1])!
          const failed = c.outcome === 'decline'
          return res(200, {
            payment: {
              id: m[1],
              status: failed ? 'FAILED' : 'COMPLETED',
              total_money: { amount: c.amount, currency: 'CAD' },
              card_details:
                c.card === 'INTERAC'
                  ? {
                      card: { card_brand: 'INTERAC', last_4: '1933', card_type: 'CREDIT' },
                      entry_method: 'EMV',
                      auth_result_code: 'A1B2C3',
                      application_identifier: 'A0000002771010',
                      application_name: 'Interac'
                    }
                  : {
                      card: { card_brand: 'VISA', last_4: '4242', card_type: 'CREDIT' },
                      entry_method: 'CONTACTLESS',
                      auth_result_code: 'ZZ9988',
                      application_identifier: 'A0000000031010',
                      application_name: 'Visa Credit'
                    }
            }
          })
        }
        if (req.method === 'POST' && path === '/terminals/refunds') {
          const p = pays.get(body.refund.payment_id)!
          if (p.card !== 'INTERAC')
            throw new Error('Square fixture: terminal refunds are for Interac only')
          refunds.push({ amountCents: body.refund.amount_money.amount, cardPresent: true })
          const r = {
            id: `tr_${++n}`,
            status: 'PENDING',
            polls: 0,
            amount: body.refund.amount_money.amount
          }
          trefunds.set(r.id, r)
          return res(200, { refund: { id: r.id, status: 'PENDING' } })
        }
        m = path.match(/^\/terminals\/refunds\/([^/]+)$/)
        if (req.method === 'GET' && m) {
          const r = trefunds.get(m[1])!
          r.polls++
          if (r.polls >= 2) r.status = behavior.refundDeclines ? 'CANCELED' : 'COMPLETED'
          return res(200, { refund: { id: r.id, status: r.status, refund_id: `rf_${r.id}` } })
        }
        if (req.method === 'POST' && path === '/refunds') {
          const p = pays.get(body.payment_id)!
          if (p.card === 'INTERAC')
            return res(400, {
              errors: [
                {
                  code: 'REFUND_REQUIRES_CARD_PRESENCE',
                  detail: 'Interac refunds must be done on the Terminal.'
                }
              ]
            })
          refunds.push({ amountCents: body.amount_money.amount, cardPresent: false })
          return res(200, {
            refund: { id: `rf_${++n}`, status: behavior.refundDeclines ? 'REJECTED' : 'COMPLETED' }
          })
        }
        if (req.method === 'GET' && path === '/locations')
          return res(200, { locations: [{ id: 'L1', name: 'Main' }] })
        throw new Error(`Square fixture: undocumented call ${req.method} ${path}`)
      })
    )
    a.configure({
      environment: 'sandbox',
      settings: { deviceId: 'dev-1', locationId: 'L1' },
      secrets: { accessToken: 'sq_fixture' }
    })
    h.adapter = a
    return a
  }
  make()
  return h
}
