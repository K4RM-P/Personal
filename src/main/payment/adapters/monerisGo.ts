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
 * Moneris Go (Go Terminal, Go PIN Pad), Cloud integration. NOT Moneris Core / V400c.
 *
 * Docs used (developer.moneris.com/moneris-go/docs/):
 *  cloud-integration, purchase-api, card-on-file-refund-api, void-api, idempotent-request,
 *  transaction-response-codes, error-response-codes, message-field-data-description, moving-to-production.
 *
 * "Direct" (TCP to the terminal) is NOT built: the docs specify a 2-byte length prefix but not its byte order.
 * VERIFY below. Cloud covers the same hardware.
 */
const MONERIS_CLOUD_TEST = 'https://ippostest.moneris.com/v3/Terminal/' // cloud-integration.md
const MONERIS_CLOUD_PROD = 'https://ippos.moneris.com/v3/Terminal/' // moving-to-production.md
const API_VERSION = '3.0' // cloud-integration.md
// VERIFY: Direct integration frame byte order for the 2-byte length prefix: direct-integration.md
export const MONERIS_DIRECT_LENGTH_PREFIX_BYTE_ORDER = 'UNSPECIFIED'

/** The ONLY place cents become Moneris' amount: a STRING of cents, no decimal ("1050" = $10.50): message-field-data-description.md */
export function toMonerisAmount(cents: number): string {
  if (!Number.isInteger(cents) || cents <= 0) throw new Error(`Invalid amount in cents: ${cents}`)
  return String(cents)
}

// https://developer.moneris.com/moneris-go/docs/transaction-response-codes.md
const APPROVED = new Set(['5207', '5210', '5211'])
const DECLINED = new Set(['5450', '5464'])
const NOT_CHARGED = new Set(['5220', '5451', '5452', '5455', '5465'])
const IN_PROGRESS = new Set(['5201', '5202', '5456'])
const REJECTED = new Set(['5460', '5461', '5462', '5463', '5466', '5474'])

export class MonerisGoAdapter implements TerminalAdapter {
  readonly id = 'moneris_go' as const
  private url = MONERIS_CLOUD_TEST
  private storeId = ''
  private apiToken = ''
  private ist = ''
  private terminalId = ''

  constructor(
    private readonly http: HttpClient = nodeHttpClient,
    private readonly now: () => Date = () => new Date()
  ) {}

  capabilities(): Capabilities {
    return {
      supportsVoid: true, // void-api.md: purchase correction while funds have not moved
      supportsPartialRefund: true,
      cardPresentOnlyInteracRefund: true, // card-on-file-refund-api.md: Interac/UnionPay card must be present
      supportsCancel: false, // cancel-api.md is Direct only
      supportsTip: false,
      printsOwnReceipt: true,
      connection: 'cloud',
      notFoundIsDefinitive: false, // no lookup command exists; recovery is an idempotent replay
      maxWaitMs: 180_000,
      label: 'Moneris Go',
      hardware: ['Moneris Go Terminal', 'Moneris Go PIN Pad']
    }
  }

  configure(cfg: AdapterConfig): void {
    this.storeId = cfg.settings.storeId ?? ''
    this.terminalId = cfg.settings.terminalId ?? ''
    this.ist = cfg.settings.istConfigCode ?? ''
    this.apiToken = cfg.secrets.apiToken ?? ''
    this.url = cfg.environment === 'production' ? MONERIS_CLOUD_PROD : MONERIS_CLOUD_TEST
  }

  private stamp(): string {
    const d = this.now()
    const p = (n: number): string => String(n).padStart(2, '0')
    return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`
  }

  /** VERIFY: whether data.request is an array or an object (docs write "data.request[]"): cloud-integration.md */
  private envelope(request: Record<string, string>, dataId: string): unknown {
    return {
      apiVersion: API_VERSION,
      apiToken: this.apiToken,
      storeId: this.storeId,
      istConfigCode: this.ist,
      dataId,
      dataTimestamp: this.stamp(),
      data: { request: [request] }
    }
  }

  private async post(request: Record<string, string>, dataId: string): Promise<HttpResponse> {
    if (!this.apiToken || !this.storeId)
      throw new RequestRejectedError('Moneris Go store credentials are not set.', 'no_creds')
    const res = await send(
      this.http,
      { method: 'POST', url: this.url, json: this.envelope(request, dataId) },
      { mutating: true }
    )
    if (res.status >= 500) throw new AmbiguousOutcomeError(`Moneris returned ${res.status}`)
    return res
  }

  /** Throws for error responses; returns the receipt object otherwise. */
  private receiptOf(res: HttpResponse): any {
    const r = res.body?.receipt
    const errs = r?.errorDetails ?? res.body?.errorDetails
    if (Array.isArray(errs) && errs.length) {
      const code = String(errs[0].errorCode)
      const msg = errs[0].message ?? errs[0].errorMessage ?? `Moneris error ${code}`
      // error-response-codes.md: 5906 / 5907 (cloud): retry the same transaction to retrieve the previous result
      if (code === '5906' || code === '5907') throw new AmbiguousOutcomeError(msg)
      throw new RequestRejectedError(msg, code, code === '5904')
    }
    if (!r)
      throw new RequestRejectedError(`Unexpected Moneris response (${res.status})`, 'bad_response')
    return r
  }

  private txnFrom(r: any, orderId: string): ProviderTxn {
    const code = String(r.statusCode ?? '')
    const raw = scrub(r)
    if (code === '5461') throw new RequestRejectedError('The terminal is busy.', code, true)
    if (REJECTED.has(code))
      throw new RequestRejectedError(r.status ?? `Moneris ${code}`, code, false)
    if (code === '5476') throw new AmbiguousOutcomeError('Moneris communication error')
    if (r.completed === 'true' || r.completed === true) {
      // Cross-check responseCode: < 050 approved: message-field-data-description.md
      if (APPROVED.has(code) || (code === '5206' && Number(r.responseCode) < 50)) {
        return {
          status: 'APPROVED',
          providerTxnId: `${orderId}|${r.transactionId}`,
          amountCents: Number(r.approvedAmount ?? r.totalAmount),
          card: this.cardFrom(r),
          message: 'Approved',
          raw
        }
      }
      if (DECLINED.has(code) || (code === '5206' && Number(r.responseCode) >= 50))
        return { status: 'DECLINED', message: r.status ?? 'Declined', raw }
      // VERIFY: 5453 "Not Completed" assumed to mean no authorization happened
      if (NOT_CHARGED.has(code) || code === '5453')
        return { status: 'CANCELLED', message: `${r.status ?? 'Cancelled'}. Not charged.`, raw }
      return { status: 'DECLINED', message: r.status ?? `Moneris ${code}`, raw }
    }
    if (IN_PROGRESS.has(code) || code === '')
      return { status: 'PENDING', requestRef: r.receiptUrl, raw }
    return { status: 'PENDING', requestRef: r.receiptUrl, raw }
  }

  private cardFrom(r: any): CardInfo {
    const masked = String(r.maskedPan ?? '').replace(/\D/g, '')
    // cardType "P" = INTERAC: message-field-data-description.md. tenderType is "Credit, Debit, ..."
    let kind: CardInfo['cardKind'] = 'UNKNOWN'
    if (r.cardType === 'P' || String(r.cardName).toUpperCase() === 'INTERAC') kind = 'INTERAC'
    else if (/debit/i.test(r.tenderType ?? '')) kind = 'DEBIT'
    else if (/credit/i.test(r.tenderType ?? '')) kind = 'CREDIT'
    const emv: Record<string, string> = {}
    if (r.iso) emv.iso_response = String(r.iso)
    return {
      brand: r.cardName ?? r.cardType,
      // VERIFY: docs do not say maskedPan ends with the last 4 digits
      last4: masked.slice(-4) || undefined,
      entryMethod: r.formFactor, // VERIFY: no entry-mode field exists; formFactor is the closest
      authCode: r.authCode,
      // VERIFY: AID and EMV tags are not in any Go response table
      cardKind: kind,
      emv
    }
  }

  async pair(input: PairInput): Promise<PairResult> {
    this.configure({
      environment: input.environment === 'production' ? 'production' : 'sandbox',
      settings: {
        storeId: input.storeId ?? '',
        terminalId: input.terminalId ?? '',
        istConfigCode: input.istConfigCode ?? ''
      },
      secrets: { apiToken: input.apiToken ?? '' }
    })
    const t = await this.testConnection()
    return {
      ok: t.connected,
      message: t.message ?? '',
      settings: t.connected
        ? {
            storeId: input.storeId,
            terminalId: input.terminalId,
            istConfigCode: input.istConfigCode
          }
        : undefined,
      secrets: t.connected ? { apiToken: input.apiToken } : undefined
    }
  }

  async testConnection(): Promise<TerminalStatus> {
    try {
      // get-device-info-api.md: action getDeviceInfo (idempotent, no card involved)
      const res = await this.post(
        {
          action: 'getDeviceInfo',
          idempotencyKey: `info${Date.now()}`,
          terminalId: this.terminalId
        },
        `info${Date.now()}`
      )
      const r = this.receiptOf(res)
      return {
        connected: true,
        label: `Moneris Go ${this.terminalId}`,
        message: r.hardwareSn ? `Terminal ${r.hardwareSn} reachable` : 'Terminal reachable'
      }
    } catch (e) {
      return { connected: false, message: (e as Error).message }
    }
  }

  private purchaseReq(amountCents: number, key: string): Record<string, string> {
    return {
      action: 'purchase',
      idempotencyKey: key,
      orderId: key, // alphanumeric only, unique per purchase: message-field-data-description.md
      terminalId: this.terminalId,
      totalAmount: toMonerisAmount(amountCents)
    }
  }

  async startCharge(req: ChargeRequest): Promise<StartResult> {
    const res = await this.post(
      this.purchaseReq(req.amountCents, req.idempotencyKey),
      req.idempotencyKey
    )
    const r = this.receiptOf(res)
    const txn = this.txnFrom(r, req.idempotencyKey)
    // cloud-integration.md: first response is validation (completed=false) with a receiptUrl to poll
    return {
      requestRef: r.receiptUrl ?? req.idempotencyKey,
      immediate: txn.status === 'PENDING' ? undefined : txn
    }
  }

  /**
   * Result of a cloud purchase: poll receiptUrl (>= 2s apart). Without a receiptUrl (after a crash) replay the
   * identical request: same idempotencyKey + action + amount returns the ORIGINAL (5206) or continues (5202).
   * https://developer.moneris.com/moneris-go/docs/idempotent-request.md
   */
  async getCharge(ref: LookupRef): Promise<ProviderTxn> {
    if (ref.requestRef?.startsWith('http')) {
      const res = await send(this.http, { method: 'GET', url: ref.requestRef }, { mutating: false })
      if (res.status === 200 && res.body?.receipt)
        return this.txnFrom(res.body.receipt, ref.idempotencyKey)
    }
    const res = await this.post(
      this.purchaseReq(ref.amountCents, ref.idempotencyKey),
      ref.idempotencyKey
    )
    return this.txnFrom(this.receiptOf(res), ref.idempotencyKey)
  }

  async cancelCharge(): Promise<void> {
    throw new RequestRejectedError(
      'Moneris Go Cloud terminals are cancelled on the terminal itself.',
      'cancel_unsupported'
    )
  }

  private split(providerTxnId: string): { orderId: string; transactionId: string } {
    const [orderId, transactionId] = providerTxnId.split('|')
    return { orderId, transactionId }
  }

  async voidCharge(req: { idempotencyKey: string; providerTxnId: string }): Promise<ProviderTxn> {
    const { orderId, transactionId } = this.split(req.providerTxnId)
    const res = await this.post(
      {
        action: 'void',
        idempotencyKey: req.idempotencyKey,
        orderId,
        transactionId,
        terminalId: this.terminalId
      },
      req.idempotencyKey
    )
    const t = this.txnFrom(this.receiptOf(res), orderId)
    return t.status === 'APPROVED' ? { ...t, providerTxnId: req.providerTxnId } : t
  }

  private refundReq(amountCents: number, originalRef: string, key: string): Record<string, string> {
    const { orderId, transactionId } = this.split(originalRef)
    return {
      action: 'refund',
      idempotencyKey: key,
      orderId,
      transactionId,
      terminalId: this.terminalId,
      totalAmount: toMonerisAmount(amountCents)
    }
  }

  async startRefund(req: RefundRequest): Promise<StartResult> {
    const res = await this.post(
      this.refundReq(req.amountCents, req.originalRef, req.idempotencyKey),
      req.idempotencyKey
    )
    const r = this.receiptOf(res)
    const txn = this.txnFrom(r, req.idempotencyKey)
    return {
      requestRef: `${r.receiptUrl ?? ''}#${req.originalRef}`,
      immediate: txn.status === 'PENDING' ? undefined : txn
    }
  }

  async getRefund(ref: LookupRef): Promise<ProviderTxn> {
    const [url, original] = (ref.requestRef ?? '#').split('#')
    if (url.startsWith('http')) {
      const res = await send(this.http, { method: 'GET', url }, { mutating: false })
      if (res.status === 200 && res.body?.receipt)
        return this.txnFrom(res.body.receipt, ref.idempotencyKey)
    }
    if (!original) return { status: 'NOT_FOUND' }
    const res = await this.post(
      this.refundReq(ref.amountCents, original, ref.idempotencyKey),
      ref.idempotencyKey
    )
    return this.txnFrom(this.receiptOf(res), ref.idempotencyKey)
  }
}
