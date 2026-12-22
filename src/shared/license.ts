/**
 * Pure licensing logic shared by main (enforcement) and renderer (messages).
 * No Electron / DOM / Node APIs here — everything is a function of its inputs so it can be
 * table-tested. This code controls whether a pharmacy can sell, so the rule is:
 * when in doubt, fail OPEN (grace), never closed.
 */
import type { LicenseBannerKind, LicenseState } from './types'
import { TRIAL_REASON, trialInfo, type TrialInfo } from './trial'

export const OFFLINE_TOLERANCE_DAYS = 30
export const NOT_ACTIVATED_GRACE_DAYS = 30
export const LICENSE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
export const LICENSE_REQUEST_TIMEOUT_MS = 10_000

const DAY_MS = 24 * 60 * 60 * 1000

/** Marker embedded in the error message so it survives Electron's IPC error wrapping. */
export const LICENSE_RESTRICTED_CODE = 'LICENSE_RESTRICTED'

export const LICENSE_RESTRICTED_MESSAGE =
  "Vantis is in read-only mode, so this action isn't available right now. You can still look up products, customers and reports, and back up your data. Please contact Vantis to restore full access."

export const OFFLINE_BANNER_MESSAGE =
  "Can't reach Vantis to verify your subscription. Connect to the internet."

/** Claims of an already-verified token (signature, device and expiry were checked upstream). */
export interface VerifiedTokenClaims {
  state: LicenseState
  reason: string
  graceEndsAt?: string
  /** ISO date. Only sent for a free trial (reason 'trial'). */
  trialEndsAt?: string
  bookingUrl?: string
  /** unix seconds */
  exp: number
}

export interface ResolveLicenseInput {
  /** The last token that passed local verification, or null when none/invalid. */
  token: VerifiedTokenClaims | null
  lastSuccessfulCheckAt: Date | null
  /** First launch of this version (persisted the first time the app starts). */
  firstLaunchAt: Date
  hasKey: boolean
  now: Date
}

export interface EffectiveLicense extends Partial<TrialInfo> {
  state: LicenseState
  reason: string
  daysLeft: number | null
  graceEndsAt: string | null
  offline: boolean
  banner: LicenseBannerKind
}

function daysLeftUntil(end: Date, now: Date): number {
  return Math.max(0, Math.ceil((end.getTime() - now.getTime()) / DAY_MS))
}

/**
 * Decides the effective license state from the last verified token + timestamps.
 *
 * - No key: grace('not_activated') for 30 days from first launch of this version, then
 *   restricted('not_activated'). Nobody is restricted on update day.
 * - Verified, unexpired token: its state is authoritative (restriction can only ever come
 *   from the signed token — there is no other channel).
 * - No usable token (expired / missing) with a key: assume we can't reach Vantis. Grace
 *   until 30 days after the last successful check, then restricted('offline_too_long')
 *   until a check succeeds.
 */
export function resolveEffectiveLicense(input: ResolveLicenseInput): EffectiveLicense {
  const { token, lastSuccessfulCheckAt, firstLaunchAt, hasKey, now } = input

  if (!hasKey) {
    const end = new Date(firstLaunchAt.getTime() + NOT_ACTIVATED_GRACE_DAYS * DAY_MS)
    if (now.getTime() <= end.getTime()) {
      return {
        state: 'grace',
        reason: 'not_activated',
        daysLeft: daysLeftUntil(end, now),
        graceEndsAt: end.toISOString(),
        offline: false,
        banner: 'not_activated'
      }
    }
    return {
      state: 'restricted',
      reason: 'not_activated',
      daysLeft: 0,
      graceEndsAt: end.toISOString(),
      offline: false,
      banner: 'restricted'
    }
  }

  if (token && token.exp * 1000 > now.getTime()) {
    if (token.state === 'restricted') {
      return {
        state: 'restricted',
        reason: token.reason,
        daysLeft: 0,
        graceEndsAt: token.graceEndsAt ?? null,
        offline: false,
        banner: 'restricted'
      }
    }
    if (token.state === 'grace') {
      const end = token.graceEndsAt ? new Date(token.graceEndsAt) : null
      const validEnd = end && !Number.isNaN(end.getTime()) ? end : null
      return {
        state: 'grace',
        reason: token.reason,
        daysLeft: validEnd ? daysLeftUntil(validEnd, now) : null,
        graceEndsAt: validEnd ? validEnd.toISOString() : null,
        offline: false,
        // Same grace period either way; only the wording differs once a trial has ended.
        banner: token.reason === TRIAL_REASON || token.trialEndsAt ? 'trial_ended' : 'billing'
      }
    }
    const trial = trialInfo(token.reason, token.trialEndsAt, now)
    return {
      state: 'active',
      reason: token.reason,
      daysLeft: null,
      graceEndsAt: null,
      offline: false,
      banner: trial ? 'trial' : 'none',
      ...trial
    }
  }

  // Key present but no usable token: offline allowance. A key that was stored but never
  // had a successful check (shouldn't happen — activation sets it) falls back to first
  // launch so we fail open rather than closed.
  const base = lastSuccessfulCheckAt ?? firstLaunchAt
  const end = new Date(base.getTime() + OFFLINE_TOLERANCE_DAYS * DAY_MS)
  if (now.getTime() <= end.getTime()) {
    return {
      state: 'grace',
      reason: 'offline',
      daysLeft: daysLeftUntil(end, now),
      graceEndsAt: end.toISOString(),
      offline: true,
      banner: 'offline'
    }
  }
  return {
    state: 'restricted',
    reason: 'offline_too_long',
    daysLeft: 0,
    graceEndsAt: end.toISOString(),
    offline: true,
    banner: 'restricted'
  }
}

// ---------------------------------------------------------------------------
// Enforcement
// ---------------------------------------------------------------------------

/**
 * Actions the main process guards. Everything NOT listed here (viewing products/customers/
 * tabs/reports, exporting/printing reports, backup/restore, Settings->License, Report a
 * problem, login) is always allowed — data is never hidden or locked by license state.
 */
export type LicenseAction =
  | 'sale.begin' // starting a new sale (first item in the cart)
  | 'sale.complete' // recording a finished sale
  | 'payment.take' // taking a card/terminal payment
  | 'refund' // refunds and voids
  | 'tab.charge' // new tab / store-credit charges and balance adjustments
  | 'catalog.edit' // product, price and pricing-tier edits
  | 'catalog.import' // catalogue import

/** Actions that belong to a sale already under way and may finish even when restricted. */
export const IN_PROGRESS_SALE_EXEMPT: ReadonlySet<LicenseAction> = new Set<LicenseAction>([
  'sale.begin',
  'sale.complete',
  'payment.take',
  'tab.charge'
])

export const ALL_LICENSE_ACTIONS: readonly LicenseAction[] = [
  'sale.begin',
  'sale.complete',
  'payment.take',
  'refund',
  'tab.charge',
  'catalog.edit',
  'catalog.import'
]

export function isLicenseActionAllowed(
  state: LicenseState,
  action: LicenseAction,
  opts: { saleInProgress: boolean }
): boolean {
  if (state !== 'restricted') return true
  // The restriction applies to the NEXT sale: whatever is already in progress finishes
  // completely (payment + receipt).
  return opts.saleInProgress && IN_PROGRESS_SALE_EXEMPT.has(action)
}

/**
 * Normalises what a person typed/pasted into the canonical key form `VNTS-` + 6 groups of 5
 * Crockford base32 characters: case, spaces, dashes and underscores are ignored and O/I/L are
 * read as 0/1/1 (same tolerance as the portal). Anything that doesn't have that shape is
 * returned trimmed but otherwise untouched (the key is treated as opaque by the server).
 */
export function normalizeLicenseKeyInput(raw: string): string {
  const trimmed = raw.trim()
  const compact = trimmed
    .toUpperCase()
    .replace(/[\s_-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
  // 'VNTS' itself contains no O/I/L, so the prefix survives the substitutions above.
  const m = /^VNTS([0-9A-Z]{30})$/.exec(compact)
  if (!m || /U/.test(m[1])) return trimmed
  const groups = m[1].match(/.{5}/g) as string[]
  return `VNTS-${groups.join('-')}`
}

/** True when an error (possibly wrapped by Electron's IPC layer) is a license restriction. */
export function isLicenseRestrictedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
  return msg.includes(LICENSE_RESTRICTED_CODE)
}

/** Message text with the machine code prefix removed (and Electron's IPC wrapper text). */
export function friendlyErrorMessage(err: unknown, fallback = 'Something went wrong.'): string {
  if (isLicenseRestrictedError(err)) return LICENSE_RESTRICTED_MESSAGE
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
  return msg || fallback
}
