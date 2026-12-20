import { Socket } from 'node:net'
import {
  NotImplementedYetError,
  type AdapterConfig,
  type Capabilities,
  type ChargeRequest,
  type PairInput,
  type PairResult,
  type ProviderId,
  type ProviderTxn,
  type RefundRequest,
  type StartResult,
  type TerminalAdapter,
  type TerminalStatus
} from '../core/types'

/**
 * Phase 2 adapters: the full TerminalAdapter interface exists so checkout, refunds and settings never
 * special-case them, but every operation refuses to run. We do NOT invent protocol details; see
 * docs/payments/<provider>-spec-needed.md for exactly what is missing.
 */
export abstract class PlaceholderAdapter implements TerminalAdapter {
  abstract readonly id: ProviderId
  protected abstract readonly name: string
  protected abstract readonly hardware: string[]

  capabilities(): Capabilities {
    return {
      supportsVoid: false,
      supportsPartialRefund: false,
      cardPresentOnlyInteracRefund: false,
      supportsCancel: false,
      supportsTip: false,
      printsOwnReceipt: true,
      connection: 'local',
      notFoundIsDefinitive: false,
      maxWaitMs: 0,
      label: `${this.name} (coming soon)`,
      hardware: this.hardware
    }
  }
  configure(_cfg: AdapterConfig): void {}
  async pair(_input: PairInput): Promise<PairResult> {
    return { ok: false, message: `${this.name}: Coming soon, contact Vantis.` }
  }
  async testConnection(): Promise<TerminalStatus> {
    return { connected: false, message: 'Coming soon, contact Vantis.' }
  }
  async startCharge(_r: ChargeRequest): Promise<StartResult> {
    throw new NotImplementedYetError(this.name)
  }
  async getCharge(): Promise<ProviderTxn> {
    throw new NotImplementedYetError(this.name)
  }
  async cancelCharge(): Promise<void> {
    throw new NotImplementedYetError(this.name)
  }
  async voidCharge(): Promise<ProviderTxn> {
    throw new NotImplementedYetError(this.name)
  }
  async startRefund(_r: RefundRequest): Promise<StartResult> {
    throw new NotImplementedYetError(this.name)
  }
  async getRefund(): Promise<ProviderTxn> {
    throw new NotImplementedYetError(this.name)
  }
}

export type TcpProbe = (host: string, port: number, timeoutMs: number) => Promise<boolean>
const defaultProbe: TcpProbe = (host, port, timeoutMs) =>
  new Promise((resolve) => {
    const s = new Socket()
    const done = (ok: boolean): void => {
      s.destroy()
      resolve(ok)
    }
    s.setTimeout(timeoutMs)
    s.once('connect', () => done(true))
    s.once('timeout', () => done(false))
    s.once('error', () => done(false))
    s.connect(port, host)
  })

/**
 * Moneris Core (V400c etc.). Keeps the one thing the old adapter could verify for real: a plain TCP reachability
 * test of the terminal's IP and listening port. No protocol is sent (the Core semi-integrated Direct ECR spec has not arrived).
 */
export class MonerisCoreAdapter extends PlaceholderAdapter {
  readonly id = 'moneris_core' as const
  protected readonly name = 'Moneris Core'
  protected readonly hardware = ['Verifone V400c', 'Moneris Desk/5000', 'Moneris Move/5000']
  private ip = ''
  private port = 0
  constructor(private readonly probe: TcpProbe = defaultProbe) {
    super()
  }
  configure(cfg: AdapterConfig): void {
    this.ip = cfg.settings.terminalIp ?? ''
    this.port = Number(cfg.settings.terminalPort ?? 0)
  }
  async testConnection(): Promise<TerminalStatus> {
    if (!this.ip || !Number.isInteger(this.port) || this.port <= 0 || this.port > 65535)
      return { connected: false, message: 'Coming soon, contact Vantis. (Set the terminal IP and port to test the network.)' }
    const ok = await this.probe(this.ip, this.port, 5000)
    return {
      connected: false,
      label: `Moneris terminal at ${this.ip}:${this.port}`,
      message: ok
        ? 'The terminal is reachable on the network, but payments are not available yet. Coming soon, contact Vantis.'
        : 'Could not reach the terminal at that IP and port.'
    }
  }
}

export class GlobalPaymentsPlaceholder extends PlaceholderAdapter {
  readonly id = 'global_payments' as const
  protected readonly name = 'Global Payments Canada'
  protected readonly hardware = ['Desk 5000 Flex']
}
export class ChasePlaceholder extends PlaceholderAdapter {
  readonly id = 'chase' as const
  protected readonly name = 'Chase Canada'
  protected readonly hardware = ['Ingenico Desk/Move (TSI)', 'Payment Terminal Application']
}
export class TdPlaceholder extends PlaceholderAdapter {
  readonly id = 'td' as const
  protected readonly name = 'TD Merchant Solutions'
  protected readonly hardware = ['Legacy TD Ingenico']
}
