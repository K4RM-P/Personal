import * as React from 'react'
import { Loader2, XCircle, CreditCard } from 'lucide-react'
import { Card, CardTitle, CardDescription } from './ui/Card'
import { formatCurrency } from '@shared/formatCurrency'

/**
 * Shown while a card request is on the terminal. Amount, live status from the provider, and Cancel.
 * Cancel only sends the provider's cancel call; the sale is not told "cancelled" until the provider confirms.
 */
export function TerminalWaitPanel(props: {
  title?: string
  amountCents: number
  message: string
  canCancel: boolean
  cancelling: boolean
  onCancel: () => void
}): React.JSX.Element {
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      role="alertdialog"
      aria-live="polite"
      aria-label="Waiting for the terminal"
    >
      <Card className="w-[440px] max-w-full bg-[var(--card)] p-6 space-y-4">
        <div>
          <CardTitle className="flex items-center gap-2 text-[var(--foreground)]">
            <CreditCard className="icon-5" /> {props.title ?? 'Waiting for customer on terminal'}
          </CardTitle>
          <CardDescription className="text-[var(--muted-foreground)]">
            Do not take another payment until this finishes.
          </CardDescription>
        </div>
        <div className="rounded-[var(--radius)] border border-[var(--primary)] bg-[var(--muted)] px-4 py-3 text-center">
          <div className="text-xs font-semibold text-[var(--muted-foreground)]">
            Amount on the terminal
          </div>
          <div className="text-4xl font-bold text-[var(--primary)]">
            {formatCurrency(props.amountCents)}
          </div>
        </div>
        <div className="flex items-center gap-2 text-sm" role="status">
          <Loader2 className="icon-4 animate-spin" />
          <span>{props.message}</span>
        </div>
        {!props.canCancel && (
          <p className="text-xs text-[var(--muted-foreground)]">
            This terminal cannot be cancelled from the POS. To stop, press Cancel on the terminal
            itself.
          </p>
        )}
        <button
          onClick={props.onCancel}
          disabled={!props.canCancel || props.cancelling}
          className="flex min-h-11 w-full items-center justify-center gap-2 rounded-[var(--radius)] border border-[var(--error)] px-3 text-sm font-semibold text-[var(--error)] disabled:opacity-50"
        >
          <XCircle className="icon-4" /> {props.cancelling ? 'Cancelling...' : 'Cancel payment'}
        </button>
      </Card>
    </div>
  )
}
