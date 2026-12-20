import * as React from 'react'
import { Truck, X } from 'lucide-react'

const SEEN_KEY = 'vantis.ordering.noticeSeenAt'

/**
 * Non-blocking notice for Managers: "2 draft orders ready: ...". Appears when the daily job
 * finishes, or at sign-in if a notice arrived while nobody was watching. Never modal.
 */
export function OrderingNoticeToast({
  onReview
}: {
  onReview: () => void
}): React.JSX.Element | null {
  const [notice, setNotice] = React.useState<{ at: string; text: string } | null>(null)

  React.useEffect(() => {
    let alive = true
    void window.api.ordering
      .lastNotice()
      .then((n) => {
        if (alive && n && n.at > (localStorage.getItem(SEEN_KEY) ?? '')) setNotice(n)
      })
      .catch(() => undefined)
    const off = window.api.ordering.onNotice((n) => setNotice(n))
    return () => {
      alive = false
      off()
    }
  }, [])

  if (!notice) return null
  const dismiss = (): void => {
    localStorage.setItem(SEEN_KEY, notice.at)
    setNotice(null)
  }
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 z-40 flex max-w-md items-start gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-4 shadow-lg"
    >
      <Truck className="icon-5 mt-0.5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
      <div className="flex-1 text-sm">
        <p>{notice.text}</p>
        <button
          type="button"
          className="mt-2 min-h-11 text-xs font-semibold text-[var(--primary)] underline"
          onClick={() => {
            dismiss()
            onReview()
          }}
        >
          Review orders
        </button>
      </div>
      <button
        type="button"
        aria-label="Dismiss notice"
        className="flex h-11 w-11 shrink-0 items-center justify-center text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
        onClick={dismiss}
      >
        <X className="icon-4" />
      </button>
    </div>
  )
}
