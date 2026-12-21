import * as React from 'react'
import { Vault } from 'lucide-react'
import { ManagerAuthModal } from './ManagerAuthModal'
import { Alert } from './ui/Alert'

/** F8 opens the "No sale" flow from the checkout screen. Nothing else in the app uses F8. */
export const NO_SALE_KEY = 'F8'

/**
 * "No sale / Open drawer". A manager signs in through the quick prompt (the cashier stays
 * signed in), may give a reason, and the open is logged.
 */
export function NoSaleButton(): React.JSX.Element {
  const [step, setStep] = React.useState<'idle' | 'auth' | 'reason'>('idle')
  const [managerId, setManagerId] = React.useState<number | null>(null)
  const [reason, setReason] = React.useState('')
  const [result, setResult] = React.useState<{ ok: boolean; message: string } | null>(null)
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === NO_SALE_KEY && !e.repeat) {
        e.preventDefault()
        setResult(null)
        setStep('auth')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const open = async (): Promise<void> => {
    if (managerId === null) return
    setBusy(true)
    try {
      const r = await window.api.drawer.noSale({ managerId, reason: reason.trim() || undefined })
      setResult(
        r.ok
          ? { ok: true, message: 'Drawer opened.' }
          : {
              ok: false,
              message: `Couldn't open the cash drawer. Use the drawer key. (${r.message})`
            }
      )
    } catch (err) {
      setResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Could not open the drawer.'
      })
    } finally {
      setBusy(false)
      setStep('idle')
      setReason('')
      setManagerId(null)
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setResult(null)
          setStep('auth')
        }}
        title={`No sale (${NO_SALE_KEY})`}
        className="flex min-h-9 items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--muted)] px-3 text-sm font-medium text-[var(--foreground)] hover:bg-[var(--card)]"
      >
        <Vault className="icon-4" /> No sale / Open drawer
      </button>
      {result && (
        <div className="fixed bottom-4 right-4 z-50 max-w-sm" role="status">
          <Alert variant={result.ok ? 'success' : 'error'}>{result.message}</Alert>
        </div>
      )}
      {step === 'auth' && (
        <ManagerAuthModal
          description="Opening the drawer without a sale needs a Manager. Enter manager credentials."
          onCancel={() => setStep('idle')}
          onSuccess={(manager) => {
            setManagerId(manager.id)
            setStep('reason')
          }}
        />
      )}
      {step === 'reason' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-sm space-y-3 rounded-[var(--radius)] bg-[var(--card)] p-5">
            <h2 className="text-lg font-semibold">Open the drawer</h2>
            <label className="block text-sm font-medium">
              Reason (optional)
              <input
                autoFocus
                className="input mt-1"
                value={reason}
                maxLength={200}
                onChange={(e) => setReason(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void open()}
                placeholder="For example: make change"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="min-h-11 rounded-[var(--radius)] border border-[var(--border)] px-4 text-sm font-semibold"
                onClick={() => setStep('idle')}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                className="min-h-11 rounded-[var(--radius)] bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-foreground)] disabled:opacity-50"
                onClick={() => void open()}
              >
                Open drawer
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

/** Non-blocking toast when an automatic open (sale, refund, tab payment) fails. */
export function DrawerFailureToast(): React.JSX.Element | null {
  const [message, setMessage] = React.useState<string | null>(null)
  React.useEffect(() => window.api.drawer.onFailed((m) => setMessage(m)), [])
  React.useEffect(() => {
    if (!message) return
    const t = setTimeout(() => setMessage(null), 8000)
    return () => clearTimeout(t)
  }, [message])
  if (!message) return null
  return (
    <div role="status" aria-live="polite" className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2">
      <Alert variant="warning">
        {message}{' '}
        <button
          type="button"
          className="ml-2 min-h-9 font-semibold underline"
          onClick={() => setMessage(null)}
        >
          Dismiss
        </button>
      </Alert>
    </div>
  )
}
