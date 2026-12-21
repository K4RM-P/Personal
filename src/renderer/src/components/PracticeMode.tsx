import * as React from 'react'
import { PRACTICE_CHANGED_EVENT } from '@shared/practice'
import { friendlyErrorMessage } from '@shared/license'
import { usePracticeState } from '../lib/practice'
import { Switch } from './ui/Switch'
import { Alert } from './ui/Alert'

/** Amber bar across the top of every screen while practising. */
export function PracticeBar(): React.JSX.Element | null {
  const { enabled } = usePracticeState()
  if (!enabled) return null
  return (
    <div
      role="status"
      className="shrink-0 bg-amber-400 px-4 py-2 text-center text-sm font-bold tracking-wide text-amber-950"
    >
      PRACTICE MODE
      <span className="ml-3 font-medium">Nothing here is a real sale.</span>
    </div>
  )
}

export function PracticeToggle(): React.JSX.Element {
  const { enabled } = usePracticeState()
  const [askClear, setAskClear] = React.useState(0)
  const [error, setError] = React.useState<string | null>(null)

  const set = async (on: boolean): Promise<void> => {
    setError(null)
    try {
      const next = await window.api.practice.set(on)
      window.dispatchEvent(new Event(PRACTICE_CHANGED_EVENT))
      setAskClear(!on ? next.sales : 0)
    } catch (err) {
      setError(friendlyErrorMessage(err).replace(/^Error invoking remote method '[^']+': Error: /, ''))
    }
  }

  const clear = async (): Promise<void> => {
    await window.api.practice.clear()
    window.dispatchEvent(new Event(PRACTICE_CHANGED_EVENT))
    setAskClear(0)
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="font-semibold text-[var(--foreground)]">Practice mode</p>
          <p className="text-sm text-[var(--muted-foreground)]">
            Try sales safely. Nothing changes stock, customer tabs, points or reports, and no card is
            charged by Vantis.
          </p>
        </div>
        <Switch checked={enabled} onCheckedChange={(v) => void set(v)} />
      </div>
      {error && <Alert variant="error">{error}</Alert>}
      {askClear > 0 && !enabled && (
        <Alert variant="warning">
          <span className="mr-3">
            Clear {askClear} practice {askClear === 1 ? 'sale' : 'sales'}? Real sales are not
            affected.
          </span>
          <button type="button" className="mr-3 min-h-9 font-semibold underline" onClick={() => void clear()}>
            Clear them
          </button>
          <button type="button" className="min-h-9 font-semibold underline" onClick={() => setAskClear(0)}>
            Keep them
          </button>
        </Alert>
      )}
    </div>
  )
}
