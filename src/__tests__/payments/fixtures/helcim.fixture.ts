/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import { HelcimAdapter } from '../../../main/payment/adapters/helcim'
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
 * Recorded-shape fake of the Helcim Payment Hardware API, following devdocs.helcim.com:
 *  /reference/startpurchase (202), /reference/getcardtransactions (filter invoiceNumber), /reference/refund, /reference/startrefund.
 * The terminal's answer exists only as a card transaction row; a cancelled or abandoned request leaves no row.
 */
type P = {
  invoice: string
  amount: number
  polls: number
  card: 'CREDIT' | 'INTERAC'
  outcome: Behavior['outcome']
  id: number
}

export function helcimHarness(): Harness {
  const behavior = defaultBehavior()
  const ps = new Map<string, P>()
  const refunds: RefundCall[] = []
  let n = 1000
  const h: Harness = {
    id: 'helcim',
    behavior,
    adapter: undefined as never,
    charges: () => ps.size,
    refunds: () => refunds,
    voids: () => 0,
    amountFor: () => 12345,
    restart: () => make()
  }
  const row = (p: P): any => {
    p.polls++
    if (p.polls < 2 || behavior.hold || p.outcome === 'customerCancel') return undefined
    return {
      transactionId: p.id,
      cardBatchId: 7,
      status: p.outcome === 'decline' ? 'DECLINED' : 'APPROVED',
      type: 'purchase',
      amount: p.amount / 100,
      currency: 'CAD',
      cardType: p.card === 'INTERAC' ? 'IN' : 'VI',
      approvalCode: 'HC1234',
      cardNumber: p.card === 'INTERAC' ? '4506449933' : '4124999990',
      invoiceNumber: p.invoice
    }
  }
  const make = (): HelcimAdapter => {
    const a = new HelcimAdapter(
      fakeHttp(async (req) => {
        const url = new URL(req.url)
        const path = url.pathname.replace(/^\/v2/, '')
        const body = req.json as any
        if (req.method === 'GET' && path === '/card-transactions') {
          const p = ps.get(url.searchParams.get('invoiceNumber')!)
          const r = p ? row(p) : undefined
          return res(200, r ? [r] : [])
        }
        if (req.method === 'POST' && /^\/devices\/[A-Z0-9]{4}\/payment\/purchase$/.test(path)) {
          if (body.currency !== 'CAD' || typeof body.transactionAmount !== 'number')
            throw new Error(
              'Helcim fixture: purchase needs currency CAD and a numeric transactionAmount'
            )
          if (behavior.fault === 'dropBeforeProcessing') {
            behavior.fault = undefined
            drop()
          }
          ps.set(body.invoiceNumber, {
            invoice: body.invoiceNumber,
            amount: Math.round(body.transactionAmount * 100),
            polls: 0,
            card: behavior.cardKind,
            outcome: behavior.outcome,
            id: ++n
          })
          if (behavior.fault === 'timeoutAfterProcessing') {
            behavior.fault = undefined
            timeout()
          }
          return res(202, null)
        }
        if (
          req.method === 'POST' &&
          /\/payment\/refund$/.test(path) &&
          path.startsWith('/devices/')
        ) {
          refunds.push({ amountCents: Math.round(body.transactionAmount * 100), cardPresent: true })
          return res(202, null)
        }
        if (req.method === 'POST' && path === '/payment/refund') {
          if (!req.headers?.['idempotency-key'])
            throw new Error('Helcim fixture: idempotency-key header is required')
          refunds.push({ amountCents: Math.round(body.amount * 100), cardPresent: false })
          return res(200, {
            transactionId: ++n,
            status: behavior.refundDeclines ? 'DECLINED' : 'APPROVED',
            type: 'refund'
          })
        }
        if (req.method === 'GET' && /\/ping$/.test(path)) return res(202, null)
        throw new Error(`Helcim fixture: undocumented call ${req.method} ${path}`)
      })
    )
    a.configure({
      environment: 'sandbox',
      settings: { deviceCode: 'DY6L' },
      secrets: { apiToken: 'helcim_fixture' }
    })
    h.adapter = a
    return a
  }
  make()
  return h
}
