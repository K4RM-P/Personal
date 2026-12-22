import { createPublicKey, verify } from 'node:crypto'
import type { VerifiedTokenClaims } from '../../shared/license'
import type { LicenseState } from '../../shared/types'
import { parseBookingUrl } from '../../shared/links'

export type VerifyFailure =
  'malformed' | 'bad_algorithm' | 'bad_signature' | 'wrong_device' | 'expired' | 'bad_claims'

export type VerifyResult =
  | { ok: true; claims: VerifiedTokenClaims & { org?: string; dev: string; iat?: number } }
  | { ok: false; reason: VerifyFailure }

const STATES: ReadonlySet<string> = new Set(['active', 'grace', 'restricted'])

function b64urlDecode(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

/**
 * Pure token verification: compact JWS, alg EdDSA only, Ed25519 signature against the
 * embedded public key, `dev` must equal this device, `exp` must be in the future.
 * Anything else = no token. (alg:none / HS256 are rejected before any crypto runs.)
 */
export function verifyLicenseToken(
  token: string,
  opts: { publicKeyBase64: string; deviceId: string; now: Date }
): VerifyResult {
  const parts = typeof token === 'string' ? token.split('.') : []
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
    return { ok: false, reason: 'malformed' }
  }
  let header: Record<string, unknown>
  let payload: Record<string, unknown>
  try {
    header = JSON.parse(b64urlDecode(parts[0]).toString('utf8'))
    payload = JSON.parse(b64urlDecode(parts[1]).toString('utf8'))
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  if (!header || typeof header !== 'object' || !payload || typeof payload !== 'object') {
    return { ok: false, reason: 'malformed' }
  }
  if (header.alg !== 'EdDSA') return { ok: false, reason: 'bad_algorithm' }

  try {
    const key = createPublicKey({
      key: Buffer.from(opts.publicKeyBase64, 'base64'),
      format: 'der',
      type: 'spki'
    })
    const okSig = verify(
      null,
      Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8'),
      key,
      b64urlDecode(parts[2])
    )
    if (!okSig) return { ok: false, reason: 'bad_signature' }
  } catch {
    return { ok: false, reason: 'bad_signature' }
  }

  const { dev, state, reason, exp, graceEndsAt } = payload
  if (typeof dev !== 'string' || typeof exp !== 'number' || typeof state !== 'string') {
    return { ok: false, reason: 'bad_claims' }
  }
  if (!STATES.has(state)) return { ok: false, reason: 'bad_claims' }
  if (dev !== opts.deviceId) return { ok: false, reason: 'wrong_device' }
  if (exp * 1000 <= opts.now.getTime()) return { ok: false, reason: 'expired' }

  return {
    ok: true,
    claims: {
      state: state as LicenseState,
      reason: typeof reason === 'string' ? reason : 'ok',
      graceEndsAt: typeof graceEndsAt === 'string' ? graceEndsAt : undefined,
      trialEndsAt:
        typeof payload.trialEndsAt === 'string' && !Number.isNaN(Date.parse(payload.trialEndsAt))
          ? payload.trialEndsAt
          : undefined,
      bookingUrl: parseBookingUrl(payload.bookingUrl),
      exp,
      dev,
      org: typeof payload.org === 'string' ? payload.org : undefined,
      iat: typeof payload.iat === 'number' ? payload.iat : undefined
    }
  }
}
