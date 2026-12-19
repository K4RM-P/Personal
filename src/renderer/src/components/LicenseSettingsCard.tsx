import * as React from 'react'
import { Card, CardHeader, CardTitle, CardDescription } from './ui/Card'
import { Alert } from './ui/Alert'
import { useLicense } from '../context/LicenseContext'

const STATE_LABEL: Record<string, string> = {
  active: 'Active',
  grace: 'Active (notice)',
  restricted: 'Read-only mode'
}

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : 'Never'
}

/** Settings → License (Manager only: the Settings screen is manager-only nav and main re-checks). */
export function LicenseSettingsCard(): React.JSX.Element {
  const { status, refresh } = useLicense()
  const [key, setKey] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [message, setMessage] = React.useState<{
    type: 'success' | 'error' | 'info'
    text: string
  } | null>(null)
  const [portalDraft, setPortalDraft] = React.useState<string | null>(null)
  const [showAdvanced, setShowAdvanced] = React.useState(false)

  const portalUrl = portalDraft ?? status?.portalUrlOverride ?? ''

  if (!status)
    return (
      <Card>
        <p className="text-sm text-[var(--muted-foreground)]">Loading license…</p>
      </Card>
    )

  const activate = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    setBusy(true)
    setMessage(null)
    try {
      const res = await window.api.license.activate(key)
      if (res.ok) {
        setKey('')
        setMessage({ type: 'success', text: 'Activated. Thank you!' })
      } else {
        setMessage({ type: 'error', text: res.error ?? 'Activation failed.' })
      }
      await refresh()
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : 'Activation failed.' })
    } finally {
      setBusy(false)
    }
  }

  const checkNow = async (): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      const res = await window.api.license.checkNow()
      setMessage(
        res.deferred
          ? {
              type: 'info',
              text: 'A sale is in progress. Vantis will check as soon as it is finished.'
            }
          : res.status.lastCheckError
            ? { type: 'error', text: res.status.lastCheckError }
            : { type: 'success', text: 'Checked with Vantis just now.' }
      )
      await refresh()
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : 'Check failed.' })
    } finally {
      setBusy(false)
    }
  }

  const savePortal = async (): Promise<void> => {
    setBusy(true)
    try {
      const res = await window.api.license.setPortalUrl(portalUrl)
      setMessage(
        res.ok
          ? { type: 'success', text: 'Portal address saved.' }
          : { type: 'error', text: res.error ?? 'Invalid address.' }
      )
      setPortalDraft(null)
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const btn =
    'min-h-11 rounded-[var(--radius)] border border-[var(--border)] px-3 text-sm font-medium text-[var(--foreground)] hover:bg-[var(--border)] disabled:opacity-60'

  return (
    <Card>
      <CardHeader>
        <CardTitle>License</CardTitle>
        <CardDescription>
          Your Vantis subscription. The app checks in with Vantis in the background and never during
          a sale. If it can&apos;t connect, everything keeps working for a while.
        </CardDescription>
      </CardHeader>

      <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="text-[var(--muted-foreground)]">Status</dt>
        <dd className="font-semibold text-[var(--foreground)]">
          {STATE_LABEL[status.state]}
          {status.daysLeft != null && status.state === 'grace'
            ? ` · ${status.daysLeft} day(s) left`
            : ''}
        </dd>
        <dt className="text-[var(--muted-foreground)]">License key</dt>
        <dd className="text-[var(--foreground)]">
          {status.keyLast4 ? `•••• •••• •••• ${status.keyLast4}` : 'Not activated'}
        </dd>
        <dt className="text-[var(--muted-foreground)]">Last checked</dt>
        <dd className="text-[var(--foreground)]">{when(status.lastSuccessfulCheckAt)}</dd>
        <dt className="text-[var(--muted-foreground)]">Device ID</dt>
        <dd className="break-all font-mono text-xs text-[var(--foreground)]">{status.deviceId}</dd>
      </dl>

      {message && (
        <Alert variant={message.type} className="mt-3">
          {message.text}
        </Alert>
      )}
      {!message && status.lastCheckError && (
        <Alert variant="warning" className="mt-3">
          Last check: {status.lastCheckError}
        </Alert>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void checkNow()}
          disabled={busy || !status.hasKey}
          className={btn}
        >
          {status.checking ? 'Checking…' : 'Check now'}
        </button>
      </div>

      <form
        onSubmit={(e) => void activate(e)}
        className="mt-4 space-y-2 border-t border-[var(--border)] pt-4"
      >
        <label htmlFor="license-key" className="block text-xs font-medium text-[var(--foreground)]">
          {status.hasKey ? 'Replace license key' : 'Activate with a license key'}
        </label>
        <div className="flex gap-2">
          <input
            id="license-key"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="VNTS-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"
            autoComplete="off"
            spellCheck={false}
            className="input flex-1 font-mono"
          />
          <button type="submit" disabled={busy || !key.trim()} className={btn}>
            Activate
          </button>
        </div>
      </form>

      <div className="mt-4 border-t border-[var(--border)] pt-3">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="text-xs text-[var(--muted-foreground)] underline"
        >
          {showAdvanced ? 'Hide advanced' : 'Advanced'}
        </button>
        {showAdvanced && (
          <div className="mt-2 space-y-2">
            <label
              htmlFor="portal-url"
              className="block text-xs font-medium text-[var(--foreground)]"
            >
              Vantis portal address (leave blank for the default:{' '}
              {status.portalUrlOverride ? 'overridden' : status.portalUrl})
            </label>
            <div className="flex gap-2">
              <input
                id="portal-url"
                value={portalUrl}
                onChange={(e) => setPortalDraft(e.target.value)}
                placeholder="http://localhost:3000"
                className="input flex-1 font-mono"
              />
              <button
                type="button"
                onClick={() => void savePortal()}
                disabled={busy}
                className={btn}
              >
                Save
              </button>
            </div>
            <p className="text-xs text-[var(--muted-foreground)]">
              Currently using: {status.portalUrl}
            </p>
          </div>
        )}
      </div>
    </Card>
  )
}
