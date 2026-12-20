/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import { SimulatorAdapter } from '../../../main/payment/adapters/simulator'
import {
  AmbiguousOutcomeError,
  type ChargeRequest,
  type StartResult,
  type TerminalAdapter
} from '../../../main/payment/core/types'
import { RequestRejectedError } from '../../../main/payment/core/types'
import { defaultBehavior, type Harness, type RefundCall } from '../harness'

/** The simulator keys outcomes off the cents; faults are injected by wrapping startCharge. */
export function simulatorHarness(): Harness {
  const behavior = defaultBehavior()
  const inner = new SimulatorAdapter()
  let started = 0
  let voids = 0
  const refunds: RefundCall[] = []
  const wrapped: TerminalAdapter = Object.create(inner)
  wrapped.startCharge = async (req: ChargeRequest): Promise<StartResult> => {
    if (behavior.fault === 'dropBeforeProcessing') {
      behavior.fault = undefined
      throw new AmbiguousOutcomeError('simulated drop')
    }
    const cents =
      behavior.outcome === 'decline'
        ? 1
        : behavior.outcome === 'customerCancel'
          ? 2
          : behavior.cardKind === 'INTERAC'
            ? 3
            : behavior.hold
              ? 4
              : 0
    const r = await inner.startCharge({
      ...req,
      amountCents: Math.floor(req.amountCents / 100) * 100 + cents
    })
    started++
    if (behavior.fault === 'timeoutAfterProcessing') {
      behavior.fault = undefined
      throw new AmbiguousOutcomeError('simulated timeout')
    }
    return r
  }
  wrapped.voidCharge = async (req) => {
    voids++
    return inner.voidCharge(req)
  }
  wrapped.startRefund = async (req) => {
    if (behavior.refundDeclines) throw new RequestRejectedError('Simulated refund decline')
    refunds.push({ amountCents: req.amountCents, cardPresent: req.cardPresent })
    return inner.startRefund({ ...req, amountCents: Math.floor(req.amountCents / 100) * 100 + 2 })
  }
  return {
    id: 'simulator',
    behavior,
    adapter: wrapped,
    charges: () => started,
    refunds: () => refunds,
    voids: () => voids,
    amountFor: () => 12300,
    restart: () => wrapped
  }
}
