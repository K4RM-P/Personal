import * as React from 'react'
import type { LicenseStatusDto } from '@shared/types'

interface LicenseContextValue {
  /** null until the first status arrives; callers must treat null as "not restricted" (fail open). */
  status: LicenseStatusDto | null
  refresh: () => Promise<void>
}

const LicenseContext = React.createContext<LicenseContextValue>({
  status: null,
  refresh: async () => undefined
})

/**
 * Subscribes to live status events *before* fetching the snapshot (same race-avoidance as
 * useUpdateStatus): a push that lands while getStatus() is in flight must not be overwritten.
 */
export function LicenseProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [status, setStatus] = React.useState<LicenseStatusDto | null>(null)

  React.useEffect(() => {
    let live = false
    const off = window.api.license.onStatusChanged((next) => {
      live = true
      setStatus(next)
    })
    window.api.license
      .getStatus()
      .then((s) => {
        if (!live) setStatus(s)
      })
      .catch(() => undefined)
    return off
  }, [])

  const refresh = React.useCallback(async () => {
    try {
      setStatus(await window.api.license.getStatus())
    } catch {
      // keep the last known status
    }
  }, [])

  const value = React.useMemo(() => ({ status, refresh }), [status, refresh])
  return <LicenseContext.Provider value={value}>{children}</LicenseContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useLicense(): LicenseContextValue {
  return React.useContext(LicenseContext)
}

// eslint-disable-next-line react-refresh/only-export-components
export function useIsRestricted(): boolean {
  return useLicense().status?.state === 'restricted'
}
