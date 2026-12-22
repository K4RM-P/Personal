/**
 * The installed app skips this step for a signed-in manager. The demo always asks, with the PIN
 * on screen, so visitors can see that refunds need a manager. The check itself is the real one.
 */
import * as React from 'react'
import { Lock } from 'lucide-react'
import type { AuthUser } from '@shared/types'
import { RefundSalesScreen } from '../../renderer/src/components/RefundSalesScreen'
import { Alert } from '../../renderer/src/components/ui/Alert'
import { Card, CardDescription, CardTitle } from '../../renderer/src/components/ui/Card'
import { DEMO_MANAGER, DEMO_PIN } from '../constants'

export function RefundsScreen({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [manager, setManager] = React.useState<AuthUser | null>(null)
  const [pin, setPin] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)

  if (manager) return <RefundSalesScreen manager={manager} onExit={onClose} />

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    const result = await window.api.auth.verifyManager(DEMO_MANAGER, pin)
    if ('error' in result) setError(`That PIN is not right. The demo PIN is ${DEMO_PIN}.`)
    else setManager(result.user)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
      <Card className="w-[420px] border-[var(--primary)] bg-[var(--card)] p-6">
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          <div className="flex items-start gap-2">
            <Lock className="icon-5 mt-0.5 shrink-0 text-[var(--warning)]" aria-hidden="true" />
            <div>
              <CardTitle className="text-[var(--foreground)]">Manager PIN</CardTitle>
              <CardDescription>
                Refunds need a manager. The demo PIN is <strong>{DEMO_PIN}</strong>.
              </CardDescription>
            </div>
          </div>
          {error && <Alert variant="error">{error}</Alert>}
          <input
            type="password"
            inputMode="numeric"
            aria-label="Manager PIN"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            className="input"
            autoFocus
          />
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-11 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--muted)] px-3 text-sm text-[var(--foreground)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="min-h-11 rounded-[var(--radius)] bg-[var(--primary)] px-3 text-sm font-semibold text-[var(--primary-foreground)] transition-colors duration-150 hover:bg-[var(--primary-hover)]"
            >
              Continue
            </button>
          </div>
        </form>
      </Card>
    </div>
  )
}
