/** Free trial day counting. Days are calendar days in the pharmacy's portal time zone. */
export const TRIAL_REASON = 'trial'
export const TRIAL_TIME_ZONE = 'America/Toronto'
/** The reminder toast shows on this many final days. */
export const TRIAL_REMINDER_DAYS = 3

const DAY_MS = 24 * 60 * 60 * 1000

const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TRIAL_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
})

/** YYYY-MM-DD in Toronto. */
export function torontoDate(at: Date): string {
  const parts = Object.fromEntries(formatter.formatToParts(at).map((p) => [p.type, p.value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}

/** Calendar days between two instants, unaffected by daylight saving changes. */
function calendarDays(from: Date, to: Date): number {
  return Math.round((Date.parse(torontoDate(to)) - Date.parse(torontoDate(from))) / DAY_MS)
}

export interface TrialInfo {
  trialEndsAt: string
  /** Calendar days until the trial ends. 0 means it ends later today. */
  trialDaysLeft: number
  /** True on each of the last three days the trial can be used. */
  trialReminder: boolean
}

/** Null when there is no trial, the date is unusable, or the trial is already over. */
export function trialInfo(
  reason: string,
  trialEndsAt: string | undefined,
  now: Date
): TrialInfo | null {
  if (reason !== TRIAL_REASON || !trialEndsAt) return null
  const end = new Date(trialEndsAt)
  if (Number.isNaN(end.getTime()) || end.getTime() <= now.getTime()) return null
  // A trial ending exactly at midnight was last usable the day before.
  const daysToLastUse = calendarDays(now, new Date(end.getTime() - 1))
  return {
    trialEndsAt: end.toISOString(),
    trialDaysLeft: calendarDays(now, end),
    trialReminder: daysToLastUse < TRIAL_REMINDER_DAYS
  }
}

export function trialMessage(daysLeft: number): string {
  const when = daysLeft <= 0 ? 'ends today' : `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left`
  return `Free trial: ${when}. Choose your plan in your portal.`
}
