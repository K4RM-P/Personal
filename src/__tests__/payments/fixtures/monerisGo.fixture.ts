/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import { MonerisGoAdapter } from '../../../main/payment/adapters/monerisGo'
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
 * Recorded-shape fake of Moneris Go Cloud, following developer.moneris.com/moneris-go/docs/:
 * cloud-integration (validation response + receiptUrl), purchase-api, idempotent-request (5202 / 5206),
 * transaction-response-codes (5207 approved, 5450 declined, 5451 cancelled by terminal).
 */
type T = {
  key: string
  action: string
  amount: number
  polls: number
  card: 'CREDIT' | 'INTERAC'
  outcome: Behavior['outcome']
  txn: string
  order: string
  done: boolean
}

export function monerisHarness(): Harness {
  const behavior = defaultBehavior()
  const ts = new Map<string, T>()
  const refunds: RefundCall[] = []
  let voids = 0
  let n = 0
  const h: Harness = {
    id: 'moneris_go',
    behavior,
    adapter: undefined as never,
    charges: () => [...ts.values()].filter((t) => t.action === 'purchase').length,
    refunds: () => refunds,
    voids: () => voids,
    amountFor: () => 12345,
    restart: () => make()
  }
  const finalReceipt = (t: T, dup = false): any => {
    const approved = t.outcome === 'approve'
    const base: any = {
      completed: 'true',
      statusCode: approved ? (dup ? '5206' : '5207') : t.outcome === 'decline' ? '5450' : '5451',
      status: approved ? 'Approved' : t.outcome === 'decline' ? 'Declined' : 'Canceled by terminal',
      responseCode: approved ? '027' : t.outcome === 'decline' ? '051' : null,
      totalAmount: String(t.amount),
      terminalId: 'EC123456'
    }
    if (approved)
      Object.assign(base, {
        transactionId: t.txn,
        approvedAmount: String(t.amount),
        authCode: 'MG1234',
        iso: '01',
        cardType: t.card === 'INTERAC' ? 'P' : 'V',
        cardName: t.card === 'INTERAC' ? 'INTERAC' : 'VISA',
        tenderType: t.card === 'INTERAC' ? 'Debit' : 'Credit',
        maskedPan: '450228*****0007',
        formFactor: 'chip'
      })
    return { receipt: base }
  }
  const make = (): MonerisGoAdapter => {
    const a = new MonerisGoAdapter(
      fakeHttp(async (req) => {
        if (req.method === 'GET') {
          const key = new URL(req.url).searchParams.get('k')!
          const t = ts.get(key)!
          t.polls++
          if (t.polls < 2 || behavior.hold)
            return res(200, { receipt: { completed: 'false', statusCode: '5201' } })
          t.done = true
          return res(200, finalReceipt(t))
        }
        const b = req.json as any
        if (b.apiVersion !== '3.0' || !b.storeId || !b.apiToken || !b.istConfigCode)
          throw new Error('Moneris fixture: cloud envelope fields missing')
        const r = b.data.request[0]
        if (r.action === 'getDeviceInfo')
          return res(200, { receipt: { completed: 'true', hardwareSn: 'GO123' } })
        if (typeof r.totalAmount !== 'string' && r.action !== 'void')
          throw new Error('Moneris fixture: totalAmount must be a string of cents')
        if (r.action === 'void') {
          voids++
          return res(200, {
            receipt: {
              completed: 'true',
              statusCode: '5207',
              status: 'Approved',
              responseCode: '027'
            }
          })
        }
        const existing = ts.get(r.idempotencyKey)
        if (existing) {
          if (
            r.action !== existing.action ||
            (r.totalAmount && Number(r.totalAmount) !== existing.amount)
          )
            return res(200, {
              receipt: { errorDetails: [{ errorCode: '5915', message: 'Duplicate value' }] }
            })
          // idempotent-request.md: completed original -> 5206 with the original record
          return res(200, finalReceipt(existing, true))
        }
        if (behavior.fault === 'dropBeforeProcessing') {
          behavior.fault = undefined
          drop()
        }
        const t: T = {
          key: r.idempotencyKey,
          action: r.action,
          amount: Number(r.totalAmount),
          polls: 0,
          card: behavior.cardKind,
          outcome:
            r.action === 'refund'
              ? behavior.refundDeclines
                ? 'decline'
                : 'approve'
              : behavior.outcome,
          txn: `T${++n}`,
          order: r.orderId,
          done: false
        }
        ts.set(t.key, t)
        if (r.action === 'refund')
          refunds.push({ amountCents: t.amount, cardPresent: behavior.cardKind === 'INTERAC' })
        if (behavior.fault === 'timeoutAfterProcessing') {
          behavior.fault = undefined
          timeout()
        }
        return res(200, {
          receipt: {
            completed: 'false',
            statusCode: '5201',
            cloudTicket: `ct${n}`,
            receiptUrl: `https://ippostest.moneris.com/receipt?k=${t.key}`
          }
        })
      })
    )
    a.configure({
      environment: 'sandbox',
      settings: { storeId: 'store1', terminalId: 'EC123456', istConfigCode: 'IST1' },
      secrets: { apiToken: 'moneris_fixture' }
    })
    h.adapter = a
    return a
  }
  make()
  return h
}
