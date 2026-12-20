import { assertTransition } from './stateMachine'
import { scrubToJson } from './scrub'
import { isValidIdempotencyKey } from './adapterBase'
import type { AttemptPatch, AttemptRecord, AttemptStore } from './store'
import {
  AmbiguousOutcomeError,
  RequestRejectedError,
  type CardInfo,
  type ProviderTxn,
  type StartResult,
  type TerminalAdapter,
  type TxnState
} from './types'

export type Phase = 'sending' | 'waiting' | 'cancelling' | 'checking' | 'done'

export interface StatusEvent {
  idempotencyKey: string
  kind: AttemptRecord['kind']
  state: TxnState
  phase: Phase
  message: string
  amountCents: number
  /** Customer must present their card on the terminal (card-present Interac refund). */
  cardPresentPrompt?: boolean
}

export type OutcomeStatus = 'APPROVED' | 'DECLINED' | 'CANCELLED' | 'UNKNOWN' | 'ERROR' | 'BLOCKED'

export interface SurchargeAdjustment {
  action: 'VOIDED_AND_RERUN' | 'SURCHARGE_REFUNDED' | 'SURCHARGE_REFUND_PENDING'
  surchargeCents: number
  originalAttemptId: number
  refundAttemptId?: number
  message: string
}

export interface Outcome {
  status: OutcomeStatus
  attempt: AttemptRecord | null
  message: string
  /** What the customer was actually charged net of any surcharge adjustment. */
  effectiveAmountCents?: number
  surcharge?: SurchargeAdjustment
}

export interface EngineDeps {
  store: AttemptStore
  adapter: () => TerminalAdapter
  registerId: string
  terminalId?: string
  now?: () => Date
  sleep?: (ms: number) => Promise<void>
  emit?: (e: StatusEvent) => void
  log?: (message: string, data?: Record<string, unknown>) => void
  /** Poll backoff. */
  backoff?: { initialMs: number; maxMs: number; factor: number }
  /** NOT_FOUND only counts as "not charged" after this long (a request can still be in flight). */
  notFoundGraceMs?: number
  /** After a cancel request, how long to keep asking the provider for the final state. */
  cancelGraceMs?: number
}

const UNRESOLVED: TxnState[] = ['PENDING', 'UNKNOWN']
export const SURCHARGE_OUTSTANDING_PREFIX = 'SURCHARGE_REFUND_OUTSTANDING:'

export class PaymentEngine {
  private readonly inflight = new Map<string, Promise<Outcome>>()
  private readonly now: () => Date
  private readonly sleep: (ms: number) => Promise<void>
  private readonly backoff: { initialMs: number; maxMs: number; factor: number }
  private readonly notFoundGraceMs: number
  private readonly cancelGraceMs: number

  constructor(private readonly d: EngineDeps) {
    this.now = d.now ?? ((): Date => new Date())
    this.sleep = d.sleep ?? ((ms): Promise<void> => new Promise((r) => setTimeout(r, ms)))
    this.backoff = d.backoff ?? { initialMs: 1000, maxMs: 4000, factor: 1.5 }
    this.notFoundGraceMs = d.notFoundGraceMs ?? 30_000
    this.cancelGraceMs = d.cancelGraceMs ?? 15_000
  }

  // ------------------------------------------------------------------ public: charge

  async charge(input: {
    idempotencyKey: string
    orderRef: string
    amountCents: number
    surchargeCents?: number
    expectedCardType?: 'CREDIT' | 'DEBIT'
  }): Promise<Outcome> {
    // Synchronous guard BEFORE any await: two submits of the same key in the same tick share one run.
    const running = this.inflight.get(input.idempotencyKey)
    if (running) return running
    const p = this.chargeOnce(input).finally(() => this.inflight.delete(input.idempotencyKey))
    this.inflight.set(input.idempotencyKey, p)
    return p
  }

  private async chargeOnce(input: {
    idempotencyKey: string
    orderRef: string
    amountCents: number
    surchargeCents?: number
    expectedCardType?: 'CREDIT' | 'DEBIT'
  }): Promise<Outcome> {
    if (!isValidIdempotencyKey(input.idempotencyKey))
      return this.err('Invalid payment key (25 to 36 letters, numbers, - or _).')
    if (!Number.isInteger(input.amountCents) || input.amountCents <= 0)
      return this.err('Amount must be a positive whole number of cents.')

    // Duplicate submit with the same key (e.g. after a completed attempt): never a second request.
    const existing = await this.d.store.findByKey(input.idempotencyKey)
    if (existing) return this.continueExistingNoInflight(existing)

    const unresolved = await this.unresolved()
    if (unresolved.length > 0) {
      return {
        status: 'BLOCKED',
        attempt: unresolved[0],
        message:
          'A previous card payment on this register has an unknown result. Resolve it before taking another card payment.'
      }
    }

    const rec = await this.d.store.insert(
      {
        idempotencyKey: input.idempotencyKey,
        kind: 'CHARGE',
        provider: this.d.adapter().id,
        terminalId: this.d.terminalId,
        registerId: this.d.registerId,
        orderRef: input.orderRef,
        amountCents: input.amountCents,
        surchargeCents: input.surchargeCents ?? 0,
        expectedCardType: input.expectedCardType ?? null
      },
      this.now()
    )
    return this.driveCharge(rec)
  }

  private async continueExistingNoInflight(rec: AttemptRecord): Promise<Outcome> {
    if (rec.state === 'PENDING' || rec.state === 'UNKNOWN') return this.resolveUnknown(rec.id)
    return this.outcomeFor(rec)
  }

  private track(key: string, fn: () => Promise<Outcome>): Promise<Outcome> {
    const p = fn().finally(() => this.inflight.delete(key))
    this.inflight.set(key, p)
    return p
  }

  private async continueExisting(rec: AttemptRecord): Promise<Outcome> {
    const running = this.inflight.get(rec.idempotencyKey)
    if (running) return running
    if (rec.state === 'PENDING' || rec.state === 'UNKNOWN') return this.resolveUnknown(rec.id)
    return this.outcomeFor(rec)
  }

  private async driveCharge(rec: AttemptRecord): Promise<Outcome> {
    const a = this.d.adapter()
    return this.drive(rec, {
      start: () =>
        a.startCharge({
          idempotencyKey: rec.idempotencyKey,
          amountCents: rec.amountCents,
          reference: rec.idempotencyKey
        }),
      get: (r) => a.getCharge(this.refOf(r)),
      cancel: a.capabilities().supportsCancel
        ? (r) =>
            a.cancelCharge({
              idempotencyKey: r.idempotencyKey,
              requestRef: r.requestRef ?? undefined
            })
        : undefined,
      sendingMsg: 'Sending to the terminal...',
      waitingMsg: 'Waiting for the customer on the terminal'
    })
  }

  // ------------------------------------------------------------------ generic driver

  private async drive(
    rec: AttemptRecord,
    ops: {
      start: () => Promise<StartResult>
      get: (r: AttemptRecord) => Promise<ProviderTxn>
      cancel?: (r: AttemptRecord) => Promise<void>
      sendingMsg: string
      waitingMsg: string
    }
  ): Promise<Outcome> {
    this.emit(rec, 'sending', ops.sendingMsg)
    let start: StartResult
    try {
      start = await ops.start()
    } catch (e) {
      if (e instanceof AmbiguousOutcomeError) {
        if (e.requestRef)
          rec = await this.d.store.update(rec.id, { requestRef: e.requestRef }, this.now())
        rec = await this.transition(rec, 'UNKNOWN', e.message)
        this.emit(rec, 'checking', 'Checking with the terminal...')
        // Try to settle it right away by asking the provider.
        return this.resolveWith(rec, ops.get)
      }
      if (e instanceof RequestRejectedError) {
        rec = await this.transition(rec, 'CANCELLED', `Not charged: ${e.message}`, {
          failureReason: e.message
        })
        return this.finish(rec, 'ERROR', `Not charged. ${e.message}`)
      }
      rec = await this.transition(rec, 'UNKNOWN', `Unexpected error: ${(e as Error).message}`)
      return this.resolveWith(rec, ops.get)
    }

    rec = await this.d.store.update(
      rec.id,
      { requestRef: start.requestRef, providerTxnId: start.providerTxnId ?? rec.providerTxnId },
      this.now()
    )
    if (
      start.immediate &&
      start.immediate.status !== 'PENDING' &&
      start.immediate.status !== 'NOT_FOUND'
    ) {
      return this.applyTxn(rec, start.immediate)
    }
    this.emit(rec, 'waiting', ops.waitingMsg)
    return this.waitForFinal(rec, ops)
  }

  private async waitForFinal(
    rec: AttemptRecord,
    ops: {
      get: (r: AttemptRecord) => Promise<ProviderTxn>
      cancel?: (r: AttemptRecord) => Promise<void>
      waitingMsg: string
    }
  ): Promise<Outcome> {
    const caps = this.d.adapter().capabilities()
    const started = this.now().getTime()
    let delay = this.backoff.initialMs
    for (;;) {
      if (this.now().getTime() - started >= caps.maxWaitMs) return this.onHardTimeout(rec, ops)
      await this.sleep(delay)
      delay = Math.min(Math.round(delay * this.backoff.factor), this.backoff.maxMs)
      let txn: ProviderTxn
      try {
        txn = await ops.get(rec)
      } catch (e) {
        this.d.log?.('poll error (transient)', {
          key: rec.idempotencyKey,
          error: (e as Error).message
        })
        continue
      }
      if (txn.status === 'PENDING' || txn.status === 'NOT_FOUND') {
        const fresh = (await this.d.store.get(rec.id)) ?? rec
        this.emit(
          fresh,
          fresh.cancelRequested ? 'cancelling' : 'waiting',
          fresh.cancelRequested ? 'Cancelling...' : ops.waitingMsg
        )
        continue
      }
      return this.applyTxn((await this.d.store.get(rec.id)) ?? rec, txn)
    }
  }

  private async onHardTimeout(
    rec: AttemptRecord,
    ops: {
      get: (r: AttemptRecord) => Promise<ProviderTxn>
      cancel?: (r: AttemptRecord) => Promise<void>
    }
  ): Promise<Outcome> {
    this.emit(rec, 'checking', 'No answer from the terminal. Checking with the provider...')
    if (ops.cancel) {
      try {
        await ops.cancel(rec)
        rec = await this.d.store.update(rec.id, { cancelRequested: true }, this.now())
      } catch {
        /* fall through to query */
      }
    }
    const until = this.now().getTime() + this.cancelGraceMs
    const delay = this.backoff.initialMs
    while (this.now().getTime() < until) {
      await this.sleep(delay)
      try {
        const txn = await ops.get(rec)
        if (txn.status !== 'PENDING' && txn.status !== 'NOT_FOUND') return this.applyTxn(rec, txn)
      } catch {
        /* keep trying within grace */
      }
    }
    rec = await this.transition(rec, 'UNKNOWN', 'Timed out waiting for the terminal')
    return this.finish(rec, 'UNKNOWN', 'Still unknown. Check the terminal or call support.')
  }

  // ------------------------------------------------------------------ apply provider answer

  private async applyTxn(rec: AttemptRecord, txn: ProviderTxn): Promise<Outcome> {
    const raw = txn.raw !== undefined ? scrubToJson(txn.raw) : undefined
    const patch: AttemptPatch = {
      providerTxnId: txn.providerTxnId ?? rec.providerTxnId,
      requestRef: txn.requestRef ?? rec.requestRef
    }
    if (txn.status === 'APPROVED') {
      Object.assign(patch, this.cardPatch(txn.card), { failureReason: null })
      rec = await this.transition(rec, 'APPROVED', txn.message ?? 'Approved', patch, raw)
      if (rec.kind === 'CHARGE') return this.afterApprovedCharge(rec)
      return this.afterApprovedOther(rec)
    }
    if (txn.status === 'DECLINED') {
      rec = await this.transition(
        rec,
        'DECLINED',
        txn.message ?? 'Declined',
        { ...patch, failureReason: txn.message ?? 'Declined' },
        raw
      )
      return this.finish(rec, 'DECLINED', txn.message ?? 'Declined')
    }
    if (txn.status === 'CANCELLED') {
      rec = await this.transition(
        rec,
        'CANCELLED',
        txn.message ?? 'Cancelled',
        { ...patch, failureReason: txn.message ?? 'Cancelled' },
        raw
      )
      return this.finish(
        rec,
        'CANCELLED',
        txn.message ?? 'Cancelled. The customer was not charged.'
      )
    }
    throw new Error(`applyTxn called with non-final status ${txn.status}`)
  }

  private cardPatch(card?: CardInfo): AttemptPatch {
    if (!card) return {}
    return {
      cardBrand: card.brand ?? null,
      cardLast4: card.last4 ?? null,
      cardKind: card.cardKind,
      entryMethod: card.entryMethod ?? null,
      authCode: card.authCode ?? null,
      emvAid: card.aid ?? null,
      emvAppLabel: card.applicationLabel ?? null,
      emvJson: card.emv ? scrubToJson(card.emv) : null
    }
  }

  private async afterApprovedOther(rec: AttemptRecord): Promise<Outcome> {
    if (rec.kind === 'REFUND' && rec.parentAttemptId) {
      const parent = await this.d.store.get(rec.parentAttemptId)
      if (parent) {
        const refunded = parent.refundedCents + rec.amountCents
        const full = refunded >= parent.amountCents
        await this.d.store.update(parent.id, { refundedCents: refunded }, this.now())
        if (full && parent.state === 'APPROVED')
          await this.transition(
            { ...parent, refundedCents: refunded },
            'REFUNDED',
            'Fully refunded'
          )
      }
    }
    if (rec.kind === 'VOID' && rec.parentAttemptId) {
      const parent = await this.d.store.get(rec.parentAttemptId)
      if (parent && parent.state === 'APPROVED') await this.transition(parent, 'VOIDED', 'Voided')
    }
    return this.finish(rec, 'APPROVED', rec.kind === 'REFUND' ? 'Refund approved' : 'Voided')
  }

  // ------------------------------------------------------------------ surcharge guard

  private async afterApprovedCharge(rec: AttemptRecord): Promise<Outcome> {
    const mismatch =
      rec.surchargeCents > 0 &&
      rec.expectedCardType === 'CREDIT' &&
      (rec.cardKind === 'DEBIT' || rec.cardKind === 'INTERAC')
    if (!mismatch)
      return this.finish(rec, 'APPROVED', 'Approved', { effectiveAmountCents: rec.amountCents })

    const surcharge = rec.surchargeCents
    const base = rec.amountCents - surcharge
    const caps = this.d.adapter().capabilities()
    this.d.log?.('surcharge mismatch: provider reports debit/Interac on a credit line', {
      attemptId: rec.id,
      cardKind: rec.cardKind,
      surchargeCents: surcharge
    })

    if (caps.supportsVoid && rec.providerTxnId) {
      const v = await this.voidAttempt(rec, newKey(), 'Surcharge removed: card is debit/Interac')
      if (v.status === 'APPROVED') {
        const rerun = await this.charge({
          idempotencyKey: newKey(),
          orderRef: rec.orderRef,
          amountCents: base,
          surchargeCents: 0,
          expectedCardType: 'DEBIT'
        })
        const adj: SurchargeAdjustment = {
          action: 'VOIDED_AND_RERUN',
          surchargeCents: surcharge,
          originalAttemptId: rec.id,
          message: `The card was debit/Interac, so the ${money(surcharge)} surcharge was removed. The first charge was voided and the customer was charged ${money(base)}.`
        }
        return {
          ...rerun,
          surcharge: adj,
          effectiveAmountCents: rerun.status === 'APPROVED' ? base : undefined
        }
      }
      // Void failed: fall through and refund the surcharge portion instead.
    }

    const refund = await this.refund({
      idempotencyKey: newKey(),
      parentAttemptId: rec.id,
      amountCents: surcharge,
      reason: 'Surcharge removed: card is debit/Interac'
    })
    const parent = (await this.d.store.get(rec.id)) ?? rec
    if (refund.status === 'APPROVED') {
      return {
        status: 'APPROVED',
        attempt: parent,
        message: 'Approved',
        effectiveAmountCents: base,
        surcharge: {
          action: 'SURCHARGE_REFUNDED',
          surchargeCents: surcharge,
          originalAttemptId: rec.id,
          refundAttemptId: refund.attempt?.id,
          message: `The card was debit/Interac, so the ${money(surcharge)} surcharge was refunded.`
        }
      }
    }
    const marked = await this.d.store.update(
      rec.id,
      { failureReason: `${SURCHARGE_OUTSTANDING_PREFIX}${surcharge}` },
      this.now()
    )
    return {
      status: 'APPROVED',
      attempt: marked,
      message: 'Approved',
      effectiveAmountCents: base,
      surcharge: {
        action: 'SURCHARGE_REFUND_PENDING',
        surchargeCents: surcharge,
        originalAttemptId: rec.id,
        refundAttemptId: refund.attempt?.id,
        message: `The card was debit/Interac and the ${money(surcharge)} surcharge still has to be refunded to the customer. Open Payments > Needs attention to finish it.`
      }
    }
  }

  // ------------------------------------------------------------------ cancel

  /** Cashier pressed Cancel. The tender is only CANCELLED once the provider confirms it was not charged. */
  async cancel(idempotencyKey: string): Promise<{ ok: boolean; message: string }> {
    const rec = await this.d.store.findByKey(idempotencyKey)
    if (!rec) return { ok: false, message: 'No such payment.' }
    if (rec.state !== 'PENDING' && rec.state !== 'UNKNOWN')
      return { ok: false, message: 'This payment is already finished.' }
    const a = this.d.adapter()
    if (!a.capabilities().supportsCancel)
      return {
        ok: false,
        message: 'This terminal cannot be cancelled from the POS. Cancel on the terminal itself.'
      }
    await this.d.store.update(rec.id, { cancelRequested: true }, this.now())
    this.emit({ ...rec, cancelRequested: true }, 'cancelling', 'Cancelling...')
    try {
      if (rec.kind === 'REFUND' && a.cancelRefund)
        await a.cancelRefund({ idempotencyKey, requestRef: rec.requestRef ?? undefined })
      else await a.cancelCharge({ idempotencyKey, requestRef: rec.requestRef ?? undefined })
    } catch (e) {
      return {
        ok: false,
        message: `Cancel request failed: ${(e as Error).message}. Check the terminal.`
      }
    }
    // If the poll loop is running it will see the provider's final state. If not (after a restart), settle it now.
    if (!this.inflight.has(idempotencyKey)) await this.resolveUnknown(rec.id)
    return { ok: true, message: 'Cancel sent. Waiting for the terminal to confirm.' }
  }

  // ------------------------------------------------------------------ unknown outcomes

  async unresolved(): Promise<AttemptRecord[]> {
    return this.d.store.listByStates(this.d.registerId, UNRESOLVED)
  }

  /** On app start: anything PENDING cannot still be running in this process, so it becomes UNKNOWN, then every UNKNOWN is queried. */
  async recoverOnStartup(): Promise<Outcome[]> {
    const rows = await this.unresolved()
    const out: Outcome[] = []
    for (const r of rows) {
      let rec = r
      if (rec.state === 'PENDING')
        rec = await this.transition(
          rec,
          'UNKNOWN',
          'App restarted while this payment was in progress'
        )
      out.push(await this.resolveUnknown(rec.id))
    }
    return out
  }

  /** Ask the provider. Never guesses and never re-sends the original request. */
  async resolveUnknown(attemptId: number): Promise<Outcome> {
    let rec = await this.d.store.get(attemptId)
    if (!rec) return this.err('No such payment.')
    if (rec.state === 'PENDING') rec = await this.transition(rec, 'UNKNOWN', 'Resolving')
    if (rec.state !== 'UNKNOWN') return this.outcomeFor(rec)
    this.emit(rec, 'checking', 'Checking with the terminal...')
    const a = this.d.adapter()
    const get =
      rec.kind === 'CHARGE'
        ? (r: AttemptRecord): Promise<ProviderTxn> => a.getCharge(this.refOf(r))
        : rec.kind === 'REFUND'
          ? (r: AttemptRecord): Promise<ProviderTxn> => a.getRefund(this.refOf(r))
          : (r: AttemptRecord): Promise<ProviderTxn> =>
              a.voidCharge({
                idempotencyKey: r.idempotencyKey,
                providerTxnId: this.parentTxnId(r),
                reference: r.idempotencyKey
              })
    return this.resolveWith(rec, get)
  }

  private parentTxnId(r: AttemptRecord): string {
    return r.providerTxnId ?? ''
  }

  private async resolveWith(
    rec: AttemptRecord,
    get: (r: AttemptRecord) => Promise<ProviderTxn>
  ): Promise<Outcome> {
    const caps = this.d.adapter().capabilities()
    let txn: ProviderTxn
    try {
      txn = await get(rec)
    } catch (e) {
      return this.finish(
        rec,
        'UNKNOWN',
        `Still unknown, check the terminal or call support. (${(e as Error).message})`
      )
    }
    if (txn.status === 'APPROVED' || txn.status === 'DECLINED' || txn.status === 'CANCELLED')
      return this.applyTxn(rec, txn)
    if (txn.status === 'NOT_FOUND') {
      const age = this.now().getTime() - rec.createdAt.getTime()
      if (caps.notFoundIsDefinitive && age >= this.notFoundGraceMs) {
        rec = await this.transition(
          rec,
          'CANCELLED',
          'Provider has no record of this request: not charged',
          {
            failureReason: 'Provider has no record: not charged'
          }
        )
        return this.finish(rec, 'CANCELLED', 'Not charged.')
      }
      return this.finish(rec, 'UNKNOWN', 'Still unknown, check the terminal or call support.')
    }
    return this.finish(rec, 'UNKNOWN', 'The terminal is still processing. Try again in a moment.')
  }

  /**
   * Manager override for providers that cannot answer definitively (e.g. Helcim, which has no
   * cancel or status-by-id for terminal requests). Requires a note, is logged, and only applies to UNKNOWN.
   */
  async manualResolve(
    attemptId: number,
    decision: 'NOT_CHARGED' | 'CHARGED',
    note: string,
    byUser: string
  ): Promise<Outcome> {
    const rec = await this.d.store.get(attemptId)
    if (!rec || rec.state !== 'UNKNOWN')
      return this.err('Only a payment with an unknown result can be resolved manually.')
    if (!note.trim())
      return this.err(
        'A note is required (for example, "checked the terminal receipt and the dashboard").'
      )
    const text = `Manual resolution by ${byUser}: ${decision}. ${note.trim()}`
    this.d.log?.('payment manually resolved', { attemptId, decision, byUser })
    const patch: AttemptPatch = { manualResolutionNote: text }
    const next =
      decision === 'NOT_CHARGED'
        ? await this.transition(rec, 'CANCELLED', text, patch)
        : await this.transition(rec, 'APPROVED', text, patch)
    return this.finish(next, next.state === 'APPROVED' ? 'APPROVED' : 'CANCELLED', text)
  }

  // ------------------------------------------------------------------ void / refund

  async voidAttempt(
    parent: AttemptRecord,
    idempotencyKey: string,
    reason: string
  ): Promise<Outcome> {
    const a = this.d.adapter()
    if (!a.capabilities().supportsVoid)
      return this.err('This terminal does not support void. Refund instead.')
    if (parent.state !== 'APPROVED' || !parent.providerTxnId)
      return this.err('Only an approved payment can be voided.')
    const existing = await this.d.store.findByKey(idempotencyKey)
    if (existing) return this.continueExisting(existing)
    const rec = await this.d.store.insert(
      {
        idempotencyKey,
        kind: 'VOID',
        provider: a.id,
        terminalId: this.d.terminalId,
        registerId: this.d.registerId,
        orderRef: parent.orderRef,
        amountCents: parent.amountCents,
        parentAttemptId: parent.id
      },
      this.now()
    )
    await this.d.store.update(rec.id, { providerTxnId: parent.providerTxnId }, this.now())
    this.d.log?.('void', { parent: parent.id, reason })
    this.emit(rec, 'sending', 'Voiding...')
    try {
      const txn = await a.voidCharge({
        idempotencyKey,
        providerTxnId: parent.providerTxnId,
        reference: idempotencyKey
      })
      if (txn.status === 'APPROVED')
        return this.applyTxn({ ...rec, providerTxnId: parent.providerTxnId }, txn)
      const r2 = await this.transition(
        rec,
        txn.status === 'DECLINED' ? 'DECLINED' : 'CANCELLED',
        txn.message ?? 'Void not accepted',
        {
          failureReason: txn.message ?? 'Void not accepted'
        }
      )
      return this.finish(r2, 'DECLINED', txn.message ?? 'The void was not accepted.')
    } catch (e) {
      if (e instanceof AmbiguousOutcomeError) {
        const r2 = await this.transition(rec, 'UNKNOWN', e.message)
        return this.finish(r2, 'UNKNOWN', 'Still unknown, check the terminal or call support.')
      }
      const r2 = await this.transition(rec, 'DECLINED', (e as Error).message, {
        failureReason: (e as Error).message
      })
      return this.finish(r2, 'ERROR', (e as Error).message)
    }
  }

  async void(input: {
    parentAttemptId: number
    idempotencyKey: string
    reason?: string
  }): Promise<Outcome> {
    const parent = await this.d.store.get(input.parentAttemptId)
    if (!parent) return this.err('No such payment.')
    return this.voidAttempt(parent, input.idempotencyKey, input.reason ?? 'Voided by cashier')
  }

  async refund(input: {
    idempotencyKey: string
    parentAttemptId: number
    amountCents: number
    reason?: string
  }): Promise<Outcome> {
    const a = this.d.adapter()
    const caps = a.capabilities()
    const existing = await this.d.store.findByKey(input.idempotencyKey)
    if (existing) return this.continueExisting(existing)
    const parent = await this.d.store.get(input.parentAttemptId)
    if (!parent || parent.kind !== 'CHARGE') return this.err('No card payment found to refund.')
    if (parent.state !== 'APPROVED' || !parent.providerTxnId)
      return this.err('Only an approved payment can be refunded.')
    if (!Number.isInteger(input.amountCents) || input.amountCents <= 0)
      return this.err('Refund amount must be a positive whole number of cents.')
    const remaining = parent.amountCents - parent.refundedCents
    if (input.amountCents > remaining)
      return this.err(`Refund exceeds the remaining ${money(remaining)}.`)
    if (
      input.amountCents < parent.amountCents &&
      !caps.supportsPartialRefund &&
      input.amountCents !== remaining
    )
      return this.err('This terminal only supports full refunds.')
    const cardPresent = caps.cardPresentOnlyInteracRefund && parent.cardKind !== 'CREDIT'

    const rec = await this.d.store.insert(
      {
        idempotencyKey: input.idempotencyKey,
        kind: 'REFUND',
        provider: a.id,
        terminalId: this.d.terminalId,
        registerId: this.d.registerId,
        orderRef: parent.orderRef,
        amountCents: input.amountCents,
        parentAttemptId: parent.id,
        cardPresent
      },
      this.now()
    )
    return this.track(rec.idempotencyKey, async () =>
      this.drive(rec, {
        start: () =>
          a.startRefund({
            idempotencyKey: rec.idempotencyKey,
            amountCents: rec.amountCents,
            originalRef: parent.providerTxnId!,
            originalAmountCents: parent.amountCents,
            reference: rec.idempotencyKey,
            cardPresent,
            reason: input.reason
          }),
        get: (r) => a.getRefund(this.refOf(r)),
        cancel: a.cancelRefund
          ? (r) =>
              a.cancelRefund!({
                idempotencyKey: r.idempotencyKey,
                requestRef: r.requestRef ?? undefined
              })
          : undefined,
        sendingMsg: cardPresent
          ? 'Ask the customer to tap or insert their card on the terminal.'
          : 'Sending refund...',
        waitingMsg: cardPresent
          ? 'Ask the customer to tap or insert their card on the terminal.'
          : 'Refund in progress'
      })
    )
  }

  // ------------------------------------------------------------------ helpers

  private refOf(r: AttemptRecord): {
    idempotencyKey: string
    reference: string
    requestRef?: string
    amountCents: number
  } {
    return {
      idempotencyKey: r.idempotencyKey,
      reference: r.idempotencyKey,
      requestRef: r.requestRef ?? undefined,
      amountCents: r.amountCents
    }
  }

  private async transition(
    rec: AttemptRecord,
    to: TxnState,
    note: string,
    patch: AttemptPatch = {},
    rawJson?: string
  ): Promise<AttemptRecord> {
    if (rec.state === to) return rec
    assertTransition(rec.state, to)
    const at = this.now()
    const next = await this.d.store.update(
      rec.id,
      { ...patch, state: to, completedAt: to === 'UNKNOWN' || to === 'PENDING' ? null : at },
      at
    )
    await this.d.store.addEvent({
      attemptId: rec.id,
      fromState: rec.state,
      toState: to,
      note,
      rawJson,
      at
    })
    return next
  }

  private outcomeFor(rec: AttemptRecord): Outcome {
    switch (rec.state) {
      case 'APPROVED':
        return {
          status: 'APPROVED',
          attempt: rec,
          message: 'Approved',
          effectiveAmountCents: rec.amountCents
        }
      case 'DECLINED':
        return { status: 'DECLINED', attempt: rec, message: rec.failureReason ?? 'Declined' }
      case 'CANCELLED':
        return {
          status: 'CANCELLED',
          attempt: rec,
          message: rec.failureReason ?? 'Cancelled. Not charged.'
        }
      case 'VOIDED':
        return { status: 'APPROVED', attempt: rec, message: 'Voided' }
      case 'REFUNDED':
        return { status: 'APPROVED', attempt: rec, message: 'Refunded' }
      default:
        return {
          status: 'UNKNOWN',
          attempt: rec,
          message: 'Still unknown, check the terminal or call support.'
        }
    }
  }

  private finish(
    rec: AttemptRecord,
    status: OutcomeStatus,
    message: string,
    extra: Partial<Outcome> = {}
  ): Outcome {
    this.emit(rec, 'done', message)
    return { status, attempt: rec, message, ...extra }
  }

  private err(message: string): Outcome {
    return { status: 'ERROR', attempt: null, message }
  }

  private emit(rec: AttemptRecord, phase: Phase, message: string): void {
    this.d.emit?.({
      idempotencyKey: rec.idempotencyKey,
      kind: rec.kind,
      state: rec.state,
      phase,
      message,
      amountCents: rec.amountCents,
      cardPresentPrompt: rec.kind === 'REFUND' && rec.cardPresent ? true : undefined
    })
  }
}

function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}

/** 32 chars, [a-z0-9], fits every provider's key / reference limit we found. */
export function newKey(): string {
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}
