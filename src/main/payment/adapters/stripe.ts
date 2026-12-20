/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import { send } from '../core/adapterBase'
import { encodeForm, nodeHttpClient, type HttpClient, type HttpResponse } from '../core/http'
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
import { scrub } from '../core/scrub'

/**
 * Stripe Terminal, SERVER-DRIVEN integration (no Terminal SDK), Canada, CAD.
 * Readers: BBPOS WisePOS E, Stripe Reader S700 / S710.
 *
 * Docs used:
 *  - Server-driven flow:   https://docs.stripe.com/terminal/payments/collect-card-payment?terminal-sdk-platform=server-driven
 *  - Canada / Interac:     https://docs.stripe.com/terminal/payments/regional?integration-country=CA
 *  - Readers API:          https://docs.stripe.com/api/terminal/readers
 *  - Idempotency:          https://docs.stripe.com/api/idempotent_requests
 *  - Simulated reader:     https://docs.stripe.com/terminal/references/testing
 *  - Charge details:       https://docs.stripe.com/api/charges/object (payment_method_details.interac_present)
 *
 * Credentials: a restricted API key (rk_...) pasted by the Manager, stored via safeStorage.
 */

const STRIPE_BASE = 'https://api.stripe.com' // https://docs.stripe.com/api
// https://docs.stripe.com/terminal/payments/regional?integration-country=CA : CA transactions are CAD only
const CURRENCY = 'cad'
// https://docs.stripe.com/terminal/payments/regional?integration-country=CA : both are required for Interac
const PAYMENT_METHOD_TYPES = ['card_present', 'interac_present']

/**
 * The ONLY place cents become Stripe's amount. https://docs.stripe.com/api/payment_intents/create :
 * "amount" is an integer in the smallest currency unit, which for CAD is cents.
 */
export function toStripeAmount(cents: number): number {
  if (!Number.isInteger(cents) || cents <= 0) throw new Error(`Invalid amount in cents: ${cents}`)
  return cents
}

export class StripeAdapter implements TerminalAdapter {
  readonly id = 'stripe' as const
  private apiKey = ''
  private readerId = ''
  private simulated = false
  /** Simulated reader card type (https://docs.stripe.com/terminal/references/testing). */
  private simCard: 'card_present' | 'interac_present' = 'card_present'

  constructor(private readonly http: HttpClient = nodeHttpClient) {}

  capabilities(): Capabilities {
    return {
      supportsVoid: false, // Interac is auto-captured and cannot be voided; refund instead (regional?integration-country=CA)
      supportsPartialRefund: true, // https://docs.stripe.com/api/refunds/create (amount)
      cardPresentOnlyInteracRefund: true, // Interac refunds only via reader refund_payment (regional?integration-country=CA)
      supportsCancel: true, // POST /v1/terminal/readers/{id}/cancel_action
      supportsTip: false,
      printsOwnReceipt: false, // https://docs.stripe.com/terminal/features/receipts : POS must offer a receipt
      connection: 'cloud',
      notFoundIsDefinitive: true,
      maxWaitMs: 180_000,
      label: 'Stripe Terminal',
      hardware: ['BBPOS WisePOS E', 'Stripe Reader S700', 'Stripe Reader S710']
    }
  }

  configure(cfg: AdapterConfig): void {
    this.apiKey = cfg.secrets.apiKey ?? ''
    this.readerId = cfg.settings.readerId ?? ''
    this.simulated = cfg.settings.simulated === 'true'
    this.simCard = cfg.settings.simCard === 'interac_present' ? 'interac_present' : 'card_present'
  }

  // ------------------------------------------------------------------ http

  private async call(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
    idem?: string,
    mutating = method === 'POST'
  ): Promise<HttpResponse> {
    if (!this.apiKey) throw new RequestRejectedError('Stripe key is not set.', 'no_key')
    const headers: Record<string, string> = { Authorization: `Bearer ${this.apiKey}` }
    if (idem) headers['Idempotency-Key'] = idem
    const res = await send(
      this.http,
      { method, url: `${STRIPE_BASE}${path}`, headers, form: body ? encodeForm(body) : undefined },
      { mutating }
    )
    if (res.status >= 500) {
      if (mutating) throw new AmbiguousOutcomeError(`Stripe returned ${res.status}`)
      throw new RequestRejectedError(`Stripe returned ${res.status}`, 'server', true)
    }
    return res
  }

  private errOf(res: HttpResponse): { code?: string; message: string; type?: string } {
    const e = res.body?.error ?? {}
    return { code: e.code, message: e.message ?? `Stripe error ${res.status}`, type: e.type }
  }

  private rejectIf(res: HttpResponse): void {
    if (res.status >= 200 && res.status < 300) return
    const e = this.errOf(res)
    // https://docs.stripe.com/terminal/payments/collect-card-payment : terminal_reader_busy / _offline / _timeout, intent_invalid_state
    if (e.code === 'terminal_reader_timeout') throw new AmbiguousOutcomeError(e.message) // "may be a false negative"
    throw new RequestRejectedError(e.message, e.code, e.code === 'terminal_reader_busy')
  }

  // ------------------------------------------------------------------ pairing

  async pair(input: PairInput): Promise<PairResult> {
    try {
      let location = input.locationId?.trim()
      if (!location) {
        // https://docs.stripe.com/terminal/payments/regional?integration-country=CA : POST /v1/terminal/locations
        const loc = await this.call('POST', '/v1/terminal/locations', {
          display_name: input.displayName || 'Pharmacy',
          address: {
            line1: input.line1,
            city: input.city,
            state: input.state || 'ON',
            country: 'CA',
            postal_code: input.postalCode
          }
        })
        this.rejectIf(loc)
        location = loc.body.id
      }
      // https://docs.stripe.com/api/terminal/readers/create : registration_code, location, label
      const reg = await this.call('POST', '/v1/terminal/readers', {
        registration_code: input.registrationCode,
        location,
        label: input.label || 'Vantis register'
      })
      this.rejectIf(reg)
      const deviceType: string = reg.body.device_type ?? ''
      return {
        ok: true,
        message: `Reader ${reg.body.label ?? reg.body.id} registered.`,
        settings: {
          readerId: reg.body.id,
          locationId: String(location),
          simulated: String(deviceType.startsWith('simulated_'))
        }
      }
    } catch (e) {
      return { ok: false, message: (e as Error).message }
    }
  }

  async testConnection(): Promise<TerminalStatus> {
    if (!this.readerId)
      return { connected: false, message: 'No reader registered. Use the pairing wizard.' }
    try {
      const res = await this.call('GET', `/v1/terminal/readers/${this.readerId}`)
      this.rejectIf(res)
      // https://docs.stripe.com/api/terminal/readers/object : status online | offline
      const online = res.body.status === 'online'
      return {
        connected: online,
        label: `${res.body.label ?? res.body.id} (${res.body.device_type})`,
        message: online ? 'Reader is online' : 'Reader is offline'
      }
    } catch (e) {
      return { connected: false, message: (e as Error).message }
    }
  }

  // ------------------------------------------------------------------ charge

  private piParams(req: {
    amountCents: number
    reference: string
    idempotencyKey: string
  }): Record<string, unknown> {
    return {
      amount: toStripeAmount(req.amountCents),
      currency: CURRENCY,
      allowed_payment_method_types: PAYMENT_METHOD_TYPES,
      // Interac needs automatic capture: https://docs.stripe.com/terminal/payments/regional?integration-country=CA
      capture_method: 'automatic',
      metadata: { vp_key: req.idempotencyKey, vp_ref: req.reference }
    }
  }

  async startCharge(req: ChargeRequest): Promise<StartResult> {
    if (!this.readerId) throw new RequestRejectedError('No reader registered.', 'no_reader')
    const pi = await this.call(
      'POST',
      '/v1/payment_intents',
      this.piParams(req),
      `${req.idempotencyKey}-pi`
    )
    this.rejectIf(pi)
    const piId: string = pi.body.id
    let proc: HttpResponse
    try {
      // https://docs.stripe.com/api/terminal/readers/process_payment_intent
      proc = await this.call(
        'POST',
        `/v1/terminal/readers/${this.readerId}/process_payment_intent`,
        { payment_intent: piId, process_config: { enable_customer_cancellation: true } },
        `${req.idempotencyKey}-proc`
      )
    } catch (e) {
      if (e instanceof AmbiguousOutcomeError) throw new AmbiguousOutcomeError(e.message, piId)
      throw e
    }
    try {
      this.rejectIf(proc)
    } catch (e) {
      // PaymentIntent exists but never reached the reader: nothing can be charged. Clean up.
      if (e instanceof RequestRejectedError) await this.cancelPi(piId).catch(() => undefined)
      throw e
    }
    if (this.simulated) {
      // https://docs.stripe.com/terminal/references/testing : simulated reader needs an explicit presentment
      await this.call(
        'POST',
        `/v1/test_helpers/terminal/readers/${this.readerId}/present_payment_method`,
        {
          type: this.simCard
        }
      ).catch(() => undefined)
    }
    return { requestRef: piId, providerTxnId: piId }
  }

  private async cancelPi(piId: string): Promise<HttpResponse> {
    // VERIFY: POST /v1/payment_intents/{id}/cancel is linked from collect-card-payment but its params page was not read
    //         https://docs.stripe.com/api/payment_intents/cancel
    return this.call('POST', `/v1/payment_intents/${piId}/cancel`)
  }

  async getCharge(ref: LookupRef): Promise<ProviderTxn> {
    let piId = ref.requestRef
    if (!piId) {
      // The PaymentIntent create may or may not have landed. Replaying it with the SAME Idempotency-Key
      // returns the original (https://docs.stripe.com/api/idempotent_requests). If it never landed this
      // just creates an unprocessed PaymentIntent, which cannot charge anyone.
      const pi = await this.call(
        'POST',
        '/v1/payment_intents',
        this.piParams({
          amountCents: ref.amountCents,
          reference: ref.reference,
          idempotencyKey: ref.idempotencyKey
        }),
        `${ref.idempotencyKey}-pi`
      )
      this.rejectIf(pi)
      piId = pi.body.id as string
    }
    const res = await this.call('GET', `/v1/payment_intents/${piId}?expand%5B%5D=latest_charge`)
    this.rejectIf(res)
    const pi = res.body
    const raw = scrub({ id: pi.id, status: pi.status, amount: pi.amount })
    switch (pi.status) {
      case 'succeeded':
      case 'requires_capture': // not expected with capture_method=automatic; treated as authorised
        return {
          status: 'APPROVED',
          providerTxnId: pi.id,
          requestRef: pi.id,
          amountCents: pi.amount,
          card: this.cardFrom(pi.latest_charge),
          message: 'Approved',
          raw
        }
      case 'canceled':
        return {
          status: 'CANCELLED',
          providerTxnId: pi.id,
          requestRef: pi.id,
          message: 'Cancelled. Not charged.',
          raw
        }
      case 'processing':
        return { status: 'PENDING', providerTxnId: pi.id, requestRef: pi.id, raw }
    }
    // requires_payment_method / requires_confirmation / requires_action: look at what the reader is doing.
    const reader = await this.call('GET', `/v1/terminal/readers/${this.readerId}`)
    this.rejectIf(reader)
    const action = reader.body.action
    if (
      action?.type === 'process_payment_intent' &&
      action.process_payment_intent?.payment_intent === pi.id
    ) {
      if (action.status === 'in_progress')
        return { status: 'PENDING', providerTxnId: pi.id, requestRef: pi.id, raw }
      if (action.status === 'failed') {
        // https://docs.stripe.com/api/terminal/readers/object : failure_code e.g. card_declined, customer_canceled, connection_error
        const code: string | undefined = action.failure_code
        const msg: string = action.failure_message ?? code ?? 'Not approved'
        if (code === 'customer_canceled') {
          await this.cancelPi(pi.id).catch(() => undefined)
          return {
            status: 'CANCELLED',
            providerTxnId: pi.id,
            requestRef: pi.id,
            message: 'The customer cancelled on the terminal. Not charged.',
            raw
          }
        }
        // "connection_error: the payment may have authorized": stay pending until the PaymentIntent says otherwise.
        if (code === 'connection_error')
          return { status: 'PENDING', providerTxnId: pi.id, requestRef: pi.id, raw }
        await this.cancelPi(pi.id).catch(() => undefined)
        return { status: 'DECLINED', providerTxnId: pi.id, requestRef: pi.id, message: msg, raw }
      }
    }
    if (pi.last_payment_error) {
      await this.cancelPi(pi.id).catch(() => undefined)
      return {
        status: 'DECLINED',
        providerTxnId: pi.id,
        requestRef: pi.id,
        message: pi.last_payment_error.message ?? 'Declined',
        raw
      }
    }
    // Not processing and never charged: the reader has no action for this intent.
    return { status: 'NOT_FOUND', providerTxnId: pi.id, requestRef: pi.id, raw }
  }

  async cancelCharge(ref: { idempotencyKey: string; requestRef?: string }): Promise<void> {
    // https://docs.stripe.com/api/terminal/readers/cancel_action : "Cannot cancel during an active card authorization" -> terminal_reader_busy
    const r = await this.call('POST', `/v1/terminal/readers/${this.readerId}/cancel_action`)
    this.rejectIf(r)
    if (ref.requestRef) await this.cancelPi(ref.requestRef).catch(() => undefined)
  }

  async voidCharge(): Promise<ProviderTxn> {
    throw new RequestRejectedError(
      'Stripe Terminal payments are refunded, not voided.',
      'void_unsupported'
    )
  }

  // ------------------------------------------------------------------ refunds

  async startRefund(req: RefundRequest): Promise<StartResult> {
    if (req.cardPresent) {
      // https://docs.stripe.com/api/terminal/readers/refund_payment : Interac refunds must be card-present on the reader
      const r = await this.call(
        'POST',
        `/v1/terminal/readers/${this.readerId}/refund_payment`,
        {
          payment_intent: req.originalRef,
          amount: toStripeAmount(req.amountCents),
          metadata: { vp_key: req.idempotencyKey },
          refund_payment_config: { enable_customer_cancellation: true }
        },
        `${req.idempotencyKey}-rp`
      )
      this.rejectIf(r)
      return { requestRef: req.originalRef }
    }
    // https://docs.stripe.com/api/refunds/create
    const r = await this.call(
      'POST',
      '/v1/refunds',
      {
        payment_intent: req.originalRef,
        amount: toStripeAmount(req.amountCents),
        metadata: { vp_key: req.idempotencyKey },
        reason: 'requested_by_customer'
      },
      `${req.idempotencyKey}-rf`
    )
    this.rejectIf(r)
    return { requestRef: req.originalRef, immediate: this.refundTxn(r.body) }
  }

  private refundTxn(refund: any): ProviderTxn {
    // VERIFY: full refund.status enum (docs show "succeeded"): https://docs.stripe.com/api/refunds/object
    if (refund.status === 'failed' || refund.status === 'canceled')
      return {
        status: 'DECLINED',
        providerTxnId: refund.id,
        message: `Refund ${refund.status}`,
        raw: scrub(refund)
      }
    if (refund.status === 'succeeded' || refund.status === 'pending')
      return {
        status: 'APPROVED',
        providerTxnId: refund.id,
        amountCents: refund.amount,
        raw: scrub(refund)
      }
    return { status: 'PENDING', providerTxnId: refund.id, raw: scrub(refund) }
  }

  async getRefund(ref: LookupRef): Promise<ProviderTxn> {
    const pi = ref.requestRef
    if (!pi) return { status: 'NOT_FOUND' }
    // Our refund carries metadata.vp_key, so it can always be found by listing the PaymentIntent's refunds.
    const list = await this.call('GET', `/v1/refunds?payment_intent=${pi}&limit=100`)
    this.rejectIf(list)
    const mine = (list.body.data as any[]).find((r) => r.metadata?.vp_key === ref.idempotencyKey)
    if (mine) return this.refundTxn(mine)
    const reader = await this.call('GET', `/v1/terminal/readers/${this.readerId}`)
    this.rejectIf(reader)
    const a = reader.body.action
    if (a?.type === 'refund_payment' && a.refund_payment?.payment_intent === pi) {
      if (a.status === 'in_progress') return { status: 'PENDING' }
      if (a.status === 'failed') {
        if (a.failure_code === 'customer_canceled')
          return {
            status: 'CANCELLED',
            message: 'The customer cancelled the refund. Nothing was refunded.'
          }
        return { status: 'DECLINED', message: a.failure_message ?? 'Refund failed' }
      }
    }
    return { status: 'NOT_FOUND' }
  }

  async cancelRefund(): Promise<void> {
    const r = await this.call('POST', `/v1/terminal/readers/${this.readerId}/cancel_action`)
    this.rejectIf(r)
  }

  // ------------------------------------------------------------------ card details

  private cardFrom(charge: any): CardInfo | undefined {
    const d = charge?.payment_method_details
    if (!d) return undefined
    // https://docs.stripe.com/api/charges/object : payment_method_details.interac_present / card_present
    const isInterac = Boolean(d.interac_present)
    const c = d.interac_present ?? d.card_present
    if (!c) return undefined
    const rc = c.receipt ?? {}
    let kind: CardInfo['cardKind'] = 'UNKNOWN'
    if (isInterac) kind = 'INTERAC'
    else if (c.funding === 'credit') kind = 'CREDIT'
    else if (c.funding === 'debit') kind = 'DEBIT'
    const emv: Record<string, string> = {}
    for (const k of [
      'account_type',
      'application_preferred_name',
      'dedicated_file_name',
      'authorization_response_code',
      'cardholder_verification_method',
      'terminal_verification_results',
      'transaction_status_information'
    ])
      if (rc[k]) emv[k] = String(rc[k])
    return {
      brand: c.brand,
      last4: c.last4,
      entryMethod: c.read_method,
      authCode: rc.authorization_code,
      aid: rc.dedicated_file_name,
      applicationLabel: rc.application_preferred_name,
      cardKind: kind,
      emv
    }
  }
}
