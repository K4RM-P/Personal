import { describe, it, expect } from 'vitest'
import {
  resolveEffectiveLicense,
  normalizeLicenseKeyInput,
  type VerifiedTokenClaims
} from '../shared/license'

const DAY = 86400_000
const T0 = new Date('2026-08-01T12:00:00Z')
const at = (days: number): Date => new Date(T0.getTime() + days * DAY)
const tok = (over: Partial<VerifiedTokenClaims> = {}, expDays = 7): VerifiedTokenClaims => ({
  state: 'active',
  reason: 'ok',
  exp: Math.floor(at(expDays).getTime() / 1000),
  ...over
})

describe('resolveEffectiveLicense', () => {
  describe('no key (existing installs)', () => {
    const base = { token: null, lastSuccessfulCheckAt: null, firstLaunchAt: T0, hasKey: false }
    it.each([
      [0, 'grace', 30],
      [1, 'grace', 29],
      [29.5, 'grace', 1],
      [30, 'grace', 0],
      [30.01, 'restricted', 0],
      [90, 'restricted', 0]
    ])('day %s after first launch -> %s', (d, state, left) => {
      const r = resolveEffectiveLicense({ ...base, now: at(d as number) })
      expect(r.state).toBe(state)
      expect(r.reason).toBe('not_activated')
      expect(r.daysLeft).toBe(left)
      expect(r.banner).toBe(state === 'grace' ? 'not_activated' : 'restricted')
    })
    it('nobody is restricted on update day', () => {
      expect(resolveEffectiveLicense({ ...base, now: T0 }).state).toBe('grace')
    })
    it('ignores a token when there is no key', () => {
      const r = resolveEffectiveLicense({ ...base, token: tok({ state: 'restricted' }), now: T0 })
      expect(r.state).toBe('grace')
    })
  })

  describe('key + verified token', () => {
    const base = { lastSuccessfulCheckAt: T0, firstLaunchAt: at(-100), hasKey: true }
    it('active token -> active, no banner', () => {
      const r = resolveEffectiveLicense({ ...base, token: tok(), now: at(1) })
      expect(r).toMatchObject({
        state: 'active',
        reason: 'ok',
        offline: false,
        banner: 'none',
        daysLeft: null
      })
    })
    it('trialing stays active', () => {
      expect(
        resolveEffectiveLicense({ ...base, token: tok({ reason: 'trialing' }), now: at(1) }).state
      ).toBe('active')
    })
    it('grace token -> grace with days from graceEndsAt and billing banner', () => {
      const r = resolveEffectiveLicense({
        ...base,
        token: tok({ state: 'grace', reason: 'payment_failed', graceEndsAt: at(5).toISOString() }),
        now: at(1)
      })
      expect(r).toMatchObject({
        state: 'grace',
        reason: 'payment_failed',
        daysLeft: 4,
        banner: 'billing',
        offline: false
      })
    })
    it('grace token without graceEndsAt is still grace (fail open)', () => {
      const r = resolveEffectiveLicense({ ...base, token: tok({ state: 'grace' }), now: at(1) })
      expect(r.state).toBe('grace')
      expect(r.daysLeft).toBeNull()
    })
    it('restricted token -> restricted', () => {
      const r = resolveEffectiveLicense({
        ...base,
        token: tok({ state: 'restricted', reason: 'subscription_canceled' }),
        now: at(1)
      })
      expect(r).toMatchObject({
        state: 'restricted',
        reason: 'subscription_canceled',
        banner: 'restricted'
      })
    })
    it('token valid right up to exp, then offline path', () => {
      const t = tok({}, 7)
      expect(resolveEffectiveLicense({ ...base, token: t, now: at(6.99) }).state).toBe('active')
      const r = resolveEffectiveLicense({ ...base, token: t, now: at(7.01) })
      expect(r).toMatchObject({
        state: 'grace',
        reason: 'offline',
        offline: true,
        banner: 'offline'
      })
    })
  })

  describe('offline (key, no usable token)', () => {
    const base = { token: null, firstLaunchAt: at(-100), hasKey: true }
    it.each([
      [8, 'grace', 22],
      [29, 'grace', 1],
      [30, 'grace', 0],
      [30.01, 'restricted', 0],
      [60, 'restricted', 0]
    ])('day %s since last success -> %s', (d, state, left) => {
      const r = resolveEffectiveLicense({
        ...base,
        lastSuccessfulCheckAt: T0,
        now: at(d as number)
      })
      expect(r.state).toBe(state)
      expect(r.reason).toBe(state === 'grace' ? 'offline' : 'offline_too_long')
      expect(r.offline).toBe(true)
      expect(r.daysLeft).toBe(left)
    })
    it('expired restricted token does NOT stay restricted: fails open to offline grace', () => {
      const r = resolveEffectiveLicense({
        ...base,
        token: tok({ state: 'restricted' }, -1),
        lastSuccessfulCheckAt: T0,
        now: at(2)
      })
      expect(r.state).toBe('grace')
    })
    it('key but never a successful check falls back to first launch (fail open)', () => {
      const r = resolveEffectiveLicense({
        ...base,
        firstLaunchAt: at(-5),
        lastSuccessfulCheckAt: null,
        now: T0
      })
      expect(r.state).toBe('grace')
      const r2 = resolveEffectiveLicense({
        ...base,
        firstLaunchAt: at(-40),
        lastSuccessfulCheckAt: null,
        now: T0
      })
      expect(r2.state).toBe('restricted')
    })
    it('recovers to active once a token is verified again', () => {
      const r = resolveEffectiveLicense({
        ...base,
        token: tok({}, 47),
        lastSuccessfulCheckAt: at(40),
        now: at(40)
      })
      expect(r.state).toBe('active')
    })
  })
})

describe('normalizeLicenseKeyInput', () => {
  const canonical = 'VNTS-7K2QD-0M9XR-AB3CD-EF4GH-JK5MN-PQ6RS'
  it.each([
    [canonical],
    [canonical.toLowerCase()],
    ['  vnts 7k2qd 0m9xr ab3cd ef4gh jk5mn pq6rs  '],
    ['VNTS7K2QD0M9XRAB3CDEF4GHJK5MNPQ6RS'],
    ['vnts_7k2qd_om9xr_ab3cd_ef4gh_jk5mn_pq6rs'], // o read as 0
    ['VNTS-7K2QD-0M9XR-AB3CD-EF4GH-JK5MN-PQ6RS\n']
  ])('canonicalises %s', (input) => {
    expect(normalizeLicenseKeyInput(input)).toBe(canonical)
  })
  it('maps I and L to 1', () => {
    expect(normalizeLicenseKeyInput('vnts-il2qd-0m9xr-ab3cd-ef4gh-jk5mn-pq6rs')).toBe(
      'VNTS-112QD-0M9XR-AB3CD-EF4GH-JK5MN-PQ6RS'
    )
  })
  it('leaves non-matching input trimmed but otherwise untouched', () => {
    expect(normalizeLicenseKeyInput('  KEY-1234 ')).toBe('KEY-1234')
    expect(normalizeLicenseKeyInput('VNTS-AAAA-BBBB')).toBe('VNTS-AAAA-BBBB')
    expect(normalizeLicenseKeyInput('')).toBe('')
  })
})
