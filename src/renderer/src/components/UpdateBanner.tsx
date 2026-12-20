import * as React from 'react'
import { Download, X } from 'lucide-react'
import { useUpdateStatus } from '../hooks/useUpdateStatus'
import { useCurrentUser } from '../context/CurrentUserContext'

/**
 * Manager-only, non-blocking notice shown once an update is downloaded. Never a modal:
 * checkout must never be interrupted by an update. "Restart now" is refused by the main
 * process while a sale is open, and the message here says so.
 */
export function UpdateBanner(): React.JSX.Element | null {
  const { user } = useCurrentUser()
  const status = useUpdateStatus()
  const [dismissedFor, setDismissedFor] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [note, setNote] = React.useState<string | null>(null)

  if (user?.role !== 'MANAGER') return null
  if (status.state !== 'ready' || dismissedFor === status.version) return null

  const restartNow = async (): Promise<void> => {
    setBusy(true)
    setNote(null)
    try {
      const result = await window.api.update.installNow()
      if (!result.ok) {
        setNote(
          result.reason === 'sale_in_progress'
            ? 'A sale is open. Finish it first, then restart.'
            : 'The update is not ready yet.'
        )
      }
    } catch {
      setNote(
        'Could not restart. The update will install after hours or the next time Vantis restarts.'
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      role="status"
      className="flex items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--muted)] px-4 py-2 text-sm text-[var(--foreground)]"
    >
      <div className="flex items-center gap-2">
        <Download className="icon-4 shrink-0 text-[var(--primary)]" aria-hidden="true" />
        <span>
          Update ready (v{status.version}). It will install after hours or the next time Vantis
          restarts.
          {note && <span className="ml-2 font-medium text-[var(--warning)]">{note}</span>}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          onClick={() => void restartNow()}
          disabled={busy}
          className="min-h-11 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] px-3 text-sm font-medium hover:bg-[var(--border)] disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]"
        >
          Restart now
        </button>
        <button
          onClick={() => setDismissedFor(status.version ?? null)}
          aria-label="Dismiss update notice"
          className="flex h-11 w-11 items-center justify-center rounded-[var(--radius)] text-[var(--muted-foreground)] hover:bg-[var(--border)] hover:text-[var(--foreground)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]"
        >
          <X className="icon-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
