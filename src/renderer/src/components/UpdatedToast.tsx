import * as React from 'react'
import { CheckCircle2, X } from 'lucide-react'
import type { UpdatedToast as UpdatedToastData } from '../../../shared/types'
import { useCurrentUser } from '../context/CurrentUserContext'

/** One-time, dismissible "Updated to vX" toast with a short What's new. Manager-only. */
export function UpdatedToast(): React.JSX.Element | null {
  const { user } = useCurrentUser()
  const [toast, setToast] = React.useState<UpdatedToastData | null>(null)
  const isManager = user?.role === 'MANAGER'

  React.useEffect(() => {
    if (!isManager) return
    window.api.update
      .takeToast()
      .then(setToast)
      .catch(() => undefined)
  }, [isManager])

  if (!isManager || !toast) return null
  return (
    <div
      role="status"
      className="fixed bottom-4 right-4 z-50 w-80 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-4 text-sm shadow-lg"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold text-[var(--success)]">
          <CheckCircle2 className="icon-4 shrink-0" aria-hidden="true" />
          <span>Updated to v{toast.version}</span>
        </div>
        <button
          onClick={() => setToast(null)}
          aria-label="Dismiss"
          className="-mr-2 -mt-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--radius)] text-[var(--muted-foreground)] hover:bg-[var(--muted)]"
        >
          <X className="icon-4" aria-hidden="true" />
        </button>
      </div>
      {toast.notes && (
        <div className="mt-1">
          <p className="text-xs font-medium text-[var(--muted-foreground)]">What&apos;s new</p>
          <p className="mt-1 max-h-32 overflow-y-auto whitespace-pre-line text-[var(--foreground)]">
            {toast.notes}
          </p>
        </div>
      )}
    </div>
  )
}
