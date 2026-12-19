import { describe, it, expect } from 'vitest'
import { verifyLicenseToken } from '../main/license/verifyToken'
import { makeKeys, signToken, claims, hs256Token, noneToken } from './licenseTestUtils'

const now = new Date('2026-08-01T12:00:00Z')
const DEV = '7d1c9a52-3f0e-4b8e-8a6e-0d2f5c9b1e44'
const keys = makeKeys()
const opts = { publicKeyBase64: keys.publicKeyBase64, deviceId: DEV, now }

describe('verifyLicenseToken', () => {
  it('accepts a valid token and exposes claims', () => {
    const t = signToken(
      keys.privateKey,
      claims(DEV, now, {
        state: 'grace',
        graceEndsAt: '2026-08-14T04:00:00.000Z',
        reason: 'payment_failed'
      })
    )
    const r = verifyLicenseToken(t, opts)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.claims.state).toBe('grace')
      expect(r.claims.graceEndsAt).toBe('2026-08-14T04:00:00.000Z')
      expect(r.claims.reason).toBe('payment_failed')
    }
  })

  it('rejects a tampered payload', () => {
    const t = signToken(keys.privateKey, claims(DEV, now, { state: 'restricted' }))
    const [h, , s] = t.split('.')
    const forged = Buffer.from(JSON.stringify(claims(DEV, now, { state: 'active' }))).toString(
      'base64url'
    )
    expect(verifyLicenseToken(`${h}.${forged}.${s}`, opts)).toEqual({
      ok: false,
      reason: 'bad_signature'
    })
  })

  it('rejects a token signed by a different key', () => {
    const other = makeKeys()
    const t = signToken(other.privateKey, claims(DEV, now))
    expect(verifyLicenseToken(t, opts)).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('rejects a token for another device', () => {
    const t = signToken(keys.privateKey, claims('11111111-1111-1111-1111-111111111111', now))
    expect(verifyLicenseToken(t, opts)).toEqual({ ok: false, reason: 'wrong_device' })
  })

  it('rejects an expired token', () => {
    const iat = Math.floor(now.getTime() / 1000) - 8 * 86400
    const t = signToken(keys.privateKey, { ...claims(DEV, now), iat, exp: iat + 7 * 86400 })
    expect(verifyLicenseToken(t, opts)).toEqual({ ok: false, reason: 'expired' })
  })

  it('rejects alg:none and HS256 tokens', () => {
    expect(verifyLicenseToken(noneToken(claims(DEV, now)), opts).ok).toBe(false)
    expect(verifyLicenseToken(hs256Token('secret', claims(DEV, now)), opts)).toEqual({
      ok: false,
      reason: 'bad_algorithm'
    })
    const asNone = signToken(keys.privateKey, claims(DEV, now), { alg: 'none' })
    expect(verifyLicenseToken(asNone, opts)).toEqual({ ok: false, reason: 'bad_algorithm' })
  })

  it('rejects garbage and unknown states', () => {
    expect(verifyLicenseToken('', opts).ok).toBe(false)
    expect(verifyLicenseToken('a.b', opts).ok).toBe(false)
    expect(verifyLicenseToken('a.b.c', opts).ok).toBe(false)
    const t = signToken(keys.privateKey, claims(DEV, now, { state: 'superuser' }))
    expect(verifyLicenseToken(t, opts)).toEqual({ ok: false, reason: 'bad_claims' })
  })

  it('does not throw on a malformed public key', () => {
    const t = signToken(keys.privateKey, claims(DEV, now))
    expect(verifyLicenseToken(t, { ...opts, publicKeyBase64: 'not-a-key' }).ok).toBe(false)
  })
})
