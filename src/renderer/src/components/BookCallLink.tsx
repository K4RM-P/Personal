import * as React from 'react'
import { CalendarDays } from 'lucide-react'
import { DEFAULT_BOOKING_URL } from '@shared/links'
import { useLicense } from '../context/LicenseContext'
import { openExternal } from './HelpLink'

/** Opens the booking page in the default browser: the portal's link when set, else the website. */
export function BookCallLink({
  children = 'Want help? Book a call'
}: {
  children?: React.ReactNode
}): React.JSX.Element {
  const { status } = useLicense()
  return (
    <button
      type="button"
      onClick={() => openExternal(status?.bookingUrl ?? DEFAULT_BOOKING_URL)}
      className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-[var(--primary)] underline underline-offset-4"
    >
      <CalendarDays className="icon-4" aria-hidden="true" /> {children}
    </button>
  )
}
