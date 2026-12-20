/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import { CloverAdapter } from '../../../main/payment/adapters/clover'
import {
  defaultBehavior,
  drop,
  fakeHttp,
  res,
  timeout,
  type Harness,
  type RefundCall
} from '../harness'

/**
 * Recorded-shape fake of Clover REST Pay Display (https://docs.clover.com/dev/reference/pay and /refund,
 * status-code-and-error-reference.md). POST /v1/payments is held open until the customer finishes on the device;
 * repeating it with the same Idempotency-Key returns the stored result.
 */
type P = {
  id: string
  key: string
  amount: number
  result: any
  status: number
  card: 'CREDIT' | 'INTERAC'
}

export function cloverHarness(): Harness {
  const behavior = defaultBehavior()
  const byKey = new Map<string, P>()
  const payments = new Map<string, P>()
  const refunds: RefundCall[] = []
  let voids = 0
  let release: ((r: ReturnType<typeof res>) => void) | null = null
  let n = 0
  const h: Harness = {
    id: 'clover',
    behavior,
    adapter: undefined as never,
    charges: () => byKey.size,
    refunds: () => refunds,
    voids: () => voids,
    amountFor: () => 12345,
    restart: () => make()
  }
  const payRes = (p: P): ReturnType<typeof res> =>
    p.status === 209
      ? res(209, { message: 'The payment request was canceled.' })
      : res(200, p.result)
  const make = (): CloverAdapter => {
    const a = new CloverAdapter(
      fakeHttp(async (req) => {
        const path = new URL(req.url).pathname.replace(/^\/connect/, '')
        const body = req.json as any
        const key = req.headers?.['Idempotency-Key']
        for (const need of ['X-Clover-Device-Id', 'X-POS-Id', 'User-Agent', 'Authorization'])
          if (!req.headers?.[need])
            throw new Error(`Clover fixture: missing required header ${need}`)
        if (req.method === 'POST' && path === '/v1/payments') {
          if (!key) throw new Error('Clover fixture: Idempotency-Key is required')
          const prior = byKey.get(key)
          if (prior) return payRes(prior)
          if (behavior.fault === 'dropBeforeProcessing') {
            behavior.fault = undefined
            drop()
          }
          const id = `PAY${++n}`.padEnd(13, 'X')
          const base = {
            id,
            amount: body.amount,
            externalPaymentId: body.externalPaymentId,
            cardTransaction: {
              cardType: behavior.cardKind === 'INTERAC' ? 'INTERAC' : 'VISA',
              last4: '4242',
              entryType: 'EMV_CONTACT',
              authCode: 'CL5566',
              type: 'AUTH',
              state: 'CLOSED',
              extra: {
                applicationIdentifier: 'A0000000031010',
                applicationLabel: 'Visa',
                cvmResult: 'PIN'
              }
            }
          }
          const p: P = {
            id,
            key,
            amount: body.amount,
            card: behavior.cardKind,
            status: 200,
            result: {
              payment: { ...base, result: behavior.outcome === 'decline' ? 'FAIL' : 'SUCCESS' }
            }
          }
          if (behavior.outcome === 'customerCancel') p.status = 209
          byKey.set(key, p)
          if (p.status === 200 && p.result.payment.result === 'SUCCESS') payments.set(id, p)
          if (behavior.fault === 'timeoutAfterProcessing') {
            behavior.fault = undefined
            timeout()
          }
          if (behavior.hold)
            return new Promise((resolve) => {
              release = resolve
            })
          return payRes(p)
        }
        if (req.method === 'POST' && path === '/v1/device/cancel') {
          if (release) {
            const r = release
            release = null
            behavior.hold = false
            const p = [...byKey.values()].pop()!
            p.status = 209
            payments.delete(p.id)
            r(res(209, { message: 'The payment request was canceled.' }))
          }
          return res(200, {})
        }
        if (req.method === 'POST' && path === '/v1/device/welcome') return res(200, {})
        if (req.method === 'GET' && path === '/v1/device/ping') return res(200, { connected: true })
        let m = path.match(/^\/v1\/payments\/([^/]+)\/void$/)
        if (req.method === 'POST' && m) {
          voids++
          payments.delete(m[1])
          return res(200, { voidStatus: 'SENT_TO_SERVER', voidReason: body.voidReason })
        }
        m = path.match(/^\/v1\/payments\/([^/]+)\/refunds$/)
        if (req.method === 'POST' && m) {
          const p = payments.get(m[1])!
          const amt = body.fullRefund ? p.amount : body.amount
          refunds.push({ amountCents: amt, cardPresent: p.card === 'INTERAC' })
          if (behavior.refundDeclines) return res(400, { message: 'Refund rejected' })
          return res(200, {
            paymentId: m[1],
            refund: { id: `RF${++n}`, amount: amt, voided: false }
          })
        }
        throw new Error(`Clover fixture: undocumented call ${req.method} ${path}`)
      })
    )
    a.configure({
      environment: 'sandbox',
      settings: { deviceSerial: 'C040UQ00000000', connection: 'cloud' },
      secrets: { accessToken: 'clover_fixture' }
    })
    h.adapter = a
    return a
  }
  make()
  return h
}
