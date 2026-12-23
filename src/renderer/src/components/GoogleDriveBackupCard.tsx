import * as React from 'react'
import { Card, CardHeader, CardTitle, CardDescription } from './ui/Card'
import { Alert } from './ui/Alert'
import { Switch } from './ui/Switch'
import { RestoreBackupModal } from './RestoreBackupModal'
import type { DriveBackupStatus } from '@shared/types'
import { errorText } from '../setup/ui'
import { DRIVE_BACKUP_CHANGED_EVENT, useDriveBackupStatus } from '../hooks/useDriveBackupStatus'

const INTERVAL_OPTIONS = [6, 12, 24, 48]

const secondaryButton =
  'min-h-11 rounded-[var(--radius)] border border-[var(--border)] px-4 text-sm text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-50'
const primaryButton =
  'min-h-11 rounded-[var(--radius)] bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-foreground)] transition-colors duration-150 hover:bg-[var(--primary-hover)] disabled:opacity-50'

function when(iso: string): string {
  return new Date(iso).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' })
}

function nextBackupText(status: DriveBackupStatus): string {
  if (status.running) return status.progress
  if (status.paused) return status.paused
  if (status.needsReconnect) return 'After you reconnect'
  if (!status.nextRunAt) return 'Automatic backups are off'
  return Date.parse(status.nextRunAt) <= Date.now()
    ? 'In a few minutes, when no sale is open'
    : when(status.nextRunAt)
}

/** Manager-only card: connect a Google account once, then backups upload by themselves. */
export function GoogleDriveBackupCard(): React.JSX.Element {
  const { status, refresh } = useDriveBackupStatus()
  const [busy, setBusy] = React.useState<'connecting' | 'backing-up' | 'other' | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [message, setMessage] = React.useState<string | null>(null)
  const [showRestore, setShowRestore] = React.useState(false)

  const act = async (kind: typeof busy, action: () => Promise<string | void>): Promise<void> => {
    setBusy(kind)
    setError(null)
    setMessage(null)
    try {
      setMessage((await action()) ?? null)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
      await refresh()
      window.dispatchEvent(new Event(DRIVE_BACKUP_CHANGED_EVENT))
    }
  }

  const connect = (): Promise<void> =>
    act('connecting', async () => {
      await window.api.backup.drive.connect()
      return 'Google Drive is connected.'
    })
  const backUpNow = (): Promise<void> => {
    const run = act('backing-up', async () => {
      const { fileCount } = await window.api.backup.drive.runNow()
      return `Backed up and checked ${fileCount} files in Google Drive.`
    })
    void refresh()
    return run
  }
  const save = (enabled: boolean, hours: number): Promise<void> =>
    act('other', async () => {
      await window.api.backup.drive.saveSettings(enabled, hours)
    })

  const connectButton = (label: string): React.JSX.Element =>
    busy === 'connecting' ? (
      <div className="flex flex-wrap items-center gap-3" role="status">
        <span className="text-[var(--foreground)]">
          Finish signing in with Google in your web browser.
        </span>
        <button
          type="button"
          onClick={() => void window.api.backup.drive.cancelConnect()}
          className={secondaryButton}
        >
          Cancel
        </button>
      </div>
    ) : (
      <button
        type="button"
        onClick={() => void connect()}
        disabled={busy !== null}
        className={primaryButton}
      >
        {label}
      </button>
    )

  const working = busy !== null || !!status?.running
  // A failure that is already shown as the saved error should not appear twice.
  const showSavedError = !!status?.lastError && status.lastError !== error

  return (
    <Card>
      <CardHeader>
        <CardTitle>Google Drive backup</CardTitle>
        <CardDescription>
          Connect a Google account once. Backups then go to a folder named Vantis Backups on a
          schedule and when someone logs out. Backups over 30 days old are deleted, but the newest
          good one is always kept.
        </CardDescription>
      </CardHeader>

      <div className="mt-4 space-y-3 text-sm">
        {error && <Alert variant="error">{error}</Alert>}
        {message && <Alert variant="success">{message}</Alert>}

        {!status ? (
          <p className="text-[var(--muted-foreground)]">Loading…</p>
        ) : !status.available ? (
          <p className="text-[var(--muted-foreground)]">
            Google Drive isn&apos;t available in this version yet
          </p>
        ) : !status.connected ? (
          connectButton('Connect Google Drive')
        ) : (
          <div className="space-y-3">
            <p className="text-[var(--foreground)]">
              Connected as <span className="font-medium">{status.accountEmail}</span>
            </p>

            {status.needsReconnect && (
              <div className="space-y-3 rounded-[var(--radius)] border border-[var(--error)] bg-[var(--error-bg)] p-3">
                <p className="text-[var(--error)]">{status.lastError}</p>
                {connectButton('Reconnect Google Drive')}
              </div>
            )}

            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-[var(--radius)] border border-[var(--border)] p-3">
              <dt className="text-[var(--muted-foreground)]">Last good backup</dt>
              <dd className="text-[var(--foreground)]">
                {status.lastBackupAt ? when(status.lastBackupAt) : 'None yet'}
              </dd>
              <dt className="text-[var(--muted-foreground)]">Last error</dt>
              <dd className={showSavedError ? 'text-[var(--error)]' : 'text-[var(--foreground)]'}>
                {status.lastError
                  ? `${status.lastErrorAt ? `${when(status.lastErrorAt)}: ` : ''}${status.lastError}`
                  : 'None'}
              </dd>
              <dt className="text-[var(--muted-foreground)]">Next backup</dt>
              <dd className="text-[var(--foreground)]">
                {nextBackupText(status)}
              </dd>
            </dl>

            {status.cleanupWarning && (
              <p className="text-[var(--muted-foreground)]">{status.cleanupWarning}</p>
            )}

            <div className="flex items-center justify-between rounded-[var(--radius)] border border-[var(--border)] bg-[var(--muted)] p-3">
              <div>
                <p className="font-semibold text-[var(--foreground)]">Back up automatically</p>
                <p className="text-[var(--muted-foreground)]">
                  Runs in the background and waits while a sale is open.
                </p>
              </div>
              <Switch
                checked={status.enabled}
                disabled={busy !== null}
                onCheckedChange={(on) => void save(on, status.intervalHours)}
              />
            </div>

            {status.enabled && (
              <label className="flex items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--muted)] p-3">
                <span className="shrink-0 text-[var(--foreground)]">Back up every</span>
                <select
                  value={status.intervalHours}
                  disabled={busy !== null}
                  onChange={(e) => void save(status.enabled, Number(e.target.value))}
                  className="input"
                >
                  {INTERVAL_OPTIONS.map((h) => (
                    <option key={h} value={h}>
                      {h} hours
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void backUpNow()}
                disabled={working || status.needsReconnect}
                className={secondaryButton}
              >
                {status.running ? 'Working…' : 'Back up now'}
              </button>
              <button
                type="button"
                onClick={() => setShowRestore(true)}
                disabled={working || status.needsReconnect}
                className={secondaryButton}
              >
                Restore from Google Drive
              </button>
              <button
                type="button"
                onClick={() =>
                  void act('other', async () => {
                    await window.api.backup.drive.disconnect()
                    return 'Google Drive is disconnected. Backups already in Google Drive are still there.'
                  })
                }
                disabled={busy !== null && busy !== 'backing-up'}
                className="min-h-11 rounded-[var(--radius)] border border-[var(--error)] px-4 text-sm text-[var(--error)] hover:bg-[var(--error-bg)] disabled:opacity-50"
              >
                Disconnect
              </button>
            </div>
          </div>
        )}
      </div>

      {showRestore && <RestoreBackupModal source="drive" onClose={() => setShowRestore(false)} />}
    </Card>
  )
}
