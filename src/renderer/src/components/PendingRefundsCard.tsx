import * as React from 'react'
import { Alert } from './ui/Alert'
import { Card, CardHeader, CardTitle, CardDescription } from './ui/Card'
import { formatCurrency } from '@shared/formatCurrency'
import type { PendingRefund } from '@shared/types'
import { errorText } from '../setup/ui'

/**
 * E-transfer refunds a manager still has to send. Shown to managers above the reports and past
 * sales until each one is marked as sent. Renders nothing when there are none.
 */
export function PendingRefundsCard({
  reloadKey,
  onSent
}: {
  /** Change this to load the list again, for example after a new refund. */
  reloadKey?: number
  onSent?: () => void
}): React.JSX.Element | null {
  const [refunds, setRefunds] = React.useState<PendingRefund[]>([])
  const [confirmingId, setConfirmingId] = React.useState<number | null>(null)
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const load = React.useCallback(async (): Promise<void> => {
    try {
      setRefunds(await window.api.refund.listPending())
    } catch (e) {
      setError(errorText(e))
    }
  }, [])

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load, reloadKey])

  const markSent = async (id: number): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      await window.api.refund.markSent(id)
      setConfirmingId(null)
      onSent?.()
    } catch (e) {
      setError(errorText(e))
    } finally {
      await load()
      setSaving(false)
    }
  }

  if (refunds.length === 0 && !error) return null
  const total = refunds.reduce((sum, r) => sum + r.amountCents, 0)

  return (
    <Card className="border-[var(--warning)]">
      <CardHeader>
        <CardTitle>
          {refunds.length === 1
            ? '1 e-transfer refund to send'
            : `${refunds.length} e-transfer refunds to send`}
        </CardTitle>
        <CardDescription>
          {formatCurrency(total)} was promised but not marked as sent, so reports do not count it
          yet. Send each one from your bank, then mark it here.
        </CardDescription>
      </CardHeader>
      {error && <Alert variant="error">{error}</Alert>}
      <ul className="mt-2 max-h-80 divide-y divide-[var(--border)] overflow-y-auto text-sm">
        {refunds.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-[var(--foreground)]">
                {formatCurrency(r.amountCents)} to {r.customerEmail || 'no email saved'}
              </p>
              <p className="text-[var(--muted-foreground)]">
                Sale {r.receiptNumber}
                {r.customerName ? `, ${r.customerName}` : ''}. Refunded{' '}
                {new Date(r.createdAt).toLocaleDateString('en-CA', { dateStyle: 'medium' })}.
                {r.saleVoided && ' This sale was voided, so check whether it still needs sending.'}
              </p>
            </div>
            {confirmingId === r.id ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[var(--foreground)]">
                  Already sent? It will come off today&apos;s sales.
                </span>
                <button
                  type="button"
                  autoFocus
                  disabled={saving}
                  onClick={() => void markSent(r.id)}
                  className="min-h-11 rounded-[var(--radius)] bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:opacity-50"
                >
                  {saving ? 'Saving…' : 'Yes, it was sent'}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setConfirmingId(null)}
                  className="min-h-11 rounded-[var(--radius)] border border-[var(--border)] px-4 text-sm text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-50"
                >
                  Not yet
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => setConfirmingId(r.id)}
                className="min-h-11 rounded-[var(--radius)] border border-[var(--border)] px-4 text-sm font-semibold text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-50"
              >
                Mark as sent
              </button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  )
}
