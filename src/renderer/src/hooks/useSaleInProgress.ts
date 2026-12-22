import * as React from 'react'

const HEARTBEAT_MS = 5 * 60 * 1000

let saleActive = false
const listeners = new Set<() => void>()
function setSaleActive(next: boolean): void {
  if (saleActive === next) return
  saleActive = next
  listeners.forEach((notify) => notify())
}

/** True while a sale is being rung up, so notices can wait their turn. */
export function useIsSaleActive(): boolean {
  return React.useSyncExternalStore(
    (notify) => {
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
    () => saleActive
  )
}

/**
 * Keeps main's "a sale is in progress" flag in sync with the cart. Main defers license
 * checks while it's set, and lets this sale finish even if the license flips to restricted.
 * Heartbeats every 5 min (main expires a silent flag after 30). `onRejected` fires if main
 * refuses to START a sale (restricted) so the caller can discard the half-built cart.
 */
export function useSaleInProgress(active: boolean, onRejected?: (err: unknown) => void): void {
  const rejectedRef = React.useRef(onRejected)
  React.useEffect(() => {
    rejectedRef.current = onRejected
  })

  React.useEffect(() => {
    setSaleActive(active)
    if (!active) {
      window.api?.sale?.setInProgress(false).catch(() => undefined)
      return
    }
    const send = (): void => {
      window.api?.sale?.setInProgress(true).catch((err) => rejectedRef.current?.(err))
    }
    send()
    const id = window.setInterval(send, HEARTBEAT_MS)
    return () => window.clearInterval(id)
  }, [active])

  // Clear when the checkout screen unmounts with a sale still flagged (tab change keeps the
  // screen mounted? No — screens remount, so an abandoned sale must not pin the flag).
  React.useEffect(
    () => () => {
      setSaleActive(false)
      window.api?.sale?.setInProgress(false).catch(() => undefined)
    },
    []
  )
}
