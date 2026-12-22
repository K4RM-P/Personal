/** Everything the demo adds around the app: the banner, demo messages, receipts and card prompts. */
import * as React from 'react'
import { CreditCard, X } from 'lucide-react'
import { formatCurrency } from '@shared/formatCurrency'
import { BOOK_CALL_URL, GET_VANTIS_URL } from '../constants'
import { demoUi } from './demoUi'

const linkClass =
  'rounded px-2 py-1 text-[13px]! font-semibold! underline underline-offset-2 hover:bg-white/15'

function Banner(): React.JSX.Element {
  return (
    <div className="demo-banner fixed inset-x-0 top-0 z-[90] flex items-center gap-2 bg-[#0f2f4a] px-4 text-[13px] text-white">
      <p className="min-w-0 flex-1 truncate">Demo with sample data. Nothing is saved.</p>
      <button type="button" className={linkClass} onClick={() => location.reload()}>
        Reset demo
      </button>
      <a className={linkClass} href={BOOK_CALL_URL} target="_blank" rel="noreferrer">
        Book a call
      </a>
      <a
        className="rounded bg-white px-3 py-1 font-semibold text-[#0f2f4a] hover:bg-white/90"
        href={GET_VANTIS_URL}
        target="_blank"
        rel="noreferrer"
      >
        Get Vantis
      </a>
    </div>
  )
}

function Overlay({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4"
    >
      {children}
    </div>
  )
}

export function DemoChrome(): React.JSX.Element {
  const { toasts, document, terminal } = React.useSyncExternalStore(demoUi.subscribe, demoUi.get)

  return (
    <>
      <Banner />

      {document && (
        <Overlay label={document.title}>
          <div className="flex max-h-[85vh] w-[420px] flex-col rounded-[var(--radius)] bg-[var(--card)] shadow-xl">
            <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
              <div>
                <h2 className="text-sm font-semibold text-[var(--foreground)]">{document.title}</h2>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Demo: shown on screen instead of printing.
                </p>
              </div>
              <button
                type="button"
                autoFocus
                onClick={demoUi.closeDocument}
                className="flex min-h-11 items-center gap-1 rounded-[var(--radius)] border border-[var(--border)] px-3 text-sm text-[var(--foreground)]"
              >
                <X className="icon-4" aria-hidden="true" /> Close
              </button>
            </div>
            <iframe
              title={document.title}
              sandbox=""
              srcDoc={document.html}
              className="h-[60vh] w-full bg-white"
            />
          </div>
        </Overlay>
      )}

      {terminal && (
        <Overlay label="Demo card terminal">
          <div className="w-[400px] space-y-4 rounded-[var(--radius)] bg-[var(--card)] p-6 text-center shadow-xl">
            <CreditCard className="mx-auto h-10 w-10 text-[var(--primary)]" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold text-[var(--foreground)]">
                Demo card terminal
              </h2>
              <p className="text-sm text-[var(--muted-foreground)]">
                {terminal.kind === 'refund' ? 'Refund' : 'Charge'} of{' '}
                <strong>{formatCurrency(terminal.amountCents)}</strong>. No card is needed and no
                money moves.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => demoUi.answerTerminal(false)}
                className="min-h-11 rounded-[var(--radius)] border border-[var(--error)] px-3 text-sm font-semibold text-[var(--error)]"
              >
                Simulate declined
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => demoUi.answerTerminal(true)}
                className="min-h-11 rounded-[var(--radius)] bg-[var(--primary)] px-3 text-sm font-semibold text-[var(--primary-foreground)]"
              >
                Simulate approved
              </button>
            </div>
          </div>
        </Overlay>
      )}

      <div
        role="status"
        className="pointer-events-none fixed bottom-4 left-1/2 z-[85] flex -translate-x-1/2 flex-col items-center gap-2"
      >
        {toasts.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => demoUi.dismissToast(t.id)}
            className="pointer-events-auto rounded-[var(--radius)] bg-[#0f2f4a] px-4 py-2 text-sm text-white shadow-lg"
          >
            {t.text}
          </button>
        ))}
      </div>
    </>
  )
}
