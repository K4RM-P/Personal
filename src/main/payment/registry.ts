import type { PaymentProviderName, PaymentInteractionMode } from '../../shared/types'
import type { PaymentProvider } from './PaymentProvider'
import { ManualTerminalAdapter } from './providers/ManualTerminalAdapter'
import { MockAdapter } from './providers/MockAdapter'
import type { TerminalAdapter } from './core/types'
import { StripeAdapter } from './adapters/stripe'
import { SquareAdapter } from './adapters/square'
import { HelcimAdapter } from './adapters/helcim'
import { CloverAdapter } from './adapters/clover'
import { MonerisGoAdapter } from './adapters/monerisGo'
import {
  ChasePlaceholder,
  GlobalPaymentsPlaceholder,
  MonerisCoreAdapter,
  TdPlaceholder
} from './adapters/placeholder'
import { SimulatorAdapter } from './adapters/simulator'

/**
 * The simulator is for demos and training. It must be impossible to enable in a production build:
 * packaged apps (app.isPackaged) and NODE_ENV=production can never construct it.
 */
export function isSimulatorAllowed(opts: { isPackaged?: boolean; nodeEnv?: string } = {}): boolean {
  let packaged = opts.isPackaged
  if (packaged === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      packaged = require('electron').app?.isPackaged ?? false
    } catch {
      packaged = false
    }
  }
  const env = opts.nodeEnv ?? process.env.NODE_ENV
  return !packaged && env !== 'production'
}

/** Factory for terminal adapters. Checkout and refunds only ever see TerminalAdapter + capabilities(). */
export function createTerminalAdapter(
  id: string,
  opts: { simulatorAllowed?: boolean } = {}
): TerminalAdapter {
  switch (id) {
    case 'stripe':
      return new StripeAdapter()
    case 'square':
      return new SquareAdapter()
    case 'helcim':
      return new HelcimAdapter()
    case 'clover':
      return new CloverAdapter()
    case 'moneris_go':
      return new MonerisGoAdapter()
    case 'moneris_core':
      return new MonerisCoreAdapter()
    case 'global_payments':
      return new GlobalPaymentsPlaceholder()
    case 'chase':
      return new ChasePlaceholder()
    case 'td':
      return new TdPlaceholder()
    case 'simulator':
      if (!(opts.simulatorAllowed ?? isSimulatorAllowed()))
        throw new Error('The simulator is not available in this build.')
      return new SimulatorAdapter()
    default:
      throw new Error(`Unknown terminal provider: ${id}`)
  }
}

/**
 * Legacy PaymentProvider factory: only the manual terminal (and the offline mock used by tests) still use it.
 * Real terminals go through the PaymentEngine (core/engine.ts).
 */
export function createPaymentProvider(name: PaymentProviderName): PaymentProvider {
  switch (name) {
    case 'manual':
      return new ManualTerminalAdapter()
    case 'mock':
      return new MockAdapter()
    default:
      throw new Error(
        `"${name}" is a terminal-driven provider. Use the terminal payment service, not the legacy provider.`
      )
  }
}

export function providerInteractionMode(name: PaymentProviderName): PaymentInteractionMode {
  return name === 'manual' ? 'manual' : 'automatic'
}
