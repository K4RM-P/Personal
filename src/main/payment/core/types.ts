/**
 * Shared types for the terminal payment framework.
 *
 * Every adapter implements TerminalAdapter. The PaymentEngine (engine.ts) owns
 * idempotency, persistence, polling, cancel, unknown-outcome recovery and the
 * surcharge guard, so adapters stay thin wire translators.
 */

export type ProviderId =
  | 'manual'
  | 'stripe'
  | 'square'
  | 'helcim'
  | 'clover'
  | 'moneris_go'
  | 'moneris_core'
  | 'global_payments'
  | 'chase'
  | 'td'
  | 'simulator'

/** One shared state machine for every adapter (see stateMachine.ts). */
export type TxnState =
  | 'PENDING'
  | 'APPROVED'
  | 'DECLINED'
  | 'CANCELLED'
  | 'UNKNOWN'
  | 'VOIDED'
  | 'REFUNDED'

export type AttemptKind = 'CHARGE' | 'REFUND' | 'VOID'

/** Normalised card family as reported BY THE PROVIDER (not what the cashier picked). */
export type CardKind = 'CREDIT' | 'DEBIT' | 'INTERAC' | 'UNKNOWN'

export interface Capabilities {
  supportsVoid: boolean
  supportsPartialRefund: boolean
  /** Interac / debit refunds must be done card-present on the terminal. */
  cardPresentOnlyInteracRefund: boolean
  supportsCancel: boolean
  supportsTip: boolean
  /** The terminal prints its own customer receipt (POS should not duplicate the card block by default). */
  printsOwnReceipt: boolean
  connection: 'cloud' | 'local'
  /** Provider can answer "does this transaction exist" definitively by id/key (so NOT_FOUND = not charged). */
  notFoundIsDefinitive: boolean
  /** Hard ceiling for waiting on one terminal request before it goes UNKNOWN. */
  maxWaitMs: number
  /** Human label for UI. */
  label: string
  /** Hardware list for UI. */
  hardware: string[]
}

export interface AdapterConfig {
  environment: 'sandbox' | 'production'
  /** Provider-specific, non-secret settings (terminal id, device code, merchant id ...). */
  settings: Record<string, string>
  /** Secrets, decrypted in the main process only. Never logged, never sent to the renderer. */
  secrets: Record<string, string>
}

export interface ChargeRequest {
  idempotencyKey: string
  amountCents: number
  /** Short reference we can look the transaction up by (<= 32 chars). */
  reference: string
  /** Optional provider-specific persisted request ref (e.g. Stripe PaymentIntent id when resuming). */
  resumeRef?: string
}

export interface RefundRequest {
  idempotencyKey: string
  amountCents: number
  /** Provider ref of the original charge. */
  originalRef: string
  originalAmountCents: number
  reference: string
  /** Customer must tap/insert their card on the terminal. */
  cardPresent: boolean
  reason?: string
}

export interface CardInfo {
  brand?: string
  last4?: string
  entryMethod?: string
  authCode?: string
  aid?: string
  applicationLabel?: string
  cardKind: CardKind
  /** Provider-returned EMV receipt fields (scrubbed, no PAN / track data). */
  emv?: Record<string, string>
}

export type ProviderStatus = 'PENDING' | 'APPROVED' | 'DECLINED' | 'CANCELLED' | 'NOT_FOUND'

export interface ProviderTxn {
  status: ProviderStatus
  /** Id used to refund / void later (e.g. Stripe PaymentIntent, Square payment id). */
  providerTxnId?: string
  /** Id used to poll or cancel the in-flight request (e.g. Square checkout id). Defaults to providerTxnId. */
  requestRef?: string
  amountCents?: number
  card?: CardInfo
  message?: string
  /** Raw provider response, ALREADY scrubbed by scrub(). */
  raw?: unknown
}

export interface StartResult {
  requestRef: string
  providerTxnId?: string
  /** If the provider answered synchronously with a final state (Moneris Go direct, tests). */
  immediate?: ProviderTxn
}

export interface PairInput {
  [field: string]: string
}
export interface PairResult {
  ok: boolean
  message: string
  /** Non-secret settings to persist (device id, reader id ...). */
  settings?: Record<string, string>
  /** Secrets to persist via safeStorage. */
  secrets?: Record<string, string>
}

export interface TerminalStatus {
  connected: boolean
  label?: string
  message?: string
}

/** What the engine persisted BEFORE sending, so a lookup works after a crash. */
export interface LookupRef {
  idempotencyKey: string
  reference: string
  requestRef?: string
  amountCents: number
}

export interface TerminalAdapter {
  readonly id: ProviderId
  capabilities(): Capabilities
  configure(cfg: AdapterConfig): void
  pair(input: PairInput): Promise<PairResult>
  testConnection(): Promise<TerminalStatus>

  /** Send the charge to the terminal. Throws AmbiguousOutcomeError if the request may have reached the provider. */
  startCharge(req: ChargeRequest): Promise<StartResult>
  /** Look up a charge by the refs stored BEFORE sending. Must be safe to call repeatedly. */
  getCharge(ref: LookupRef): Promise<ProviderTxn>
  /** Ask the provider to cancel a pending request. Result is verified by a following getCharge. */
  cancelCharge(ref: { idempotencyKey: string; requestRef?: string }): Promise<void>

  voidCharge(req: {
    idempotencyKey: string
    providerTxnId: string
    reference: string
  }): Promise<ProviderTxn>

  startRefund(req: RefundRequest): Promise<StartResult>
  getRefund(ref: LookupRef): Promise<ProviderTxn>
  cancelRefund?(ref: { idempotencyKey: string; requestRef?: string }): Promise<void>
}

/** Thrown by adapters when a request may or may not have reached the provider (timeout, drop). */
export class AmbiguousOutcomeError extends Error {
  readonly ambiguous = true
  constructor(message: string) {
    super(message)
    this.name = 'AmbiguousOutcomeError'
  }
}

/** Thrown when the provider clearly rejected the request before any charge could exist (4xx validation, offline, busy). */
export class RequestRejectedError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    /** Retryable without risk of a double charge (e.g. terminal busy). */
    readonly retryable = false
  ) {
    super(message)
    this.name = 'RequestRejectedError'
  }
}

/** The "not available yet" error used by Phase 2 placeholder adapters. */
export class NotImplementedYetError extends Error {
  constructor(provider: string) {
    super(`${provider} integration is not available yet. Contact Vantis.`)
    this.name = 'NotImplementedYetError'
  }
}
