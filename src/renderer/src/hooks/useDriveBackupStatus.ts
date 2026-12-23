import * as React from 'react'
import type { DriveBackupStatus } from '@shared/types'

/** Fired after the Settings card changes something, so the warning bar updates at once. */
export const DRIVE_BACKUP_CHANGED_EVENT = 'vantis:drive-backup-changed'
const RUNNING_POLL_MS = 2000
const IDLE_POLL_MS = 60 * 1000

export function useDriveBackupStatus(): {
  status: DriveBackupStatus | null
  refresh: () => Promise<void>
} {
  const [status, setStatus] = React.useState<DriveBackupStatus | null>(null)
  const refresh = React.useCallback(async (): Promise<void> => {
    try {
      setStatus(await window.api.backup.drive.getStatus())
    } catch {
      // Keep what is on screen; the next check tries again.
    }
  }, [])

  const running = !!status?.running
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh()
    const onChange = (): void => void refresh()
    const timer = window.setInterval(onChange, running ? RUNNING_POLL_MS : IDLE_POLL_MS)
    window.addEventListener(DRIVE_BACKUP_CHANGED_EVENT, onChange)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener(DRIVE_BACKUP_CHANGED_EVENT, onChange)
    }
  }, [refresh, running])

  return { status, refresh }
}
