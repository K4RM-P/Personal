/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import { StripeAdapter } from '../../../main/payment/adapters/stripe'
import {
  defaultBehavior,
  drop,
  fakeHttp,
  formOf,
  res,
  timeout,
  type Behavior,
  type Harness,
  type RefundCall
} from '../harness'

/**
 * Recorded-shape fake of Stripe, following the documented responses:
 *  https://docs.stripe.com/api/payment_intents/object , https://docs.stripe.com/api/terminal/readers/object ,
 *  https://docs.stripe.com/api/charges/object (payment_method_details.interac_present / card_present)
 */
type PI = {
  id: string
  amount: number
  status: string
  key: string
  processed: boolean
  card: 'CREDIT' | 'INTERAC'
  polls: number
  cancelled: boolean
}

export function stripeHarness(): Harness {
  const behavior: Behavior = defaultBehavior()
  const pis = new Map<string, PI>()
  const byIdem = new Map<string, string>()
  const refunds: RefundCall[] = []
  const refundObjs: any[] = []
  let readerAction: any = null
  let n = 0
  const h: Harness = {
    id: 'stripe',
    behavior,
    adapter: undefined as never,
    charges: () => [...pis.values()].filter((p) => p.processed).length,
    refunds: () => refunds,
    voids: () => 0,
    amountFor: () => 12345,
    restart: () => make()
  }

  const chargeObj = (p: PI): any =>
    p.card === 'INTERAC'
      ? {
          payment_method_details: {
            interac_present: {
              brand: 'interac',
              last4: '1933',
              read_method: 'contact_emv',
              receipt: {
                authorization_code: 'AUTH12',
                dedicated_file_name: 'A0000002771010',
                application_preferred_name: 'Interac',
                account_type: 'checking'
              }
            }
          }
        }
      : {
          payment_method_details: {
            card_present: {
              brand: 'visa',
              last4: '4242',
              funding: 'credit',
              read_method: 'contactless_emv',
              receipt: {
                authorization_code: 'AUTH99',
                dedicated_file_name: 'A0000000031010',
                application_preferred_name: 'Visa Credit'
              }
            }
          }
        }

  const piBody = (p: PI): any => {
    // Final state is applied on the second status read, so the engine has to poll.
    p.polls++
    if (
      p.processed &&
      !p.cancelled &&
      p.status === 'requires_payment_method' &&
      p.polls >= 2 &&
      !behavior.hold
    ) {
      if (behavior.outcome === 'approve') p.status = 'succeeded'
      else if (behavior.outcome === 'decline')
        readerAction = {
          type: 'process_payment_intent',
          status: 'failed',
          failure_code: 'card_declined',
          failure_message: 'Your card was declined.',
          process_payment_intent: { payment_intent: p.id }
        }
      else
        readerAction = {
          type: 'process_payment_intent',
          status: 'failed',
          failure_code: 'customer_canceled',
          failure_message: 'Customer cancelled',
          process_payment_intent: { payment_intent: p.id }
        }
    }
    return {
      id: p.id,
      object: 'payment_intent',
      amount: p.amount,
      currency: 'cad',
      status: p.status,
      latest_charge: p.status === 'succeeded' ? chargeObj(p) : null
    }
  }

  const make = (): StripeAdapter => {
    const a = new StripeAdapter(
      fakeHttp(async (req) => {
        const url = new URL(req.url)
        const path = url.pathname
        const idem = req.headers?.['Idempotency-Key']
        if (req.method === 'POST' && path === '/v1/payment_intents') {
          if (idem && byIdem.has(idem)) return res(200, piBody(pis.get(byIdem.get(idem)!)!))
          const f = formOf(req)
          expectInterac(f)
          const p: PI = {
            id: `pi_${++n}`,
            amount: Number(f.get('amount')),
            status: 'requires_payment_method',
            key: f.get('metadata[vp_key]') ?? '',
            processed: false,
            card: behavior.cardKind,
            polls: 0,
            cancelled: false
          }
          pis.set(p.id, p)
          if (idem) byIdem.set(idem, p.id)
          return res(200, { id: p.id, status: p.status, amount: p.amount })
        }
        const proc = path.match(/^\/v1\/terminal\/readers\/[^/]+\/process_payment_intent$/)
        if (req.method === 'POST' && proc) {
          if (behavior.fault === 'dropBeforeProcessing') {
            behavior.fault = undefined
            drop()
          }
          const p = pis.get(formOf(req).get('payment_intent')!)!
          p.processed = true
          readerAction = {
            type: 'process_payment_intent',
            status: 'in_progress',
            process_payment_intent: { payment_intent: p.id }
          }
          if (behavior.fault === 'timeoutAfterProcessing') {
            behavior.fault = undefined
            timeout()
          }
          return res(200, { id: 'tmr_1', action: readerAction })
        }
        if (req.method === 'POST' && /cancel_action$/.test(path)) {
          readerAction = null
          if (behavior.hold) behavior.hold = false
          return res(200, { id: 'tmr_1', action: null })
        }
        const cancelPi = path.match(/^\/v1\/payment_intents\/([^/]+)\/cancel$/)
        if (req.method === 'POST' && cancelPi) {
          const p = pis.get(cancelPi[1])!
          if (p.status !== 'succeeded') {
            p.status = 'canceled'
            p.cancelled = true
          }
          return res(200, { id: p.id, status: p.status })
        }
        const getPi = path.match(/^\/v1\/payment_intents\/([^/]+)$/)
        if (req.method === 'GET' && getPi) return res(200, piBody(pis.get(getPi[1])!))
        if (req.method === 'GET' && /^\/v1\/terminal\/readers\/[^/]+$/.test(path))
          return res(200, {
            id: 'tmr_1',
            status: 'online',
            label: 'Counter',
            device_type: 'simulated_wisepos_e',
            action: readerAction
          })
        if (req.method === 'POST' && path === '/v1/refunds') {
          const f = formOf(req)
          const p = pis.get(f.get('payment_intent')!)!
          // Interac cannot be refunded through the API (regional?integration-country=CA)
          if (p.card === 'INTERAC')
            return res(400, {
              error: {
                code: 'refund_not_allowed',
                message: 'Interac refunds must be card present.'
              }
            })
          refunds.push({ amountCents: Number(f.get('amount')), cardPresent: false })
          const r = {
            id: `re_${refunds.length}`,
            status: behavior.refundDeclines ? 'failed' : 'succeeded',
            amount: Number(f.get('amount')),
            payment_intent: p.id,
            metadata: { vp_key: f.get('metadata[vp_key]') }
          }
          refundObjs.push(r)
          return res(200, r)
        }
        if (req.method === 'POST' && /refund_payment$/.test(path)) {
          const f = formOf(req)
          refunds.push({ amountCents: Number(f.get('amount')), cardPresent: true })
          const ok = !behavior.refundDeclines
          if (ok)
            refundObjs.push({
              id: `re_${refunds.length}`,
              status: 'succeeded',
              amount: Number(f.get('amount')),
              payment_intent: f.get('payment_intent'),
              metadata: { vp_key: f.get('metadata[vp_key]') }
            })
          readerAction = {
            type: 'refund_payment',
            status: ok ? 'succeeded' : 'failed',
            failure_code: ok ? null : 'card_declined',
            refund_payment: { payment_intent: f.get('payment_intent') }
          }
          return res(200, { id: 'tmr_1', action: readerAction })
        }
        if (req.method === 'GET' && path === '/v1/refunds')
          return res(200, {
            data: refundObjs.filter(
              (r) => r.payment_intent === url.searchParams.get('payment_intent')
            )
          })
        throw new Error(`Stripe fixture: undocumented call ${req.method} ${path}`)
      })
    )
    a.configure({
      environment: 'sandbox',
      settings: { readerId: 'tmr_1' },
      secrets: { apiKey: 'rk_test_fixture' }
    })
    h.adapter = a
    return a
  }

  /** Canada: both payment method types must be allowed. https://docs.stripe.com/terminal/payments/regional?integration-country=CA */
  function expectInterac(f: URLSearchParams): void {
    const types = f.getAll('allowed_payment_method_types[]')
    if (!types.includes('interac_present') || !types.includes('card_present'))
      throw new Error('Stripe fixture: interac_present and card_present are both required')
    if (f.get('currency') !== 'cad') throw new Error('Stripe fixture: currency must be cad')
  }

  make()
  return h
}
