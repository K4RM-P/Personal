import type {
  Capabilities,
  CardInfo,
  ChargeRequest,
  LookupRef,
  PairResult,
  ProviderTxn,
  RefundRequest,
  StartResult,
  TerminalAdapter,
  TerminalStatus
} from '../core/types'
import { RequestRejectedError } from '../core/types'

/**
 * SIMULATOR: demos and training only. Fake approvals, no money moves. Impossible to enable in a packaged/production build
 * (see isSimulatorAllowed in registry.ts, which the factory enforces). Outcome is chosen by the cents of the amount:
 *   .01 declined, .02 customer cancels, .03 Interac debit card, .04 stays pending (never answers), else approved (credit).
 */
export class SimulatorAdapter implements TerminalAdapter {
  readonly id = 'simulator' as const
  private readonly txns = new Map<string, ProviderTxn>()
  private seq = 0

  capabilities(): Capabilities {
    return {
      supportsVoid: true,
      supportsPartialRefund: true,
      cardPresentOnlyInteracRefund: true,
      supportsCancel: true,
      supportsTip: false,
      printsOwnReceipt: false,
      connection: 'local',
      notFoundIsDefinitive: true,
      maxWaitMs: 60_000,
      label: 'SIMULATOR (not real payments)',
      hardware: ['None']
    }
  }
  configure(): void {
    // nothing to configure
  }
  async pair(): Promise<PairResult> {
    return { ok: true, message: 'Simulator ready. No real payments.' }
  }
  async testConnection(): Promise<TerminalStatus> {
    return { connected: true, label: 'SIMULATOR', message: 'Simulator. No real payments.' }
  }
  async startCharge(req: ChargeRequest): Promise<StartResult> {
    if (this.txns.has(req.idempotencyKey)) return { requestRef: req.idempotencyKey }
    const cents = req.amountCents % 100
    const id = `SIM-${++this.seq}`
    const card: CardInfo = {
      brand: cents === 3 ? 'Interac' : 'Visa',
      last4: '0000',
      entryMethod: 'SIMULATED',
      authCode: 'SIM123',
      cardKind: cents === 3 ? 'INTERAC' : 'CREDIT'
    }
    const txn: ProviderTxn =
      cents === 1
        ? { status: 'DECLINED', message: 'Simulated decline' }
        : cents === 2
          ? { status: 'CANCELLED', message: 'Simulated customer cancel' }
          : cents === 4
            ? { status: 'PENDING' }
            : {
                status: 'APPROVED',
                providerTxnId: id,
                amountCents: req.amountCents,
                card,
                message: 'Simulated approval'
              }
    this.txns.set(req.idempotencyKey, txn)
    return { requestRef: req.idempotencyKey, providerTxnId: txn.providerTxnId }
  }
  async getCharge(ref: LookupRef): Promise<ProviderTxn> {
    return this.txns.get(ref.idempotencyKey) ?? { status: 'NOT_FOUND' }
  }
  async cancelCharge(ref: { idempotencyKey: string }): Promise<void> {
    if (this.txns.get(ref.idempotencyKey)?.status === 'PENDING')
      this.txns.set(ref.idempotencyKey, { status: 'CANCELLED', message: 'Cancelled' })
  }
  async voidCharge(req: { idempotencyKey: string; providerTxnId: string }): Promise<ProviderTxn> {
    return { status: 'APPROVED', providerTxnId: req.providerTxnId }
  }
  async startRefund(req: RefundRequest): Promise<StartResult> {
    if (req.amountCents % 100 === 1) throw new RequestRejectedError('Simulated refund decline')
    this.txns.set(req.idempotencyKey, { status: 'APPROVED', providerTxnId: `SIMR-${++this.seq}` })
    return { requestRef: req.idempotencyKey }
  }
  async getRefund(ref: LookupRef): Promise<ProviderTxn> {
    return this.txns.get(ref.idempotencyKey) ?? { status: 'NOT_FOUND' }
  }
}
