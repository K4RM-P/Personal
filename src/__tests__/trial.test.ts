import { describe, expect, it, vi } from 'vitest'
import { resolveEffectiveLicense, type VerifiedTokenClaims } from '../shared/license'
import { DEFAULT_BOOKING_URL, GET_STARTED_URL, parseBookingUrl } from '../shared/links'
import { torontoDate, trialInfo, trialMessage } from '../shared/trial'
import { verifyLicenseToken } from '../main/license/verifyToken'
import { isAllowedExternalUrl } from '../main/ipc/setupHandlers'
import { claims, makeKeys, signToken } from './licenseTestUtils'

vi.mock('electron', () => ({ ipcMain: {}, dialog: {}, screen: {}, shell: {}, app: {} }))

const DEV = '7d1c9a52-3f0e-4b8e-8a6e-0d2f5c9b1e44'
const now = new Date('2026-08-01T12:00:00Z')
const keys = makeKeys()
const parse = (extra: Record<string, unknown>): VerifiedTokenClaims => {
  const r = verifyLicenseToken(signToken(keys.privateKey, claims(DEV, now, extra)), {
    publicKeyBase64: keys.publicKeyBase64,
    deviceId: DEV,
    now
  })
  if (!r.ok) throw new Error(r.reason)
  return r.claims
}
const resolve = (token: VerifiedTokenClaims, at = now) =>
  resolveEffectiveLicense({
    token,
    lastSuccessfulCheckAt: now,
    firstLaunchAt: now,
    hasKey: true,
    now: at
  })

describe('trial claims in the license token', () => {
  it('reads reason "trial" with trialEndsAt and bookingUrl', () => {
    const c = parse({
      reason: 'trial',
      trialEndsAt: '2026-08-11T12:00:00.000Z',
      bookingUrl: 'https://cal.example.com/vantis'
    })
    expect(c).toMatchObject({
      reason: 'trial',
      trialEndsAt: '2026-08-11T12:00:00.000Z',
      bookingUrl: 'https://cal.example.com/vantis'
    })
    expect(resolve(c)).toMatchObject({
      state: 'active',
      banner: 'trial',
      trialDaysLeft: 10,
      trialReminder: false
    })
  })

  it('works exactly as before without the claims, and ignores unknown ones', () => {
    const c = parse({ somethingNew: { a: 1 } })
    expect(c.trialEndsAt).toBeUndefined()
    expect(c.bookingUrl).toBeUndefined()
    expect(c).not.toHaveProperty('somethingNew')
    expect(resolve(c)).toEqual({
      state: 'active',
      reason: 'ok',
      daysLeft: null,
      graceEndsAt: null,
      offline: false,
      banner: 'none'
    })
  })

  it('ignores malformed values instead of rejecting the token', () => {
    const c = parse({ reason: 'trial', trialEndsAt: 'soon', bookingUrl: 'javascript:alert(1)' })
    expect(c.trialEndsAt).toBeUndefined()
    expect(c.bookingUrl).toBeUndefined()
    expect(resolve(c).banner).toBe('none')
  })

  it('leaves grace and read-only unchanged once the trial is over', () => {
    const base = { reason: 'trial', trialEndsAt: '2026-07-30T12:00:00.000Z' }
    expect(resolve(parse(base)).banner).toBe('none')
    expect(
      resolve(parse({ ...base, state: 'grace', graceEndsAt: '2026-08-06T12:00:00.000Z' }))
    ).toMatchObject({ state: 'grace', daysLeft: 5, banner: 'trial_ended' })
    expect(resolve(parse({ ...base, state: 'restricted' }))).toMatchObject({
      state: 'restricted',
      banner: 'restricted'
    })
  })
})

describe('trial day count around midnight in Toronto', () => {
  // August is EDT (UTC-4): local midnight is 04:00Z.
  const end = '2026-08-11T15:00:00.000Z'
  const at = (iso: string) => trialInfo('trial', end, new Date(iso))

  it('changes at local midnight, not UTC midnight', () => {
    expect(torontoDate(new Date('2026-08-10T03:59:59Z'))).toBe('2026-08-09')
    expect(at('2026-08-10T00:30:00Z')?.trialDaysLeft).toBe(2) // 20:30 on the 9th in Toronto
    expect(at('2026-08-10T03:59:59Z')?.trialDaysLeft).toBe(2)
    expect(at('2026-08-10T04:00:00Z')?.trialDaysLeft).toBe(1)
    expect(at('2026-08-11T03:59:59Z')?.trialDaysLeft).toBe(1)
    expect(at('2026-08-11T04:00:00Z')?.trialDaysLeft).toBe(0)
    expect(at('2026-08-11T15:00:00Z')).toBeNull()
  })

  it('is not thrown off by the clocks changing', () => {
    // Clocks go back on 1 November 2026: that day is 25 hours long.
    const info = (iso: string) => trialInfo('trial', '2026-11-03T05:00:00.000Z', new Date(iso))
    expect(info('2026-11-01T03:59:59Z')?.trialDaysLeft).toBe(3) // 31 October, 23:59 EDT
    expect(info('2026-11-01T04:00:00Z')?.trialDaysLeft).toBe(2)
    expect(info('2026-11-02T04:59:59Z')?.trialDaysLeft).toBe(2) // still 1 November, 23:59 EST
    expect(info('2026-11-02T05:00:00Z')?.trialDaysLeft).toBe(1)
  })

  it('reminds on exactly the last three days the trial can be used', () => {
    expect(at('2026-08-09T03:59:00Z')?.trialReminder).toBe(false) // the 8th
    for (const day of ['09', '10', '11'])
      expect(at(`2026-08-${day}T12:00:00Z`)?.trialReminder).toBe(true)
    // Ends exactly at midnight: the last usable day is the 10th.
    const midnight = (iso: string) => trialInfo('trial', '2026-08-11T04:00:00.000Z', new Date(iso))
    expect(midnight('2026-08-07T12:00:00Z')?.trialReminder).toBe(false)
    expect(midnight('2026-08-08T12:00:00Z')?.trialReminder).toBe(true)
    expect(midnight('2026-08-10T12:00:00Z')).toMatchObject({
      trialDaysLeft: 1,
      trialReminder: true
    })
  })

  it('words the banner plainly', () => {
    expect(trialMessage(5)).toBe('Free trial: 5 days left. Choose your plan in your portal.')
    expect(trialMessage(1)).toBe('Free trial: 1 day left. Choose your plan in your portal.')
    expect(trialMessage(0)).toBe('Free trial: ends today. Choose your plan in your portal.')
  })
})

describe('links the app may open', () => {
  it('allows the plan page, the booking page and the signed booking link only', () => {
    const booking = parseBookingUrl('https://cal.example.com/vantis')
    expect(isAllowedExternalUrl(GET_STARTED_URL, null)).toBe(true)
    expect(isAllowedExternalUrl(DEFAULT_BOOKING_URL, null)).toBe(true)
    expect(isAllowedExternalUrl('https://cal.example.com/vantis', null, booking)).toBe(true)
    expect(isAllowedExternalUrl('https://cal.example.com/other', null, booking)).toBe(false)
    expect(isAllowedExternalUrl('https://evil.example.com', null)).toBe(false)
    expect(parseBookingUrl('http://cal.example.com')).toBeUndefined()
  })
})
