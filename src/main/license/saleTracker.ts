/**
 * Main-process notion of "a sale is in progress". The renderer sets it when a cart is
 * started and clears it when the sale completes/is abandoned (IPC sale:setInProgress).
 * While set: license checks defer, and the sale's remaining handlers (payment, completion,
 * receipt) pass even if the license flips to restricted mid-sale.
 *
 * Safety net: the flag expires if the renderer stops refreshing it (crash/reload), so a
 * stuck flag can never defer checks or keep an exemption forever.
 */
export const SALE_IN_PROGRESS_TTL_MS = 30 * 60 * 1000

type Listener = () => void

export class SaleTracker {
  private touchedAt: number | null = null
  private idleListeners: Listener[] = []

  constructor(private now: () => number = Date.now) {}

  isInProgress(): boolean {
    if (this.touchedAt === null) return false
    if (this.now() - this.touchedAt > SALE_IN_PROGRESS_TTL_MS) {
      this.touchedAt = null
      return false
    }
    return true
  }

  /** Mark in progress (or refresh the heartbeat). */
  begin(): void {
    this.touchedAt = this.now()
  }

  end(): void {
    const was = this.touchedAt !== null
    this.touchedAt = null
    if (was) this.fireIdle()
  }

  /** Called whenever a sale ends (used to run a deferred license check). */
  onIdle(listener: Listener): void {
    this.idleListeners.push(listener)
  }

  private fireIdle(): void {
    for (const l of this.idleListeners) {
      try {
        l()
      } catch {
        // listeners must never break a sale
      }
    }
  }
}

export const saleTracker = new SaleTracker()
