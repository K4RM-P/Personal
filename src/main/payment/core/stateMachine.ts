/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import type { TxnState } from './types'

/**
 * The one shared transaction state machine.
 *
 *   PENDING -> APPROVED | DECLINED | CANCELLED | UNKNOWN
 *   UNKNOWN -> APPROVED | DECLINED | CANCELLED   (only by asking the provider)
 *   APPROVED -> VOIDED | REFUNDED
 *
 * DECLINED, CANCELLED, VOIDED, REFUNDED are terminal. A partial refund keeps the
 * charge APPROVED and only tracks refundedCents; it becomes REFUNDED when fully refunded.
 */
const ALLOWED: Record<TxnState, readonly TxnState[]> = {
  PENDING: ['APPROVED', 'DECLINED', 'CANCELLED', 'UNKNOWN'],
  UNKNOWN: ['APPROVED', 'DECLINED', 'CANCELLED'],
  APPROVED: ['VOIDED', 'REFUNDED'],
  DECLINED: [],
  CANCELLED: [],
  VOIDED: [],
  REFUNDED: []
}

export function canTransition(from: TxnState, to: TxnState): boolean {
  return ALLOWED[from].includes(to)
}

export class IllegalTransitionError extends Error {
  constructor(
    readonly from: TxnState,
    readonly to: TxnState
  ) {
    super(`Illegal payment state transition ${from} -> ${to}`)
    this.name = 'IllegalTransitionError'
  }
}

export function assertTransition(from: TxnState, to: TxnState): void {
  if (!canTransition(from, to)) throw new IllegalTransitionError(from, to)
}

export const FINAL_STATES: readonly TxnState[] = ['DECLINED', 'CANCELLED', 'VOIDED', 'REFUNDED']
export function isFinal(s: TxnState): boolean {
  return FINAL_STATES.includes(s)
}
