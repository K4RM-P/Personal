/**
 * Types shared across the IPC boundary for terminal payments. Framework-agnostic.
 */
import type { TerminalProviderId } from './paymentCatalog'

export type TxnState =
  'PENDING' | 'APPROVED' | 'DECLINED' | 'CANCELLED' | 'UNKNOWN' | 'VOIDED' | 'REFUNDED'
export type CardKind = 'CREDIT' | 'DEBIT' | 'INTERAC' | 'UNKNOWN'

export interface Capabilities {
  supportsVoid: boolean
  supportsPartialRefund: boolean
  /** Interac / debit refunds must be card-present on the terminal. */
  cardPresentOnlyInteracRefund: boolean
  supportsCancel: boolean
  supportsTip: boolean
  /** The terminal prints its own customer receipt (POS does not duplicate the card block by default). */
  printsOwnReceipt: boolean
  connection: 'cloud' | 'local'
  notFoundIsDefinitive: boolean
  maxWaitMs: number
  label: string
  hardware: string[]
}

export interface AttemptDTO {
  id: number
  idempotencyKey: string
  kind: 'CHARGE' | 'REFUND' | 'VOID'
  provider: string
  terminalId: string | null
  state: TxnState
  amountCents: number
  surchargeCents: number
  refundedCents: number
  providerTxnId: string | null
  cardBrand: string | null
  cardLast4: string | null
  cardKind: CardKind | null
  entryMethod: string | null
  authCode: string | null
  emvAid: string | null
  emvAppLabel: string | null
  failureReason: string | null
  createdAt: string
}

export interface SurchargeAdjustmentDTO {
  action: 'VOIDED_AND_RERUN' | 'SURCHARGE_REFUNDED' | 'SURCHARGE_REFUND_PENDING'
  surchargeCents: number
  message: string
}

export type TerminalOutcomeStatus =
  'APPROVED' | 'DECLINED' | 'CANCELLED' | 'UNKNOWN' | 'ERROR' | 'BLOCKED'

export interface TerminalOutcomeDTO {
  status: TerminalOutcomeStatus
  message: string
  attempt: AttemptDTO | null
  effectiveAmountCents?: number
  surcharge?: SurchargeAdjustmentDTO
}

export interface TerminalStatusEvent {
  idempotencyKey: string
  kind: 'CHARGE' | 'REFUND' | 'VOID'
  state: TxnState
  phase: 'sending' | 'waiting' | 'cancelling' | 'checking' | 'done'
  message: string
  amountCents: number
  cardPresentPrompt?: boolean
}

export interface TerminalChargeInput {
  idempotencyKey: string
  orderRef: string
  /** Full amount to charge, surcharge included. */
  amountCents: number
  surchargeCents?: number
  expectedCardType?: 'CREDIT' | 'DEBIT'
}

export interface TerminalConfigViewDTO {
  provider: 'manual' | TerminalProviderId
  environment: 'sandbox' | 'production'
  settings: Record<string, string>
  secretsSet: string[]
  oauthConnected: boolean
  printCardOnReceipt: boolean
  simulatorAllowed: boolean
  capabilities: Capabilities | null
  /** Kept for the existing checkout: 'manual' means the cashier confirms on a standalone terminal. */
  interactionMode: 'manual' | 'automatic'
}

export interface TerminalSaveInput {
  provider: 'manual' | TerminalProviderId
  environment: 'sandbox' | 'production'
  settings?: Record<string, string>
  secrets?: Record<string, string>
  printCardOnReceipt?: boolean
}

export interface TerminalActionResult {
  ok: boolean
  message: string
  [k: string]: unknown
}
