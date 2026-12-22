/** Fixed Vantis web addresses the app may open in the default browser. */

/** Where a pharmacy on a free trial picks its plan. */
export const GET_STARTED_URL = 'https://vantis-portal.vercel.app/get-started'

/** Used when neither the license token nor the portal supplies a booking link. */
export const DEFAULT_BOOKING_URL = 'https://vantispos.vercel.app/contact?topic=setup'

/** A booking link from the portal is only used when it is a plain https address. */
export function parseBookingUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > 500) return undefined
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined
  } catch {
    return undefined
  }
}
