import * as React from 'react'
import { DEMO_CASHIER, DEMO_MANAGER, DEMO_PIN } from '../constants'

/** Shown wherever the app asks for a login, so nobody gets stuck in the demo. */
export function PinHint(): React.JSX.Element {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-[70] flex justify-center px-4">
      <p className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] px-4 py-2 text-sm text-[var(--foreground)] shadow-lg">
        Demo logins: <strong>{DEMO_MANAGER}</strong> or <strong>{DEMO_CASHIER}</strong>. The
        password is <strong>{DEMO_PIN}</strong>.
      </p>
    </div>
  )
}
