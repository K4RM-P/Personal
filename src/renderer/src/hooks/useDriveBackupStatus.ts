import * as React from 'react'
import type { DailyBackupStatus, DriveBackupStatus } from '@shared/types'

/** Fired after Settings changes something, so the warning bars update at once. */
export const DRIVE_BACKUP_CHANGED_EVENT = 'vantis:drive-backup-changed'
const RUNNING_POLL_MS = 2000
const IDLE_POLL_MS = 60 * 1000

interface BackupStatusHook<T> {
  status: T | null
  refresh: () => Promise<void>
}

const getDriveStatus = (): Promise<DriveBackupStatus> => window.api.backup.drive.getStatus()
const getDailyStatus = (): Promise<DailyBackupStatus> => window.api.backup.daily.getStatus()

export const useDriveBackupStatus = (): BackupStatusHook<DriveBackupStatus> =>
  useBackupStatus(getDriveStatus)
export const useDailyBackupStatus = (): BackupStatusHook<DailyBackupStatus> =>
  useBackupStatus(getDailyStatus)

function useBackupStatus<T extends { running: boolean }>(
  getStatus: () => Promise<T>
): BackupStatusHook<T> {
  const [status, setStatus] = React.useState<T | null>(null)
  const refresh = React.useCallback(async (): Promise<void> => {
    try {
      setStatus(await getStatus())
    } catch {
      // Keep what is on screen; the next check tries again.
    }
  }, [getStatus])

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
