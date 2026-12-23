import * as React from 'react'
import { Alert } from './ui/Alert'
import { Switch } from './ui/Switch'
import type { DailyBackupStatus } from '@shared/types'
import { errorText } from '../setup/ui'
import { DRIVE_BACKUP_CHANGED_EVENT, useDailyBackupStatus } from '../hooks/useDriveBackupStatus'

function when(iso: string): string {
  return new Date(iso).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' })
}

/** "18:00" as "6:00 p.m.", to match the time picker and the dates below it. */
function timeOfDay(time: string): string {
  return new Date(`2000-01-01T${time}`).toLocaleTimeString('en-CA', { timeStyle: 'short' })
}

function nextBackupText(status: DailyBackupStatus): string {
  if (status.paused) return status.paused
  if (!status.driveConnected) return 'When the drive is plugged in'
  return Date.parse(status.nextRunAt) <= Date.now()
    ? 'In a few minutes, when no sale is open'
    : when(status.nextRunAt)
}

/** The daily backup switch and time, inside the Data Backup card. */
export function DailyBackupSettings(): React.JSX.Element {
  const { status, refresh } = useDailyBackupStatus()
  const [time, setTime] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)

  const save = async (enabled: boolean, newTime: string): Promise<void> => {
    setError(null)
    try {
      await window.api.backup.daily.saveSettings(enabled, newTime)
    } catch (e) {
      setError(errorText(e))
    } finally {
      await refresh()
      setTime(null)
      window.dispatchEvent(new Event(DRIVE_BACKUP_CHANGED_EVENT))
    }
  }

  const saveTime = (): void => {
    if (status && time && time !== status.time) void save(status.enabled, time)
    else setTime(null)
  }

  return (
    <div className="space-y-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--muted)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-[var(--foreground)]">Back up every day</p>
          <p className="text-[var(--muted-foreground)]">
            Copies to the backup destination above, once a day. It waits for any open sale, and
            catches up later if the computer was off.
          </p>
        </div>
        <label className="flex items-center gap-2 text-[var(--foreground)]">
          <span>Time</span>
          <input
            type="time"
            value={time ?? status?.time ?? ''}
            disabled={!status}
            onChange={(e) => setTime(e.target.value)}
            onBlur={saveTime}
            onKeyDown={(e) => e.key === 'Enter' && saveTime()}
            className="input w-auto"
          />
        </label>
        <Switch
          aria-label="Back up every day"
          checked={status?.enabled ?? false}
          disabled={!status}
          onCheckedChange={(on) => status && void save(on, time || status.time)}
        />
      </div>
      {error && <Alert variant="error">{error}</Alert>}
      {status?.enabled && (
        <>
          {status.warning ? (
            <Alert variant="error">{status.warning}</Alert>
          ) : (
            !status.driveConnected && (
              <Alert variant="warning">
                &quot;{status.driveName}&quot; is not plugged in right now. Plug it in before{' '}
                {timeOfDay(status.time)}, or the backup will wait until you do.
              </Alert>
            )
          )}
          <p className="text-[var(--muted-foreground)]">
            Last daily backup: {status.lastBackupAt ? when(status.lastBackupAt) : 'none yet'}
            <br />
            Next: {nextBackupText(status)}
          </p>
        </>
      )}
    </div>
  )
}
