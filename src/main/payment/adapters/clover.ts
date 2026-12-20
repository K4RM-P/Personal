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
 * Clover REST Pay Display (Cloud Pay Display and Local REST Pay Display), Flex and Mini, US and Canada.
 *
 * Docs used:
 *  - Pay / Refund schemas:  https://docs.clover.com/dev/reference/pay , https://docs.clover.com/dev/reference/refund
 *  - Status codes:          https://docs.clover.com/dev/docs/status-code-and-error-reference.md
 *  - Recovery:              https://docs.clover.com/dev/docs/handling-communication-issues.md
 *  - Canada / Interac:      https://docs.clover.com/dev/docs/canadian-merchants.md ,
 *                           https://docs.clover.com/dev/docs/testing-rest-pay-flows-canada.md
 *  - Cloud / local config:  https://docs.clover.com/dev/docs/configuring-a-cloud-connection.md ,
 *                           https://docs.clover.com/dev/docs/configuring-a-local-connection.md
 *
 * REST Pay is request/response: POST /v1/payments is held open until the customer finishes on the device.
 * Recovery after a lost response is to repeat the SAME request with the SAME Idempotency-Key (documented).
 */
const CLOVER_CLOUD_SANDBOX = 'https://apisandbox.dev.clover.com/connect' // https://docs.clover.com/dev/reference/pay (servers)
// VERIFY: production cloud base for Cloud Pay Display; only the sandbox is in the OpenAPI servers list.
//         NA/Canada REST host is https://api.clover.com : https://docs.clover.com/dev/docs/making-rest-api-calls.md
const CLOVER_CLOUD_PROD = 'https://api.clover.com/connect'
const LOCAL_DEFAULT_PORT = '12346' // https://docs.clover.com/dev/docs/configuring-a-local-connection.md
// https://docs.clover.com/dev/reference/pay : User-Agent is required, format <AppName>/<Version> <Comment>
const USER_AGENT = 'VantisPOS/1.0 (payments)'
const VOID_REASON_CASHIER = 'USER_CANCEL' // https://docs.clover.com/dev/docs/making-a-sale.md

/** The ONLY place cents become Clover's amount: integer cents (https://docs.clover.com/dev/reference/pay : amount, 1 to 999999999). */
export function toCloverAmount(cents: number): number {
  if (!Number.isInteger(cents) || cents <= 0 || cents > 999_999_999)
    throw new Error(`Invalid amount in cents: ${cents}`)
  return cents
}

export class CloverAdapter implements TerminalAdapter {
  readonly id = 'clover' as const
  private token = ''
  private serial = ''
  private posId = 'VantisPOS'
  private base = CLOVER_CLOUD_SANDBOX
  private mode: 'cloud' | 'local' = 'cloud'
  private ca: string | undefined

  constructor(private readonly http: HttpClient = nodeHttpClient) {}

  capabilities(): Capabilities {
    return {
      supportsVoid: true, // POST /v1/payments/{id}/void, within 25 minutes of the sale (making-a-sale.md)
      supportsPartialRefund: true,
      cardPresentOnlyInteracRefund: true, // canadian-merchants.md: card inserted and PIN on the device
      supportsCancel: true, // POST /v1/device/cancel
      supportsTip: false,
      printsOwnReceipt: true,
      connection: this.mode,
      notFoundIsDefinitive: false,
      maxWaitMs: 150_000, // endpoint x-clover-timeout is 135s
      label: 'Clover',
      hardware: ['Clover Flex', 'Clover Mini']
    }
  }

  configure(cfg: AdapterConfig): void {
    this.token = cfg.secrets.accessToken ?? ''
    this.ca = cfg.secrets.localCa || undefined
    this.serial = cfg.settings.deviceSerial ?? ''
    this.posId = cfg.settings.posId || 'VantisPOS'
    this.mode = cfg.settings.connection === 'local' ? 'local' : 'cloud'
    if (this.mode === 'local') {
      const host = cfg.settings.localHost ?? ''
      this.base = `https://${host.includes(':') ? host : `${host}:${LOCAL_DEFAULT_PORT}`}/connect`
    } else {
      this.base = cfg.environment === 'sandbox' ? CLOVER_CLOUD_SANDBOX : CLOVER_CLOUD_PROD
    }
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    json?: unknown,
    idem?: string,
    mutating = method === 'POST'
  ): Promise<HttpResponse> {
    if (!this.token)
      throw new RequestRejectedError(
        'Clover is not connected. Connect Clover in Settings > Payments.',
        'no_token'
      )
    if (!this.serial)
      throw new RequestRejectedError('No Clover device serial number set.', 'no_device')
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      'X-Clover-Device-Id': this.serial,
      'X-POS-Id': this.posId,
      'User-Agent': USER_AGENT
    }
    if (idem) headers['Idempotency-Key'] = idem
    const res = await send(
      this.http,
      { method, url: `${this.base}${path}`, headers, json, timeoutMs: 140_000, ca: this.ca },
      { mutating }
    )
    return res
  }

  /** Maps https://docs.clover.com/dev/docs/status-code-and-error-reference.md to our error classes. Returns true if body is a normal result. */
  private classify(res: HttpResponse): 'ok' | 'cancelled' {
    const s = res.status
    if (s === 200) return 'ok'
    if (s === 209) return 'cancelled' // "canceled by user"
    const msg = res.body?.message ?? `Clover error ${s}`
    // 400 invalid, 401 bad token, 415 format, 501 device not available: nothing was started
    if (s === 400 || s === 401 || s === 415 || s === 501)
      throw new RequestRejectedError(msg, String(s), false)
    // 503 device busy: retry later (not charged)
    if (s === 503 || res.body?.type === 'RESOURCE_CONFLICT')
      throw new RequestRejectedError(
        'The Clover device is busy with another request.',
        String(s),
        true
      )
    // 500 indeterminate, 504 device did not respond in time: outcome unknown
    if (s === 500 || s === 504) throw new AmbiguousOutcomeError(`Clover returned ${s}: ${msg}`)
    // Timeout cancel example: {"code":"processing_error","message":"The payment request was canceled.","type":"api_error"}
    if (res.body?.code === 'processing_error' && /cancel/i.test(msg)) return 'cancelled'
    throw new RequestRejectedError(msg, String(s), false)
  }

  async pair(input: PairInput): Promise<PairResult> {
    const serial = (input.deviceSerial ?? '').trim()
    if (!serial)
      return { ok: false, message: 'Enter the device serial number (Clover Setup app > Devices).' }
    const settings: Record<string, string> = {
      deviceSerial: serial,
      connection: input.connection === 'local' ? 'local' : 'cloud'
    }
    if (input.localHost) settings.localHost = input.localHost
    this.serial = serial
    this.configure({
      environment: input.environment === 'production' ? 'production' : 'sandbox',
      settings,
      secrets: { accessToken: this.token, localCa: this.ca ?? '' }
    })
    const t = await this.testConnection()
    return {
      ok: t.connected,
      message: t.message ?? '',
      settings: t.connected ? settings : undefined
    }
  }

  async testConnection(): Promise<TerminalStatus> {
    try {
      // VERIFY: HTTP method of /connect/v1/device/ping (docs show only the path and {"connected": true}): handling-communication-issues.md
      const r = await this.call('GET', '/v1/device/ping', undefined, undefined, false)
      if (r.status !== 200)
        return {
          connected: false,
          message:
            r.body?.message ??
            `Clover returned ${r.status}. Make sure Cloud Pay Display is running on the device.`
        }
      return {
        connected: Boolean(r.body?.connected),
        label: `Clover ${this.serial}`,
        message: r.body?.connected ? 'Device is connected' : 'Device not connected'
      }
    } catch (e) {
      return { connected: false, message: (e as Error).message }
    }
  }

  private payBody(amountCents: number, reference: string): Record<string, unknown> {
    return {
      amount: toCloverAmount(amountCents),
      externalPaymentId: reference.slice(0, 32), // max 32
      externalReferenceId: reference.slice(0, 12) // max 12
    }
  }

  private txnFromPay(res: HttpResponse): ProviderTxn {
    if (this.classify(res) === 'cancelled')
      return {
        status: 'CANCELLED',
        message: 'Cancelled on the device. Not charged.',
        raw: scrub(res.body)
      }
    const p = res.body?.payment
    if (!p) throw new AmbiguousOutcomeError('Clover response had no payment')
    const raw = scrub({ id: p.id, result: p.result, amount: p.amount })
    // Result enum: SUCCESS | FAIL | INITIATED | VOIDED | VOIDING | VOID_FAILED | AUTH | AUTH_COMPLETED | DISCOUNT
    if (p.result === 'SUCCESS' || p.result === 'AUTH_COMPLETED') {
      if (res.body?.issues?.duplicate) raw && void 0 // POTENTIAL_DUPLICATE is surfaced to the cashier by the receipt, not auto-voided
      return {
        status: 'APPROVED',
        providerTxnId: p.id,
        requestRef: p.id,
        amountCents: p.amount,
        card: this.cardFrom(p.cardTransaction),
        message: 'Approved',
        raw
      }
    }
    if (p.result === 'FAIL')
      return { status: 'DECLINED', providerTxnId: p.id, message: 'Declined', raw }
    if (p.result === 'VOIDED')
      return { status: 'CANCELLED', providerTxnId: p.id, message: 'Voided. Not charged.', raw }
    return { status: 'PENDING', providerTxnId: p.id, raw }
  }

  private cardFrom(ct: any): CardInfo | undefined {
    if (!ct) return undefined
    // VERIFY: Clover exposes no debit/credit flag on cardTransaction; only cardType INTERAC identifies Interac:
    //         https://docs.clover.com/dev/reference/pay (CardType enum)
    const kind: CardInfo['cardKind'] = ct.cardType === 'INTERAC' ? 'INTERAC' : 'UNKNOWN'
    const extra = ct.extra ?? {}
    const emv: Record<string, string> = {}
    if (extra.cvmResult) emv.cvm_result = String(extra.cvmResult)
    if (extra.authorizingNetworkName) emv.network = String(extra.authorizingNetworkName)
    return {
      brand: ct.cardType,
      last4: ct.last4,
      entryMethod: ct.entryType,
      authCode: ct.authCode,
      aid: extra.applicationIdentifier,
      applicationLabel: extra.applicationLabel,
      cardKind: kind,
      emv
    }
  }

  async startCharge(req: ChargeRequest): Promise<StartResult> {
    const res = await this.call(
      'POST',
      '/v1/payments',
      this.payBody(req.amountCents, req.reference),
      req.idempotencyKey
    )
    const txn = this.txnFromPay(res)
    void this.welcome()
    return {
      requestRef: txn.providerTxnId ?? req.reference,
      providerTxnId: txn.providerTxnId,
      immediate: txn
    }
  }

  /** Replays the original request with the SAME Idempotency-Key: documented recovery (handling-communication-issues.md). */
  async getCharge(ref: LookupRef): Promise<ProviderTxn> {
    const res = await this.call(
      'POST',
      '/v1/payments',
      this.payBody(ref.amountCents, ref.reference),
      ref.idempotencyKey
    )
    return this.txnFromPay(res)
  }

  private async welcome(): Promise<void> {
    // https://docs.clover.com/dev/docs/api-tutorials.md : call after each transaction or the spinner stays up
    await this.call('POST', '/v1/device/welcome', {}).catch(() => undefined)
  }

  async cancelCharge(): Promise<void> {
    const r = await this.call('POST', '/v1/device/cancel', {})
    if (r.status !== 200 && r.status !== 209)
      throw new RequestRejectedError(
        r.body?.message ?? `Clover returned ${r.status}`,
        String(r.status)
      )
  }

  async voidCharge(req: { idempotencyKey: string; providerTxnId: string }): Promise<ProviderTxn> {
    const r = await this.call(
      'POST',
      `/v1/payments/${req.providerTxnId}/void`,
      { voidReason: VOID_REASON_CASHIER },
      req.idempotencyKey
    )
    if (r.status === 200)
      return { status: 'APPROVED', providerTxnId: req.providerTxnId, raw: scrub(r.body) }
    this.classify(r)
    return { status: 'DECLINED', message: r.body?.message ?? 'Void rejected' }
  }

  private refundBody(req: {
    amountCents: number
    originalAmountCents: number
  }): Record<string, unknown> {
    return req.amountCents === req.originalAmountCents
      ? { fullRefund: true }
      : { amount: toCloverAmount(req.amountCents) }
  }

  async startRefund(req: RefundRequest): Promise<StartResult> {
    // Interac: the customer inserts the card and enters the PIN on the device while this request is held open.
    const r = await this.call(
      'POST',
      `/v1/payments/${req.originalRef}/refunds`,
      this.refundBody(req),
      req.idempotencyKey
    )
    return { requestRef: req.originalRef, immediate: this.refundTxn(r) }
  }

  private refundTxn(r: HttpResponse): ProviderTxn {
    if (this.classify(r) === 'cancelled')
      return {
        status: 'CANCELLED',
        message: 'Refund cancelled on the device. Nothing was refunded.'
      }
    const refund = r.body?.refund
    if (refund && !refund.voided)
      return {
        status: 'APPROVED',
        providerTxnId: refund.id,
        amountCents: refund.amount,
        raw: scrub({ id: refund.id, amount: refund.amount })
      }
    return { status: 'DECLINED', message: 'Refund was not completed' }
  }

  async getRefund(ref: LookupRef): Promise<ProviderTxn> {
    if (!ref.requestRef) return { status: 'NOT_FOUND' }
    // Replay with the same key. The original amount is the full-refund flag when equal; we only know this refund's amount,
    // so partial refunds replay as {amount}. A full refund replays as {amount: total}, which Clover treats as the same total.
    const r = await this.call(
      'POST',
      `/v1/payments/${ref.requestRef}/refunds`,
      { amount: toCloverAmount(ref.amountCents) },
      ref.idempotencyKey
    )
    return this.refundTxn(r)
  }
}
