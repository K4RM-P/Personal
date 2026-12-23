import * as React from 'react'
import { Card, CardTitle, CardDescription } from './ui/Card'
import { Alert } from './ui/Alert'
import { errorText } from '../setup/ui'
import type { DriveBackupEntry, RestorableBackup } from '@shared/types'

type Step = 'pick' | 'listing' | 'select' | 'confirm' | 'restoring' | 'done' | 'error'

interface RestoreBackupModalProps {
  onClose: () => void
  /** Where to look: a folder or USB drive the manager picks, or the connected Google Drive. */
  source?: 'folder' | 'drive'
}

/** One row in the list, wherever the backup is kept. */
interface Choice {
  id: string
  timestamp: string
  title: string
  detail: string
}

function countsText(counts: Record<string, number> | null): string {
  return `${counts?.salesCount ?? 0} sales · ${counts?.customersCount ?? 0} customers`
}

const fromFolder = (b: RestorableBackup): Choice => ({
  id: b.backupDir,
  timestamp: b.timestamp,
  title: `v${b.posVersion}`,
  detail: countsText(b.dataSnapshot)
})

const fromDrive = (b: DriveBackupEntry): Choice => ({
  id: b.id,
  timestamp: b.timestamp,
  title: [b.computer, b.posVersion && `v${b.posVersion}`].filter(Boolean).join(' · '),
  detail: b.checked
    ? `${countsText(b.dataSnapshot)} · checked`
    : 'Made by an older version. It is checked after the download.'
})

/**
 * A9 — minimal in-app restore flow: browse to a backup folder, list the
 * `PHARMACY_POS_BACKUP_*` subfolders found there, confirm, and stage the
 * restore. The actual database swap happens on the next app start (see
 * applyPendingRestoreIfStaged), so this always ends in a required restart.
 */
export function RestoreBackupModal({
  onClose,
  source = 'folder'
}: RestoreBackupModalProps): React.JSX.Element {
  const isDrive = source === 'drive'
  const [step, setStep] = React.useState<Step>(isDrive ? 'listing' : 'pick')
  const [drivePath, setDrivePath] = React.useState<string | null>(isDrive ? 'Google Drive' : null)
  const [backups, setBackups] = React.useState<Choice[]>([])
  const [selected, setSelected] = React.useState<Choice | null>(null)
  const [progress, setProgress] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!isDrive) return
    let open = true
    window.api.backup.drive
      .listBackups()
      .then((found) => {
        if (!open) return
        setBackups(found.map(fromDrive))
        setStep('select')
      })
      .catch((err) => {
        if (!open) return
        setError(errorText(err))
        setStep('error')
      })
    return () => {
      open = false
    }
  }, [isDrive])

  // A big download can take a while, so show how far along it is.
  React.useEffect(() => {
    if (!isDrive || step !== 'restoring') return
    const timer = window.setInterval(() => {
      void window.api.backup.drive
        .getStatus()
        .then((s) => setProgress(s.progress))
        .catch(() => undefined)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [isDrive, step])

  const browse = async (): Promise<void> => {
    try {
      const path = await window.api.backup.pickFolder()
      if (!path) return
      setDrivePath(path)
      setStep('listing')
      const found = await window.api.backup.listRestorable(path)
      setBackups(found.map(fromFolder))
      setStep('select')
    } catch (err) {
      setError(errorText(err))
      setStep('error')
    }
  }

  const confirmRestore = async (): Promise<void> => {
    if (!selected) return
    setStep('restoring')
    setError(null)
    try {
      if (isDrive) await window.api.backup.drive.restore(selected.id)
      else await window.api.backup.restore(selected.id)
      setStep('done')
    } catch (err) {
      setError(errorText(err))
      setStep('error')
    }
  }

  const restartNow = async (): Promise<void> => {
    await window.api.backup.relaunch()
  }

  // Not Escape-dismissable while listing/restoring is in flight — those are
  // transient, non-interruptible operations.
  const closable =
    (isDrive && step === 'listing') ||
    step === 'pick' ||
    step === 'select' ||
    step === 'confirm' ||
    step === 'error'
  React.useEffect(() => {
    if (!closable) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [closable, onClose])

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
    >
      <Card
        role="dialog"
        aria-modal="true"
        aria-labelledby="restore-modal-title"
        className="w-[560px] border-[var(--warning)] bg-[var(--card)] p-6 space-y-4 shadow-lg"
      >
        {step === 'pick' && (
          <>
            <CardTitle id="restore-modal-title" className="text-[var(--foreground)]">
              Restore from Backup
            </CardTitle>
            <Alert variant="pending">
              This replaces the current database with a backup. Anything entered since that backup
              was taken will be lost. Choose the drive or folder holding the backup to restore from.
            </Alert>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                onClick={onClose}
                className="min-h-11 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--muted)] px-3 text-sm text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
              >
                Cancel
              </button>
              <button
                onClick={() => void browse()}
                className="min-h-11 rounded-[var(--radius)] bg-[var(--primary)] px-3 text-sm font-semibold text-[var(--primary-foreground)] transition-colors duration-150 hover:bg-[var(--primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
              >
                Browse for Backup…
              </button>
            </div>
          </>
        )}

        {step === 'listing' && (
          <>
            <CardTitle id="restore-modal-title" className="text-[var(--foreground)]">
              Restore from Backup
            </CardTitle>
            <Alert variant="pending">Looking for backups in {drivePath}…</Alert>
          </>
        )}

        {step === 'select' && (
          <>
            <CardTitle id="restore-modal-title" className="text-[var(--foreground)]">
              Restore from Backup
            </CardTitle>
            {backups.length === 0 ? (
              <CardDescription>No backups found in {drivePath}.</CardDescription>
            ) : (
              <CardDescription>
                Found {backups.length} {backups.length === 1 ? 'backup' : 'backups'}, newest first:
              </CardDescription>
            )}
            <div className="max-h-64 space-y-2 overflow-y-auto">
              {backups.map((b) => (
                <label
                  key={b.id}
                  className="flex min-h-11 cursor-pointer flex-col gap-1 rounded-[var(--radius)] border border-[var(--border)] px-3 py-3 text-sm text-[var(--foreground)] hover:bg-[var(--muted)]"
                >
                  <div className="flex items-center gap-3">
                    <input
                      type="radio"
                      name="restore-backup"
                      checked={selected?.id === b.id}
                      onChange={() => setSelected(b)}
                      className="icon-4 shrink-0"
                    />
                    <span className="flex-1 font-medium">
                      {new Date(b.timestamp).toLocaleString()}
                    </span>
                    <span className="text-xs text-[var(--muted-foreground)]">{b.title}</span>
                  </div>
                  <span className="pl-7 text-xs text-[var(--muted-foreground)]">{b.detail}</span>
                </label>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                onClick={onClose}
                className="min-h-11 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--muted)] px-3 text-sm text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
              >
                Cancel
              </button>
              <button
                onClick={() => setStep('confirm')}
                disabled={!selected}
                className="min-h-11 rounded-[var(--radius)] bg-[var(--primary)] px-3 text-sm font-semibold text-[var(--primary-foreground)] transition-colors duration-150 hover:bg-[var(--primary-hover)] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
              >
                Continue
              </button>
            </div>
          </>
        )}

        {step === 'confirm' && selected && (
          <>
            <CardTitle id="restore-modal-title" className="text-[var(--foreground)]">
              Confirm Restore
            </CardTitle>
            <Alert variant="error">
              This replaces all current data (sales, customers, credit balances, everything) with
              the backup from {new Date(selected.timestamp).toLocaleString()}. You can&apos;t undo
              this from within Vantis. Vantis will need to restart.
            </Alert>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                onClick={() => setStep('select')}
                className="min-h-11 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--muted)] px-3 text-sm text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
              >
                Go Back
              </button>
              <button
                onClick={() => void confirmRestore()}
                className="min-h-11 rounded-[var(--radius)] bg-[var(--error)] px-3 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
              >
                Restore & Restart
              </button>
            </div>
          </>
        )}

        {step === 'restoring' && (
          <>
            <CardTitle id="restore-modal-title" className="text-[var(--foreground)]">
              Restoring…
            </CardTitle>
            <Alert variant="pending">
              {progress ? `${progress}. ` : 'Getting the backup ready and checking it. '}
              Do not close Vantis.
            </Alert>
          </>
        )}

        {step === 'done' && (
          <>
            <CardTitle id="restore-modal-title" className="text-[var(--foreground)]">
              Backup ready
            </CardTitle>
            <Alert variant="success">
              The backup has been checked and is ready. Restart Vantis now to finish the restore.
            </Alert>
            <button
              onClick={() => void restartNow()}
              className="min-h-11 w-full rounded-[var(--radius)] bg-[var(--primary)] px-3 text-sm font-semibold text-[var(--primary-foreground)] transition-colors duration-150 hover:bg-[var(--primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
            >
              Restart Now
            </button>
          </>
        )}

        {step === 'error' && (
          <>
            <CardTitle id="restore-modal-title" className="text-[var(--foreground)]">
              Restore Failed
            </CardTitle>
            <Alert variant="error">{error}</Alert>
            <button
              onClick={onClose}
              className="min-h-11 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--muted)] px-3 text-sm text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
            >
              Close
            </button>
          </>
        )}
      </Card>
    </div>
  )
}
