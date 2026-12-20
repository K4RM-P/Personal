import * as React from 'react'
import { CheckCircle2, HelpCircle, Loader2, RotateCcw, ShieldAlert, XCircle } from 'lucide-react'
import { Card, CardTitle, CardDescription } from './ui/Card'
import { formatCurrency } from '@shared/formatCurrency'
import type { AttemptDTO, TerminalOutcomeDTO } from '@shared/terminalTypes'

type View =
  | { kind: 'checking' }
  | { kind: 'approved'; attempt: AttemptDTO }
  | { kind: 'not-charged'; message: string }
  | { kind: 'unknown'; message: string }

/**
 * Recovery screen for a card payment with an unknown result (timeout, crash, network drop, restart).
 * It only ever asks the provider. It never re-sends the charge.
 * "Checking with the terminal..." then Approved, Not charged, or Still unknown, check the terminal or call support.
 */
export function UnknownPaymentModal(props: {
  attempt: AttemptDTO
  isManager: boolean
  /** Remaining on the open sale, if any. When the charge was approved and fits, the cashier can apply it. */
  remainingCents?: number
  onApplyApproved?: (a: AttemptDTO) => void
  onClose: () => void
}): React.JSX.Element {
  const [view, setView] = React.useState<View>({ kind: 'checking' })
  const [note, setNote] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [refundMsg, setRefundMsg] = React.useState<string | null>(null)

  const apply = React.useCallback((o: TerminalOutcomeDTO) => {
    if (o.status === 'APPROVED' && o.attempt) setView({ kind: 'approved', attempt: o.attempt })
    else if (o.status === 'DECLINED' || o.status === 'CANCELLED')
      setView({ kind: 'not-charged', message: o.message })
    else setView({ kind: 'unknown', message: o.message })
  }, [])

  const check = React.useCallback(async () => {
    setView({ kind: 'checking' })
    try {
      apply(await window.api.terminal.resolve(props.attempt.id))
    } catch (e) {
      setView({ kind: 'unknown', message: (e as Error).message })
    }
  }, [apply, props.attempt.id])

  React.useEffect(() => {
    void check()
  }, [check])

  const manual = async (decision: 'NOT_CHARGED' | 'CHARGED'): Promise<void> => {
    setBusy(true)
    try {
      apply(
        await window.api.terminal.manualResolve({ attemptId: props.attempt.id, decision, note })
      )
    } finally {
      setBusy(false)
    }
  }

  const refundIt = async (a: AttemptDTO): Promise<void> => {
    setBusy(true)
    setRefundMsg(null)
    try {
      const r = await window.api.terminal.refund({
        attemptId: a.id,
        amountCents: a.amountCents - a.refundedCents,
        reason: 'Unfinished sale'
      })
      setRefundMsg(r.message)
    } finally {
      setBusy(false)
    }
  }

  const btn =
    'flex min-h-11 w-full items-center justify-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--muted)] px-3 text-sm font-medium text-[var(--foreground)] disabled:opacity-50'
  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-4"
      role="alertdialog"
      aria-label="Card payment result unknown"
    >
      <Card className="w-[480px] max-w-full bg-[var(--card)] p-6 space-y-4">
        <div>
          <CardTitle className="flex items-center gap-2 text-[var(--foreground)]">
            <HelpCircle className="icon-5" /> Card payment needs checking
          </CardTitle>
          <CardDescription className="text-[var(--muted-foreground)]">
            {formatCurrency(props.attempt.amountCents)} on{' '}
            {new Date(props.attempt.createdAt).toLocaleString()}. New card payments are paused until
            this is settled.
          </CardDescription>
        </div>

        {view.kind === 'checking' && (
          <div className="flex items-center gap-2 text-sm" role="status">
            <Loader2 className="icon-4 animate-spin" /> Checking with the terminal...
          </div>
        )}

        {view.kind === 'approved' && (
          <div className="space-y-3">
            <div
              className="flex items-center gap-2 text-sm font-semibold text-[var(--success)]"
              role="status"
            >
              <CheckCircle2 className="icon-4" /> Approved. The customer was charged{' '}
              {formatCurrency(view.attempt.amountCents)}.
            </div>
            {props.onApplyApproved &&
              props.remainingCents !== undefined &&
              view.attempt.amountCents <= props.remainingCents && (
                <button className={btn} onClick={() => props.onApplyApproved?.(view.attempt)}>
                  <CheckCircle2 className="icon-4" /> Use it as payment on this sale
                </button>
              )}
            {props.isManager && !refundMsg && (
              <button className={btn} disabled={busy} onClick={() => void refundIt(view.attempt)}>
                <RotateCcw className="icon-4" /> Refund it to the customer
              </button>
            )}
            {refundMsg && (
              <p className="text-sm" role="status">
                {refundMsg}
              </p>
            )}
          </div>
        )}

        {view.kind === 'not-charged' && (
          <div className="flex items-center gap-2 text-sm font-semibold" role="status">
            <XCircle className="icon-4" /> Not charged. {view.message}
          </div>
        )}

        {view.kind === 'unknown' && (
          <div className="space-y-3">
            <div className="flex items-start gap-2 text-sm" role="status">
              <ShieldAlert className="icon-4 shrink-0" />{' '}
              <span>Still unknown, check the terminal or call support. {view.message}</span>
            </div>
            <button className={btn} disabled={busy} onClick={() => void check()}>
              <RotateCcw className="icon-4" /> Check again
            </button>
            {props.isManager ? (
              <div className="space-y-2 rounded-[var(--radius)] border border-[var(--border)] p-3">
                <label className="block text-xs text-[var(--muted-foreground)]">
                  Manager only: what you verified on the terminal receipt or the processor dashboard
                </label>
                <input
                  className="input"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="e.g. no charge on the Helcim dashboard"
                />
                <div className="flex gap-2">
                  <button
                    className={btn}
                    disabled={busy || !note.trim()}
                    onClick={() => void manual('NOT_CHARGED')}
                  >
                    Not charged
                  </button>
                  <button
                    className={btn}
                    disabled={busy || !note.trim()}
                    onClick={() => void manual('CHARGED')}
                  >
                    Was charged
                  </button>
                </div>
              </div>
            ) : (
              <p className="text-xs text-[var(--muted-foreground)]">
                A Manager can settle this by confirming what the terminal receipt shows.
              </p>
            )}
          </div>
        )}

        <button className={btn} onClick={props.onClose} disabled={view.kind === 'checking'}>
          Close
        </button>
      </Card>
    </div>
  )
}
