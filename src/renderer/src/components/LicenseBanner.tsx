import * as React from 'react'
import { AlertTriangle, Info, X } from 'lucide-react'
import { useLicense } from '../context/LicenseContext'
import { openExternal } from './HelpLink'
import { OFFLINE_BANNER_MESSAGE } from '@shared/license'
import { GET_STARTED_URL } from '@shared/links'
import { trialMessage } from '@shared/trial'
import { VANTIS_SUPPORT_EMAIL, VANTIS_SUPPORT_PHONE } from '@shared/vantisContact'

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/**
 * Top-of-screen license banner. Grace = non-blocking and dismissible for this session only
 * (component state, never persisted). Restricted = persistent, not dismissible.
 */
export function LicenseBanner(): React.JSX.Element | null {
  const { status } = useLicense()
  const [dismissedKind, setDismissedKind] = React.useState<string | null>(null)

  if (!status || status.banner === 'none') return null
  const restricted = status.banner === 'restricted'
  if (!restricted && dismissedKind === status.banner) return null

  const trial = status.banner === 'trial' || status.banner === 'trial_ended'
  const left = status.daysLeft != null ? ` ${plural(status.daysLeft, 'day')} left.` : ''
  let message: string
  switch (status.banner) {
    case 'trial':
      message = trialMessage(status.trialDaysLeft ?? 0)
      break
    case 'trial_ended':
      message = `Your free trial has ended.${left} Everything keeps working for now. Choose your plan in your portal.`
      break
    case 'offline':
      message = `${OFFLINE_BANNER_MESSAGE}${left}`
      break
    case 'billing':
      message = `There's a problem with your Vantis subscription payment.${left} Everything keeps working. Please update your payment details in the Vantis portal.`
      break
    case 'not_activated':
      message = `This copy of Vantis isn't activated yet.${left} A Manager can activate it in Settings → License.`
      break
    default:
      message =
        status.reason === 'not_activated'
          ? 'Vantis is in read-only mode because this copy was never activated. A Manager can activate it in Settings → License.'
          : status.reason === 'offline_too_long'
            ? "Vantis is in read-only mode because it hasn't been able to verify your subscription for over 30 days. Connect to the internet and it will switch back automatically."
            : 'Vantis is in read-only mode. You can still look things up, run reports and back up your data, but new sales and edits are paused.'
  }

  const Icon = restricted ? AlertTriangle : Info
  return (
    <div
      role={restricted ? 'alert' : 'status'}
      className={
        restricted
          ? 'flex items-center justify-between gap-3 border-b border-[var(--error)]/30 bg-[var(--error-bg)] px-4 py-2 text-sm text-[var(--error)]'
          : 'flex items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--warning-bg,var(--muted))] px-4 py-2 text-sm text-[var(--foreground)]'
      }
    >
      <div className="flex items-start gap-2">
        <Icon className="icon-4 mt-0.5 shrink-0" aria-hidden="true" />
        <span>
          {message}{' '}
          {!trial && (
            <span className="text-[var(--muted-foreground)]">
              Questions? {VANTIS_SUPPORT_EMAIL} · {VANTIS_SUPPORT_PHONE}
            </span>
          )}
        </span>
      </div>
      {trial && (
        <button
          type="button"
          onClick={() => openExternal(GET_STARTED_URL)}
          className="ml-auto min-h-11 shrink-0 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] px-4 text-sm font-semibold hover:bg-[var(--muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
        >
          Choose your plan
        </button>
      )}
      {!restricted && (
        <button
          onClick={() => setDismissedKind(status.banner)}
          aria-label="Dismiss notice"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--radius)] text-[var(--muted-foreground)] hover:bg-[var(--border)] hover:text-[var(--foreground)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
        >
          <X className="icon-4" aria-hidden="true" />
        </button>
      )}
    </div>
  )
}
