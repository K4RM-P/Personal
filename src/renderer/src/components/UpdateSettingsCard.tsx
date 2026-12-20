import * as React from 'react'
import { AlertTriangle, CheckCircle2, Download, Loader2, RefreshCw } from 'lucide-react'
import { Card, CardHeader, CardTitle, CardDescription } from './ui/Card'
import { Switch } from './ui/Switch'
import type { UpdateOverview, UpdateStatus } from '../../../shared/types'
import { useUpdateStatus } from '../hooks/useUpdateStatus'

function statusView(status: UpdateStatus): {
  label: string
  Icon: React.ElementType
  color: string
  spin?: boolean
} {
  switch (status.state) {
    case 'checking':
      return {
        label: 'Checking for updates',
        Icon: Loader2,
        color: 'text-[var(--muted-foreground)]',
        spin: true
      }
    case 'available':
      return {
        label: `Update found (v${status.version}), starting download`,
        Icon: Download,
        color: 'text-[var(--primary)]'
      }
    case 'downloading':
      return {
        label: `Downloading v${status.version ?? ''} ${status.percent ?? 0}%`,
        Icon: Download,
        color: 'text-[var(--primary)]'
      }
    case 'ready':
      return {
        label: `Ready to install (v${status.version})`,
        Icon: CheckCircle2,
        color: 'text-[var(--success)]'
      }
    case 'error':
      return { label: 'Error', Icon: AlertTriangle, color: 'text-[var(--warning)]' }
    default:
      return { label: 'Up to date', Icon: CheckCircle2, color: 'text-[var(--success)]' }
  }
}

function formatWhen(iso: string | null): string {
  if (!iso) return 'Not checked yet'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? 'Not checked yet' : d.toLocaleString()
}

const RESULT_LABEL: Record<NonNullable<UpdateOverview['lastCheckResult']>, string> = {
  up_to_date: 'Up to date',
  update_found: 'Update found',
  error: 'Check failed'
}

/** Settings > Updates. The whole Settings screen is Manager-only. */
export function UpdateSettingsCard(): React.JSX.Element {
  const status = useUpdateStatus()
  const [overview, setOverview] = React.useState<UpdateOverview | null>(null)
  const [checking, setChecking] = React.useState(false)
  const [restartNote, setRestartNote] = React.useState<string | null>(null)

  const refresh = React.useCallback(async (): Promise<void> => {
    try {
      setOverview(await window.api.update.getOverview())
    } catch {
      // leave the previous snapshot
    }
  }, [])

  // Re-read on every status change so "last check" and "sale in progress" stay current.
  React.useEffect(() => {
    const first = setTimeout(() => void refresh(), 0)
    const t = setInterval(() => void refresh(), 15000) // sale-in-progress can change anytime
    return () => {
      clearTimeout(first)
      clearInterval(t)
    }
  }, [refresh, status.state, status.version])

  const handleCheck = async (): Promise<void> => {
    setChecking(true)
    try {
      setOverview(await window.api.update.checkNow())
    } finally {
      setChecking(false)
    }
  }

  const handleRestart = async (): Promise<void> => {
    setRestartNote(null)
    const result = await window.api.update.installNow()
    if (!result.ok) {
      setRestartNote(
        result.reason === 'sale_in_progress'
          ? 'A sale is open. Finish or cancel it first.'
          : 'No update is ready to install.'
      )
    }
  }

  const setSetting = async (patch: {
    installAfterHours?: boolean
    getUpdatesEarly?: boolean
  }): Promise<void> => {
    await window.api.update.setSettings(patch)
    await refresh()
  }

  const view = statusView(status)
  const ready = status.state === 'ready'
  const saleOpen = overview?.saleInProgress ?? false
  const lastError = overview?.lastError ?? status.error ?? null

  return (
    <Card>
      <CardHeader>
        <CardTitle>Updates</CardTitle>
        <CardDescription>
          Vantis updates itself in the background and never during a sale.
        </CardDescription>
      </CardHeader>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-[var(--muted-foreground)]">Current version</dt>
          <dd className="font-semibold">v{overview?.currentVersion ?? ''}</dd>
        </div>
        <div>
          <dt className="text-[var(--muted-foreground)]">Channel</dt>
          <dd className="font-semibold">
            {overview?.channel === 'early' ? 'Early access' : 'Stable'}
          </dd>
        </div>
        <div>
          <dt className="text-[var(--muted-foreground)]">Last check</dt>
          <dd className="font-semibold">{formatWhen(overview?.lastCheckAt ?? null)}</dd>
        </div>
        <div>
          <dt className="text-[var(--muted-foreground)]">Last result</dt>
          <dd className="font-semibold">
            {overview?.lastCheckResult ? RESULT_LABEL[overview.lastCheckResult] : 'None yet'}
          </dd>
        </div>
      </dl>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--muted)] p-3 text-sm">
        <div className="flex items-start gap-2">
          {React.createElement(view.Icon, {
            className: `icon-4 mt-0.5 shrink-0 ${view.color} ${view.spin ? 'animate-spin' : ''}`,
            'aria-hidden': true
          })}
          <div>
            <p className={`font-semibold ${view.color}`}>{view.label}</p>
            {lastError && <p className="mt-1 text-[var(--warning)]">Last error: {lastError}</p>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => void handleCheck()}
            disabled={checking || !(overview?.updatesAvailableInThisBuild ?? true)}
            className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] px-3 text-sm font-medium hover:bg-[var(--border)] disabled:opacity-60"
          >
            <RefreshCw className="icon-4" aria-hidden="true" />
            {checking ? 'Checking' : 'Check for updates'}
          </button>
          <button
            onClick={() => void handleRestart()}
            disabled={!ready || saleOpen}
            className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius)] bg-[var(--primary)] px-3 text-sm font-medium text-[var(--primary-foreground)] disabled:opacity-50"
          >
            Restart and update now
          </button>
        </div>
      </div>
      {(restartNote || (ready && saleOpen)) && (
        <p className="mt-2 text-sm text-[var(--warning)]">
          {restartNote ?? 'A sale is open, so Vantis will not restart. Finish the sale first.'}
        </p>
      )}
      {overview && !overview.updatesAvailableInThisBuild && (
        <p className="mt-2 text-sm text-[var(--muted-foreground)]">
          Updates are turned off in development builds.
        </p>
      )}

      <div className="mt-4 space-y-1">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium">Install updates after hours</p>
            <p className="text-xs text-[var(--muted-foreground)]">
              Restarts by itself between 1:00 and 5:00 AM when no sale has been open for 30 minutes.
            </p>
          </div>
          <Switch
            checked={overview?.settings.installAfterHours ?? true}
            onCheckedChange={(v) => void setSetting({ installAfterHours: v })}
          />
        </div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium">Get updates early</p>
            <p className="text-xs text-[var(--muted-foreground)]">
              Receive test versions before everyone else. Leave off unless Vantis asks.
            </p>
          </div>
          <Switch
            checked={overview?.settings.getUpdatesEarly ?? false}
            onCheckedChange={(v) => void setSetting({ getUpdatesEarly: v })}
          />
        </div>
      </div>
    </Card>
  )
}
