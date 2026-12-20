/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import { send } from '../core/adapterBase'
import { nodeHttpClient, type HttpClient, type HttpResponse } from '../core/http'
import { scrub } from '../core/scrub'
import {
  AmbiguousOutcomeError,
  RequestRejectedError,
  type AdapterConfig,
  type Capabilities,
  type CardInfo,
  type ChargeRequest,
  type LookupRef,
  type PairInput,
  type PairResult,
  type ProviderTxn,
  type RefundRequest,
  type StartResult,
  type TerminalAdapter,
  type TerminalStatus
} from '../core/types'

/**
 * Helcim Smart Terminal, Payment Hardware API ("API mode").
 * Docs: https://devdocs.helcim.com/docs/overview-of-payment-hardware-api ,
 *       https://devdocs.helcim.com/reference/startpurchase , /startrefund , /getcardtransactions , /refund
 *
 * Helcim's device API is fire-and-forget: POST returns 202 and the result is only delivered by webhook.
 * A desktop POS has no public URL, so we poll GET /card-transactions filtered by invoiceNumber, which we
 * set to our own reference on the purchase request.
 */
const HELCIM_BASE = 'https://api.helcim.com/v2' // https://devdocs.helcim.com/docs/overview-of-helcim-api
const CURRENCY = 'CAD'

/**
 * The ONLY place cents become Helcim's amount: a JSON number in dollars
 * (https://devdocs.helcim.com/reference/startpurchase : transactionAmount is a number).
 */
export function toHelcimAmount(cents: number): number {
  if (!Number.isInteger(cents) || cents <= 0) throw new Error(`Invalid amount in cents: ${cents}`)
  return Math.round(cents) / 100
}

const CARD_BRAND: Record<string, string> = {
  VI: 'Visa',
  MC: 'Mastercard',
  AX: 'Amex',
  DI: 'Discover',
  DCI: 'Diners',
  JCB: 'JCB',
  UP: 'UnionPay',
  IN: 'Interac',
  DB: 'Debit'
}

export class HelcimAdapter implements TerminalAdapter {
  readonly id = 'helcim' as const
  private token = ''
  private code = ''
  private ip = '127.0.0.1'

  constructor(private readonly http: HttpClient = nodeHttpClient) {}

  capabilities(): Capabilities {
    return {
      supportsVoid: false, // VERIFY: reverse scope unconfirmed and it is Payment API only: https://devdocs.helcim.com/reference/reverse
      supportsPartialRefund: true,
      cardPresentOnlyInteracRefund: true, // https://devdocs.helcim.com/docs/initiating-a-refund-transaction : debit refunds are in person
      supportsCancel: false, // no cancel endpoint documented (cancels only arrive as the terminalCancel webhook)
      supportsTip: false,
      printsOwnReceipt: true,
      connection: 'cloud',
      notFoundIsDefinitive: false, // a pending device request has no card transaction yet, so "not found" proves nothing
      maxWaitMs: 150_000,
      label: 'Helcim Smart Terminal',
      hardware: ['Helcim Smart Terminal', 'Helcim Card Reader']
    }
  }

  configure(cfg: AdapterConfig): void {
    this.token = cfg.secrets.apiToken ?? ''
    this.code = (cfg.settings.deviceCode ?? '').toUpperCase()
    // VERIFY: ipAddress is required on Payment API refunds ("for fraud detection"): https://devdocs.helcim.com/reference/refund
    this.ip = cfg.settings.publicIp || '127.0.0.1'
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    json?: unknown,
    headers: Record<string, string> = {},
    mutating = method === 'POST'
  ): Promise<HttpResponse> {
    if (!this.token) throw new RequestRejectedError('Helcim API token is not set.', 'no_token')
    const res = await send(
      this.http,
      {
        method,
        url: `${HELCIM_BASE}${path}`,
        headers: { 'api-token': this.token, ...headers },
        json
      },
      { mutating }
    )
    if (res.status === 429)
      throw new RequestRejectedError(
        'Helcim rate limit reached. Try again shortly.',
        'rate_limit',
        true
      )
    if (res.status >= 500) {
      if (mutating) throw new AmbiguousOutcomeError(`Helcim returned ${res.status}`)
      throw new RequestRejectedError(`Helcim returned ${res.status}`, 'server', true)
    }
    return res
  }

  private rejectIf(res: HttpResponse): void {
    if (res.status >= 200 && res.status < 300) return
    // https://devdocs.helcim.com/reference/startpurchase : 403 Unauthorized, 404 Device Not Found, 409 Device Not Listening
    const msg =
      res.status === 409
        ? 'The terminal is not listening. Turn it on, log in, and switch it to pairing (API) mode.'
        : res.status === 404
          ? 'Helcim cannot find that terminal code.'
          : res.status === 403
            ? 'The Helcim API token is not allowed to do this.'
            : Array.isArray(res.body?.errors)
              ? res.body.errors.join('; ')
              : `Helcim error ${res.status}`
    throw new RequestRejectedError(msg, String(res.status), res.status === 409)
  }

  async pair(input: PairInput): Promise<PairResult> {
    const code = (input.deviceCode ?? '').trim().toUpperCase()
    if (!/^[A-Z0-9]{4}$/.test(code))
      return {
        ok: false,
        message: 'The terminal code is 4 letters or numbers, shown on the terminal in API mode.'
      }
    try {
      this.code = code
      const r = await this.call('GET', `/devices/${code}/ping`, undefined, {}, false)
      this.rejectIf(r) // 202: device shows a message on its screen
      return {
        ok: true,
        message: 'The terminal answered. It should show a message on its screen.',
        settings: { deviceCode: code }
      }
    } catch (e) {
      return { ok: false, message: (e as Error).message }
    }
  }

  async testConnection(): Promise<TerminalStatus> {
    if (!this.code) return { connected: false, message: 'No terminal code set.' }
    try {
      const r = await this.call('GET', `/devices/${this.code}/ping`, undefined, {}, false)
      this.rejectIf(r)
      return {
        connected: true,
        label: `Helcim terminal ${this.code}`,
        message: 'Terminal is listening'
      }
    } catch (e) {
      return {
        connected: false,
        label: `Helcim terminal ${this.code}`,
        message: (e as Error).message
      }
    }
  }

  private async findByInvoice(reference: string): Promise<any | undefined> {
    // https://devdocs.helcim.com/reference/getcardtransactions : filter by invoiceNumber
    const r = await this.call(
      'GET',
      `/card-transactions?invoiceNumber=${encodeURIComponent(reference)}`,
      undefined,
      {},
      false
    )
    this.rejectIf(r)
    const list: any[] = Array.isArray(r.body) ? r.body : []
    return list.find((t) => t.invoiceNumber === reference)
  }

  async startCharge(req: ChargeRequest): Promise<StartResult> {
    if (!this.code) throw new RequestRejectedError('No terminal code set.', 'no_device')
    // Device endpoints document no idempotency header, so guard with the invoice number: never send twice.
    const existing = await this.findByInvoice(req.reference)
    if (existing) return { requestRef: req.reference, immediate: this.txnFrom(existing) }
    const r = await this.call('POST', `/devices/${this.code}/payment/purchase`, {
      currency: CURRENCY,
      transactionAmount: toHelcimAmount(req.amountCents),
      invoiceNumber: req.reference
    })
    this.rejectIf(r)
    return { requestRef: req.reference }
  }

  private txnFrom(t: any): ProviderTxn {
    const raw = scrub(t)
    if (t.status === 'APPROVED')
      return {
        status: 'APPROVED',
        providerTxnId: String(t.transactionId),
        amountCents: Math.round(Number(t.amount) * 100),
        card: this.cardFrom(t),
        message: 'Approved',
        raw
      }
    if (t.status === 'DECLINED')
      return {
        status: 'DECLINED',
        providerTxnId: String(t.transactionId),
        message: 'Declined',
        raw
      }
    return { status: 'PENDING', raw }
  }

  private cardFrom(t: any): CardInfo {
    const num = String(t.cardNumber ?? '')
    // https://devdocs.helcim.com/reference/getcardtransaction : In Canada Interac debit returns cardType "DB"; enum also lists "IN"
    const kind: CardInfo['cardKind'] =
      t.cardType === 'IN' ? 'INTERAC' : t.cardType === 'DB' ? 'DEBIT' : 'CREDIT'
    return {
      brand: CARD_BRAND[t.cardType] ?? t.cardType,
      last4: num.slice(-4) || undefined,
      authCode: t.approvalCode,
      cardKind: kind
    }
  }

  async getCharge(ref: LookupRef): Promise<ProviderTxn> {
    const t = await this.findByInvoice(ref.reference)
    if (!t) return { status: 'NOT_FOUND' }
    return this.txnFrom(t)
  }

  async cancelCharge(): Promise<void> {
    throw new RequestRejectedError(
      'Helcim terminals are cancelled on the terminal itself.',
      'cancel_unsupported'
    )
  }

  async voidCharge(): Promise<ProviderTxn> {
    throw new RequestRejectedError(
      'Void is not supported for Helcim terminal payments. Refund instead.',
      'void_unsupported'
    )
  }

  async startRefund(req: RefundRequest): Promise<StartResult> {
    const original = Number(req.originalRef)
    if (!Number.isInteger(original))
      throw new RequestRejectedError('Original transaction id is invalid.', 'bad_ref')
    if (req.cardPresent) {
      // https://devdocs.helcim.com/reference/startrefund : debit refund on the device, card present
      const r = await this.call('POST', `/devices/${this.code}/payment/refund`, {
        transactionAmount: toHelcimAmount(req.amountCents),
        originalTransactionId: original
      })
      this.rejectIf(r)
      // VERIFY: the device refund has no reference we can poll by; the result is only a webhook. See getRefund.
      return { requestRef: `device:${req.idempotencyKey}` }
    }
    // https://devdocs.helcim.com/reference/refund : credit refunds via the Payment API, idempotency-key header required
    const r = await this.call(
      'POST',
      '/payment/refund',
      {
        originalTransactionId: original,
        amount: toHelcimAmount(req.amountCents),
        ipAddress: this.ip
      },
      { 'idempotency-key': req.idempotencyKey }
    )
    this.rejectIf(r)
    const ok = r.body?.status === 'APPROVED'
    return {
      requestRef: `api:${req.idempotencyKey}`,
      immediate: ok
        ? { status: 'APPROVED', providerTxnId: String(r.body.transactionId), raw: scrub(r.body) }
        : { status: 'DECLINED', message: 'Refund declined', raw: scrub(r.body) }
    }
  }

  async getRefund(ref: LookupRef): Promise<ProviderTxn> {
    // Device refunds cannot be looked up (no reference, result by webhook only). The engine will leave it UNKNOWN
    // and a Manager confirms from the terminal receipt.
    if (ref.requestRef?.startsWith('device:')) return { status: 'NOT_FOUND' }
    return { status: 'NOT_FOUND' }
  }
}
