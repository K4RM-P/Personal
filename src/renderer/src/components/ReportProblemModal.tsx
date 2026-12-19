import * as React from 'react'
import { Card, CardTitle, CardDescription } from './ui/Card'
import { Alert } from './ui/Alert'
import type {
  SupportPreview,
  SupportReportInput,
  SupportSeverity,
  SupportSubmitResult
} from '@shared/types'

const SEVERITIES: { id: SupportSeverity; label: string; hint: string }[] = [
  { id: 'low', label: 'Low', hint: 'A small annoyance' },
  { id: 'normal', label: 'Normal', hint: 'Something is wrong' },
  { id: 'urgent', label: 'Urgent', hint: "Can't sell" }
]

interface Props {
  onClose: () => void
}

/** Available to every role in every license state. */
export function ReportProblemModal({ onClose }: Props): React.JSX.Element {
  const [whatHappened, setWhatHappened] = React.useState('')
  const [expected, setExpected] = React.useState('')
  const [severity, setSeverity] = React.useState<SupportSeverity>('normal')
  const [includeScreenshot, setIncludeScreenshot] = React.useState(false)
  const [showPreview, setShowPreview] = React.useState(false)
  const [preview, setPreview] = React.useState<SupportPreview | null>(null)
  const [previewLoading, setPreviewLoading] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [result, setResult] = React.useState<SupportSubmitResult | null>(null)

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, busy])

  const input = React.useMemo<SupportReportInput>(
    () => ({ whatHappened, expected: expected || undefined, severity, includeScreenshot }),
    [whatHappened, expected, severity, includeScreenshot]
  )

  const loadPreview = React.useCallback(async (): Promise<void> => {
    setPreviewLoading(true)
    try {
      setPreview(await window.api.support.collectDiagnostics(input))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not prepare the report.')
    } finally {
      setPreviewLoading(false)
    }
  }, [input])

  const togglePreview = (): void => {
    const next = !showPreview
    setShowPreview(next)
    if (next) void loadPreview()
  }

  const submit = async (): Promise<void> => {
    setError(null)
    if (!whatHappened.trim()) {
      setError('Please tell us what happened.')
      return
    }
    setBusy(true)
    try {
      // If the user opened the preview, send exactly what they saw (same diagnostics object).
      const res = await window.api.support.submit({
        input,
        preview: showPreview && preview ? { ...preview, fields: { ...preview.fields } } : undefined
      })
      if (res.kind === 'rejected') setError(res.message)
      else setResult(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send the report.')
    } finally {
      setBusy(false)
    }
  }

  // The preview shows the exact JSON that is POSTed (screenshot noted separately).
  const previewJson = preview
    ? JSON.stringify(
        {
          licenseKey: preview.hasLicenseKey ? '(your license key — added when sending)' : null,
          deviceId: '(this device — added when sending)',
          subject: preview.fields.subject,
          description: preview.fields.description,
          severity: preview.fields.severity,
          appVersion: preview.fields.appVersion,
          os: preview.fields.os,
          diagnostics: preview.fields.diagnostics,
          screenshot: preview.willSendScreenshot
            ? '(PNG of the Vantis window, taken when you press Send)'
            : null
        },
        null,
        2
      )
    : ''

  const field =
    'w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-2 text-sm text-[var(--foreground)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]'

  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
    >
      <Card
        role="dialog"
        aria-modal="true"
        aria-labelledby="report-problem-title"
        className="max-h-[92vh] w-[640px] max-w-full space-y-4 overflow-y-auto p-6 shadow-lg"
      >
        <div>
          <CardTitle id="report-problem-title">Report a problem</CardTitle>
          <CardDescription>
            Tell Vantis what went wrong. You&apos;ll get a reply by email, and you can follow it in
            the Vantis portal.
          </CardDescription>
        </div>

        {result ? (
          <div className="space-y-4">
            {result.kind === 'sent' ? (
              <Alert variant="success">
                Thanks. Your ticket number is <strong>{result.ticketNumber}</strong>. You&apos;ll
                get a reply by email, and you can follow it in the Vantis portal.
              </Alert>
            ) : result.kind === 'queued' && result.reason === 'no_license_key' ? (
              <Alert variant="warning">
                Saved on this computer. This copy of Vantis isn&apos;t activated yet, so it
                can&apos;t be sent. A Manager can add the license key in Settings → License, and the
                report will be sent automatically.
              </Alert>
            ) : (
              <Alert variant="info">
                Saved, will send when you&apos;re back online. Nothing more to do.
              </Alert>
            )}
            <div className="flex justify-end">
              <button
                onClick={onClose}
                className="min-h-11 rounded-[var(--radius)] bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <>
            {error && <Alert variant="error">{error}</Alert>}

            <div>
              <label
                htmlFor="rp-what"
                className="mb-1 block text-xs font-medium text-[var(--foreground)]"
              >
                What happened? <span className="text-[var(--error)]">*</span>
              </label>
              <textarea
                id="rp-what"
                autoFocus
                rows={4}
                value={whatHappened}
                onChange={(e) => setWhatHappened(e.target.value)}
                maxLength={9000}
                className={field}
              />
              <p className="mt-1 text-xs text-[var(--muted-foreground)]">
                Please don&apos;t include patient names, prescriptions or other private health
                information. What you type here is sent exactly as written.
              </p>
            </div>

            <div>
              <label
                htmlFor="rp-expected"
                className="mb-1 block text-xs font-medium text-[var(--foreground)]"
              >
                What did you expect? (optional)
              </label>
              <textarea
                id="rp-expected"
                rows={2}
                value={expected}
                onChange={(e) => setExpected(e.target.value)}
                maxLength={900}
                className={field}
              />
            </div>

            <fieldset>
              <legend className="mb-1 text-xs font-medium text-[var(--foreground)]">
                How serious is it?
              </legend>
              <div className="grid grid-cols-3 gap-2">
                {SEVERITIES.map((s) => (
                  <label
                    key={s.id}
                    className={`flex min-h-11 cursor-pointer flex-col justify-center rounded-[var(--radius)] border px-3 py-1 text-sm ${
                      severity === s.id
                        ? 'border-[var(--primary)] bg-[var(--muted)]'
                        : 'border-[var(--border)]'
                    }`}
                  >
                    <span className="flex items-center gap-2 font-medium text-[var(--foreground)]">
                      <input
                        type="radio"
                        name="rp-severity"
                        checked={severity === s.id}
                        onChange={() => setSeverity(s.id)}
                      />
                      {s.label}
                    </span>
                    <span className="text-xs text-[var(--muted-foreground)]">{s.hint}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <label className="flex min-h-9 items-center gap-2 text-sm text-[var(--foreground)]">
              <input
                type="checkbox"
                checked={includeScreenshot}
                onChange={(e) => setIncludeScreenshot(e.target.checked)}
              />
              Include a screenshot of the Vantis window
            </label>

            <div className="rounded-[var(--radius)] border border-[var(--border)]">
              <button
                type="button"
                onClick={togglePreview}
                aria-expanded={showPreview}
                className="flex min-h-11 w-full items-center justify-between px-3 text-left text-sm font-medium text-[var(--foreground)] hover:bg-[var(--muted)]"
              >
                <span>See what will be sent</span>
                <span aria-hidden="true">{showPreview ? '−' : '+'}</span>
              </button>
              {showPreview && (
                <div className="space-y-2 border-t border-[var(--border)] p-3">
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Customer names, phone numbers, emails, addresses and tab details are removed
                    automatically. This is exactly what gets sent.
                    {preview ? ` (${preview.redactions} item(s) removed)` : ''}
                  </p>
                  {previewLoading ? (
                    <p className="text-sm text-[var(--muted-foreground)]">Preparing…</p>
                  ) : (
                    <pre className="max-h-64 overflow-auto rounded-[var(--radius)] bg-[var(--muted)] p-2 text-xs text-[var(--foreground)]">
                      {previewJson}
                    </pre>
                  )}
                  <button
                    type="button"
                    onClick={() => void loadPreview()}
                    className="min-h-9 text-xs text-[var(--muted-foreground)] underline"
                  >
                    Refresh preview
                  </button>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-3 pt-1">
              <button
                onClick={onClose}
                disabled={busy}
                className="min-h-11 rounded-[var(--radius)] border border-[var(--border)] px-4 text-sm text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={() => void submit()}
                disabled={busy || !whatHappened.trim()}
                className="min-h-11 rounded-[var(--radius)] bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:opacity-50"
              >
                {busy ? 'Sending…' : 'Send report'}
              </button>
            </div>
          </>
        )}
      </Card>
    </div>
  )
}
