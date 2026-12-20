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
 * Square Terminal API (Canada, CAD). OAuth access token comes from the Vantis portal.
 *
 * Docs used:
 *  - Overview/payments: https://developer.squareup.com/docs/terminal-api/square-terminal-payments
 *  - Refunds (Interac): https://developer.squareup.com/docs/terminal-api/square-terminal-refunds
 *  - Endpoints:         https://developer.squareup.com/reference/square/terminal-api
 *  - Device codes:      https://developer.squareup.com/reference/square/devices-api/create-device-code
 *  - Payment details:   https://developer.squareup.com/reference/square/payments-api/get-payment
 *  - Sandbox devices:   https://developer.squareup.com/docs/devtools/sandbox/testing
 */
const SQUARE_PROD = 'https://connect.squareup.com/v2'
// VERIFY: sandbox v2 base URL is not stated on the pages read (OAuth host is connect.squareupsandbox.com): https://developer.squareup.com/docs/devtools/sandbox/testing
const SQUARE_SANDBOX = 'https://connect.squareupsandbox.com/v2'
// https://developer.squareup.com/reference/square/terminal-api/create-terminal-checkout (header shows API version 2026-12-16)
const SQUARE_VERSION = '2026-12-16'
const CURRENCY = 'CAD'

/** The ONLY place cents become Square Money: integer smallest unit + currency (CAD 2610 = $26.10). */
export function toSquareMoney(cents: number): { amount: number; currency: string } {
  if (!Number.isInteger(cents) || cents <= 0) throw new Error(`Invalid amount in cents: ${cents}`)
  return { amount: cents, currency: CURRENCY }
}

export class SquareAdapter implements TerminalAdapter {
  readonly id = 'square' as const
  private token = ''
  private deviceId = ''
  private locationId = ''
  private base = SQUARE_PROD

  constructor(private readonly http: HttpClient = nodeHttpClient) {}

  capabilities(): Capabilities {
    return {
      // CancelPayment only applies to APPROVED (delayed-capture) payments and our checkouts autocomplete.
      // https://developer.squareup.com/reference/square/payments-api/cancel-payment
      supportsVoid: false,
      supportsPartialRefund: true,
      cardPresentOnlyInteracRefund: true, // CardPaymentDetails.refund_requires_card_presence
      supportsCancel: true,
      supportsTip: false,
      printsOwnReceipt: true, // checkout skip_receipt_screen=false: terminal offers its own receipt
      connection: 'cloud',
      notFoundIsDefinitive: true,
      maxWaitMs: 310_000, // checkout deadline default and max PT5M
      label: 'Square Terminal',
      hardware: ['Square Terminal']
    }
  }

  configure(cfg: AdapterConfig): void {
    this.token = cfg.secrets.accessToken ?? ''
    this.deviceId = cfg.settings.deviceId ?? ''
    this.locationId = cfg.settings.locationId ?? ''
    this.base = cfg.environment === 'sandbox' ? SQUARE_SANDBOX : SQUARE_PROD
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    json?: unknown,
    mutating = method === 'POST'
  ): Promise<HttpResponse> {
    if (!this.token)
      throw new RequestRejectedError(
        'Square is not connected. Connect Square in Settings > Payments.',
        'no_token'
      )
    const res = await send(
      this.http,
      {
        method,
        url: `${this.base}${path}`,
        headers: { Authorization: `Bearer ${this.token}`, 'Square-Version': SQUARE_VERSION },
        json
      },
      { mutating }
    )
    if (res.status >= 500) {
      if (mutating) throw new AmbiguousOutcomeError(`Square returned ${res.status}`)
      throw new RequestRejectedError(`Square returned ${res.status}`, 'server', true)
    }
    return res
  }

  private rejectIf(res: HttpResponse): void {
    if (res.status >= 200 && res.status < 300 && !res.body?.errors?.length) return
    const e = res.body?.errors?.[0] ?? {}
    throw new RequestRejectedError(e.detail ?? `Square error ${res.status}`, e.code, false)
  }

  // ------------------------------------------------------------------ pairing (device code)

  async pair(input: PairInput): Promise<PairResult> {
    try {
      if (input.step === 'check') {
        // VERIFY: GET /v2/devices/codes/{id} and the PAIRED status value: https://developer.squareup.com/reference/square/devices-api/get-device-code
        const r = await this.call('GET', `/devices/codes/${input.deviceCodeId}`)
        this.rejectIf(r)
        const dc = r.body.device_code
        if (dc.status === 'PAIRED' && dc.device_id)
          return {
            ok: true,
            message: 'Terminal paired.',
            settings: { deviceId: dc.device_id, locationId: dc.location_id ?? this.locationId }
          }
        return {
          ok: false,
          message: `Waiting for the terminal. Enter code ${dc.code} on the Square Terminal.`
        }
      }
      const r = await this.call('POST', '/devices/codes', {
        idempotency_key: input.idempotencyKey,
        device_code: {
          name: input.name || 'Vantis register',
          product_type: 'TERMINAL_API',
          location_id: input.locationId
        }
      })
      this.rejectIf(r)
      const dc = r.body.device_code
      return {
        ok: false,
        message: `Enter code ${dc.code} on the Square Terminal within 5 minutes, then press Check.`,
        settings: { deviceCodeId: dc.id, pairCode: dc.code, locationId: input.locationId }
      }
    } catch (e) {
      return { ok: false, message: (e as Error).message }
    }
  }

  async testConnection(): Promise<TerminalStatus> {
    if (!this.deviceId) return { connected: false, message: 'No terminal paired.' }
    try {
      const r = await this.call('GET', '/locations', undefined, false)
      this.rejectIf(r)
      return {
        connected: true,
        label: `Square Terminal ${this.deviceId.slice(0, 8)}`,
        message: 'Connected to Square. The terminal answers when a payment is sent.'
      }
    } catch (e) {
      return { connected: false, message: (e as Error).message }
    }
  }

  // ------------------------------------------------------------------ charge

  async startCharge(req: ChargeRequest): Promise<StartResult> {
    if (!this.deviceId) throw new RequestRejectedError('No terminal paired.', 'no_device')
    const r = await this.call('POST', '/terminals/checkouts', {
      idempotency_key: req.idempotencyKey,
      checkout: {
        amount_money: toSquareMoney(req.amountCents),
        reference_id: req.reference,
        // Vantis applies its own surcharge rule; never let the terminal add one.
        // VERIFY: allow_auto_card_surcharge is Beta: https://developer.squareup.com/reference/square/objects/DeviceCheckoutOptions
        device_options: {
          device_id: this.deviceId,
          skip_receipt_screen: false,
          allow_auto_card_surcharge: false
        }
      }
    })
    this.rejectIf(r)
    return { requestRef: r.body.checkout.id }
  }

  async getCharge(ref: LookupRef): Promise<ProviderTxn> {
    let checkout: any
    if (ref.requestRef) {
      const r = await this.call('GET', `/terminals/checkouts/${ref.requestRef}`)
      this.rejectIf(r)
      checkout = r.body.checkout
    } else {
      // VERIFY: search filter shape (device_id/status/created_at): https://developer.squareup.com/reference/square/terminal-api/search-terminal-checkouts
      const r = await this.call('POST', '/terminals/checkouts/search', {
        query: { filter: { device_id: this.deviceId } },
        limit: 100
      })
      this.rejectIf(r)
      const found = (r.body.checkouts ?? []).find((c: any) => c.reference_id === ref.reference)
      if (!found) return { status: 'NOT_FOUND' }
      // Read the full, current checkout by id (search results can be partial).
      const full = await this.call('GET', `/terminals/checkouts/${found.id}`)
      this.rejectIf(full)
      checkout = full.body.checkout
    }
    const raw = scrub({
      id: checkout.id,
      status: checkout.status,
      cancel_reason: checkout.cancel_reason
    })
    switch (checkout.status) {
      case 'PENDING':
      case 'IN_PROGRESS':
      case 'CANCEL_REQUESTED':
        return { status: 'PENDING', requestRef: checkout.id, raw }
      case 'CANCELED':
        // https://developer.squareup.com/docs/terminal-api/square-terminal-payments : canceled checkouts hold no payment
        return {
          status: 'CANCELLED',
          requestRef: checkout.id,
          message: `Cancelled${checkout.cancel_reason ? ` (${checkout.cancel_reason})` : ''}. Not charged.`,
          raw
        }
      case 'COMPLETED': {
        const paymentId = checkout.payment_ids?.[0]
        if (!paymentId) return { status: 'PENDING', requestRef: checkout.id, raw }
        const p = await this.call('GET', `/payments/${paymentId}`)
        this.rejectIf(p)
        const pay = p.body.payment
        if (pay.status === 'COMPLETED' || pay.status === 'APPROVED')
          return {
            status: 'APPROVED',
            requestRef: checkout.id,
            providerTxnId: pay.id,
            amountCents: pay.total_money?.amount ?? pay.amount_money?.amount,
            card: this.cardFrom(pay),
            raw: scrub({ ...(raw as object), payment: { id: pay.id, status: pay.status } })
          }
        return {
          status: 'DECLINED',
          requestRef: checkout.id,
          providerTxnId: pay.id,
          message: `Payment ${pay.status}`,
          raw
        }
      }
      default:
        return { status: 'PENDING', requestRef: checkout.id, raw }
    }
  }

  async cancelCharge(ref: { requestRef?: string }): Promise<void> {
    if (!ref.requestRef) throw new RequestRejectedError('Nothing to cancel yet.', 'no_ref')
    const r = await this.call('POST', `/terminals/checkouts/${ref.requestRef}/cancel`)
    this.rejectIf(r)
  }

  async voidCharge(): Promise<ProviderTxn> {
    throw new RequestRejectedError(
      'Square Terminal payments are refunded, not voided.',
      'void_unsupported'
    )
  }

  // ------------------------------------------------------------------ refunds

  async startRefund(req: RefundRequest): Promise<StartResult> {
    if (req.cardPresent) {
      // https://developer.squareup.com/reference/square/terminal-api/create-terminal-refund : payment_id, amount_money, reason, device_id required
      const r = await this.call('POST', '/terminals/refunds', {
        idempotency_key: req.idempotencyKey,
        refund: {
          payment_id: req.originalRef,
          amount_money: toSquareMoney(req.amountCents),
          reason: req.reason ?? 'Refund',
          device_id: this.deviceId
        }
      })
      this.rejectIf(r)
      return { requestRef: r.body.refund.id }
    }
    // Non-Interac cards use the Refunds API: https://developer.squareup.com/docs/terminal-api/square-terminal-refunds
    const r = await this.call('POST', '/refunds', {
      idempotency_key: req.idempotencyKey,
      payment_id: req.originalRef,
      amount_money: toSquareMoney(req.amountCents),
      reason: req.reason ?? 'Refund'
    })
    this.rejectIf(r)
    // VERIFY: Refund.status enum (PENDING | COMPLETED | REJECTED | FAILED): https://developer.squareup.com/reference/square/objects/PaymentRefund
    const st = r.body.refund.status
    return {
      requestRef: `refund:${r.body.refund.id}`,
      immediate:
        st === 'REJECTED' || st === 'FAILED'
          ? { status: 'DECLINED', message: `Refund ${st}` }
          : { status: 'APPROVED', providerTxnId: r.body.refund.id }
    }
  }

  async getRefund(ref: LookupRef): Promise<ProviderTxn> {
    if (!ref.requestRef) return { status: 'NOT_FOUND' }
    if (ref.requestRef.startsWith('refund:')) {
      const r = await this.call('GET', `/refunds/${ref.requestRef.slice(7)}`)
      this.rejectIf(r)
      const st = r.body.refund.status
      if (st === 'COMPLETED' || st === 'PENDING')
        return { status: 'APPROVED', providerTxnId: r.body.refund.id }
      return { status: 'DECLINED', message: `Refund ${st}` }
    }
    const r = await this.call('GET', `/terminals/refunds/${ref.requestRef}`)
    this.rejectIf(r)
    const t = r.body.refund
    const raw = scrub({ id: t.id, status: t.status, cancel_reason: t.cancel_reason })
    if (t.status === 'COMPLETED')
      return { status: 'APPROVED', providerTxnId: t.refund_id ?? t.id, requestRef: t.id, raw }
    if (t.status === 'CANCELED')
      return {
        status: 'CANCELLED',
        requestRef: t.id,
        message: 'Refund cancelled. Nothing was refunded.',
        raw
      }
    return { status: 'PENDING', requestRef: t.id, raw }
  }

  async cancelRefund(ref: { requestRef?: string }): Promise<void> {
    if (!ref.requestRef || ref.requestRef.startsWith('refund:')) return
    const r = await this.call('POST', `/terminals/refunds/${ref.requestRef}/cancel`) // only while PENDING
    this.rejectIf(r)
  }

  // ------------------------------------------------------------------ card details

  private cardFrom(pay: any): CardInfo {
    const cd = pay.card_details ?? {}
    const card = cd.card ?? {}
    // card_type is not reliable for Interac (docs show CREDIT with brand INTERAC): trust the brand first.
    let kind: CardInfo['cardKind'] = 'UNKNOWN'
    if (card.card_brand === 'INTERAC') kind = 'INTERAC'
    else if (card.card_type === 'DEBIT') kind = 'DEBIT'
    else if (card.card_type === 'CREDIT') kind = 'CREDIT'
    const emv: Record<string, string> = {}
    if (cd.application_cryptogram) emv.application_cryptogram = cd.application_cryptogram
    if (cd.verification_method) emv.verification_method = cd.verification_method
    if (cd.verification_results) emv.verification_results = cd.verification_results
    return {
      brand: card.card_brand,
      last4: card.last_4,
      entryMethod: cd.entry_method,
      authCode: cd.auth_result_code,
      aid: cd.application_identifier,
      applicationLabel: cd.application_name,
      cardKind: kind,
      emv
    }
  }
}
