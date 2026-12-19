import * as React from 'react'
import { AlertTriangle, LifeBuoy } from 'lucide-react'
import { OPEN_REPORT_PROBLEM_EVENT } from './SupportHost'

/**
 * Shown INSTEAD of the app when the first launch after an update could not finish its
 * database migration. The database has been put back to its pre-update state, so nothing
 * is lost, but the new version must not run on it.
 */
export function UpdateFailedScreen({ restored }: { restored: boolean }): React.JSX.Element {
  return (
    <div className="flex h-screen w-screen items-center justify-center bg-[var(--background)] p-8">
      <div className="max-w-md rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-8 text-center">
        <AlertTriangle className="mx-auto icon-5 text-[var(--warning)]" aria-hidden="true" />
        <h1 className="mt-3 text-lg font-semibold text-[var(--foreground)]">
          Update couldn&apos;t finish
        </h1>
        <p className="mt-2 text-sm text-[var(--foreground)]">
          {restored
            ? 'Update couldn’t finish. Your data is safe. Contact Vantis.'
            : 'Update couldn’t finish. Contact Vantis right away before using this computer.'}
        </p>
        <p className="mt-2 text-xs text-[var(--muted-foreground)]">
          Vantis will keep looking for a fixed version in the background.
        </p>
        <button
          onClick={() => window.dispatchEvent(new Event(OPEN_REPORT_PROBLEM_EVENT))}
          className="mt-5 inline-flex min-h-11 items-center justify-center gap-2 rounded-[var(--radius)] bg-[var(--primary)] px-4 text-sm font-medium text-[var(--primary-foreground)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
        >
          <LifeBuoy className="icon-4" aria-hidden="true" /> Report a problem
        </button>
      </div>
    </div>
  )
}
