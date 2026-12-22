import * as React from 'react'
import { CalendarClock, X } from 'lucide-react'
import { GET_STARTED_URL } from '@shared/links'
import { torontoDate, trialMessage } from '@shared/trial'
import { useLicense } from '../context/LicenseContext'
import { useIsSaleActive } from '../hooks/useSaleInProgress'
import { openExternal } from './HelpLink'

const SEEN_KEY = 'vantis.trialReminderSeenOn'

/**
 * Once a day on the last three days of a free trial. Never modal, and never shown while a sale is
 * being rung up: it waits until the cart is empty.
 */
export function TrialReminderToast(): React.JSX.Element | null {
  const { status } = useLicense()
  const saleActive = useIsSaleActive()
  const [seenOn, setSeenOn] = React.useState(() => localStorage.getItem(SEEN_KEY))
  const today = torontoDate(new Date())

  if (!status?.trialReminder || saleActive || seenOn === today) return null
  const dismiss = (): void => {
    localStorage.setItem(SEEN_KEY, today)
    setSeenOn(today)
  }
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 left-4 z-40 flex max-w-md items-start gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-4 shadow-lg"
    >
      <CalendarClock className="icon-5 mt-0.5 shrink-0 text-[var(--primary)]" aria-hidden="true" />
      <div className="flex-1 text-sm">
        <p>{trialMessage(status.trialDaysLeft ?? 0)}</p>
        <button
          type="button"
          className="mt-2 min-h-11 text-sm font-semibold text-[var(--primary)] underline"
          onClick={() => {
            dismiss()
            openExternal(GET_STARTED_URL)
          }}
        >
          Choose your plan
        </button>
      </div>
      <button
        type="button"
        aria-label="Dismiss trial reminder"
        className="flex h-11 w-11 shrink-0 items-center justify-center text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
        onClick={dismiss}
      >
        <X className="icon-4" />
      </button>
    </div>
  )
}
