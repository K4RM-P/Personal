/**
 * Demo card terminal. The app's real payment engine runs unchanged; this adapter asks the visitor
 * to approve or decline instead of talking to a terminal. No card details are ever entered.
 */
import type { PaymentProvider } from '../../main/payment/PaymentProvider'
import type {
  Capabilities,
  ProviderTxn,
  StartResult,
  TerminalAdapter
} from '../../main/payment/core/types'
import { ManualTerminalAdapter } from '../../main/payment/providers/ManualTerminalAdapter'
import type { PaymentInteractionMode, PaymentProviderName } from '../../shared/types'
import { demoUi, type TerminalPrompt } from '../ui/demoUi'

const capabilities: Capabilities = {
  supportsVoid: true,
  supportsPartialRefund: true,
  cardPresentOnlyInteracRefund: true,
  supportsCancel: true,
  supportsTip: false,
  printsOwnReceipt: false,
  connection: 'local',
  notFoundIsDefinitive: true,
  maxWaitMs: 10 * 60_000,
  label: 'Demo terminal (not real payments)',
  hardware: ['None']
}

function createDemoTerminal(): TerminalAdapter {
  const results = new Map<string, ProviderTxn>()

  const ask = (kind: TerminalPrompt['kind'], key: string, amountCents: number): StartResult => {
    if (!results.has(key)) {
      results.set(key, { status: 'PENDING' })
      demoUi.askTerminal({ key, kind, amountCents }, (approved) =>
        results.set(
          key,
          approved
            ? {
                status: 'APPROVED',
                providerTxnId: `DEMO-${key.slice(0, 8).toUpperCase()}`,
                amountCents,
                message: 'Demo: approved',
                card: {
                  brand: 'Demo card',
                  last4: '0000',
                  entryMethod: 'SIMULATED',
                  authCode: 'DEMO',
                  cardKind: 'CREDIT'
                }
              }
            : { status: 'DECLINED', message: 'Demo: declined' }
        )
      )
    }
    return { requestRef: key }
  }
  const lookup = async (ref: { idempotencyKey: string }): Promise<ProviderTxn> =>
    results.get(ref.idempotencyKey) ?? { status: 'NOT_FOUND' }
  const cancel = async ({ idempotencyKey }: { idempotencyKey: string }): Promise<void> => {
    if (results.get(idempotencyKey)?.status !== 'PENDING') return
    results.set(idempotencyKey, { status: 'CANCELLED', message: 'Demo: cancelled' })
    demoUi.cancelTerminal(idempotencyKey)
  }
  const ready = 'Demo terminal ready. No real payments.'

  return {
    id: 'simulator',
    capabilities: () => capabilities,
    configure: () => undefined,
    pair: async () => ({ ok: true, message: ready }),
    testConnection: async () => ({ connected: true, label: 'Demo terminal', message: ready }),
    startCharge: async (r) => ask('charge', r.idempotencyKey, r.amountCents),
    getCharge: lookup,
    cancelCharge: cancel,
    voidCharge: async (r) => ({ status: 'APPROVED', providerTxnId: r.providerTxnId }),
    startRefund: async (r) => ask('refund', r.idempotencyKey, r.amountCents),
    getRefund: lookup,
    cancelRefund: cancel
  }
}

export const isSimulatorAllowed = (): boolean => true
export const createTerminalAdapter = (): TerminalAdapter => createDemoTerminal()
export const createPaymentProvider = (): PaymentProvider => new ManualTerminalAdapter()
export const providerInteractionMode = (name: PaymentProviderName): PaymentInteractionMode =>
  name === 'manual' ? 'manual' : 'automatic'
