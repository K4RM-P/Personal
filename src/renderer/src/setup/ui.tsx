import * as React from 'react'
import { SETUP_STEPS, stepIndex, type SetupStepId } from '@shared/setup'
import type { HelpSlug } from '@shared/help'
import { HelpLink } from '../components/HelpLink'
import { PracticeBar } from '../components/PracticeMode'

export const primaryButton =
  'min-h-12 rounded-[var(--radius)] bg-[var(--primary)] px-6 text-base font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:opacity-50'
export const secondaryButton =
  'min-h-12 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] px-6 text-base font-semibold text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-50'

export const errorText = (err: unknown): string =>
  (err instanceof Error ? err.message : 'Something went wrong.').replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  )

export interface StepNav {
  stepId: SetupStepId
  /** Set when one step was opened from Settings or the summary, outside the normal run. */
  single: boolean
  back?: () => void
  done: () => void
  skip: () => void
}

export function StepFrame({
  nav,
  title,
  help,
  children,
  onNext,
  nextLabel,
  nextDisabled,
  skippable
}: {
  nav: StepNav
  title: string
  help: HelpSlug
  children: React.ReactNode
  /** Return false to stay on this step. */
  onNext?: () => Promise<boolean | void> | boolean | void
  nextLabel?: string
  nextDisabled?: boolean
  skippable?: boolean
}): React.JSX.Element {
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const index = stepIndex(nav.stepId)

  const next = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      if ((await onNext?.()) !== false) nav.done()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[var(--background)] text-[var(--foreground)]">
      <PracticeBar />
      {!nav.single && (
        <div className="px-6 pt-4">
          <p className="mb-1 text-sm text-[var(--muted-foreground)]">
            Step {index + 1} of {SETUP_STEPS.length}
          </p>
          <div
            role="progressbar"
            aria-valuenow={index + 1}
            aria-valuemin={1}
            aria-valuemax={SETUP_STEPS.length}
            className="h-2 overflow-hidden rounded-full bg-[var(--muted)]"
          >
            <div
              className="h-full bg-[var(--primary)] transition-all"
              style={{ width: `${((index + 1) / SETUP_STEPS.length) * 100}%` }}
            />
          </div>
        </div>
      )}
      <main className="flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-3xl space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-2xl font-bold">{title}</h1>
            <HelpLink slug={help} />
          </div>
          {children}
          {error && (
            <p role="alert" className="text-sm font-medium text-[var(--error)]">
              {error}
            </p>
          )}
        </div>
      </main>
      <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--border)] bg-[var(--card)] px-6 py-4">
        {nav.back ? (
          <button type="button" className={secondaryButton} onClick={nav.back}>
            {nav.single ? 'Close' : 'Back'}
          </button>
        ) : (
          <span />
        )}
        <div className="flex gap-3">
          {skippable && !nav.single && (
            <button type="button" className={secondaryButton} onClick={nav.skip}>
              Skip for now
            </button>
          )}
          <button
            type="button"
            className={primaryButton}
            disabled={busy || nextDisabled}
            onClick={() => void next()}
          >
            {busy ? 'Working…' : (nextLabel ?? (nav.single ? 'Save and close' : 'Next'))}
          </button>
        </div>
      </footer>
    </div>
  )
}

export function Field({
  label,
  hint,
  ...input
}: React.InputHTMLAttributes<HTMLInputElement> & {
  label: string
  hint?: string
}): React.JSX.Element {
  const id = React.useId()
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {label}
      </label>
      <input id={id} {...input} className="input" />
      {hint && <p className="mt-1 text-xs text-[var(--muted-foreground)]">{hint}</p>}
    </div>
  )
}
