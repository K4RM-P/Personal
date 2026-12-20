/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import type { PrismaClient } from '@prisma/client'
import { getLicenseService } from '../license/licenseRuntime'
import { clearOAuth, getOAuth, saveOAuth } from './terminalConfig'

/**
 * OAuth tokens for Square and Clover come from the Vantis portal over the same trusted channel as licensing
 * (license key + device id). The desktop app never holds a client secret. Tokens are cached with safeStorage
 * until they expire, then re-fetched.
 * Portal contract: POST /api/payments/token {licenseKey, deviceId, provider} -> {accessToken, expiresAt, merchantId, meta}
 */
export type OAuthFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string }
) => Promise<{ status: number; json(): Promise<any> }>

export type TokenResult =
  | { ok: true; accessToken: string; meta?: Record<string, unknown> }
  | { ok: false; code: string; message: string }

const REFRESH_SKEW_MS = 60_000

export async function ensureOAuthToken(
  db: PrismaClient,
  provider: 'square' | 'clover',
  deps: { fetchFn?: OAuthFetch; now?: () => Date; force?: boolean } = {}
): Promise<TokenResult> {
  const now = (deps.now ?? ((): Date => new Date()))()
  const cached = await getOAuth(db, provider)
  if (
    cached &&
    !deps.force &&
    new Date(cached.expiresAt).getTime() - now.getTime() > REFRESH_SKEW_MS
  )
    return { ok: true, accessToken: cached.accessToken, meta: cached.meta }

  const creds = getLicenseService()?.getCredentials()
  if (!creds)
    return {
      ok: false,
      code: 'no_license',
      message: 'Activate your Vantis license first (Settings > License).'
    }
  const f: OAuthFetch = deps.fetchFn ?? ((url, init) => fetch(url, init as RequestInit) as any)
  let res
  try {
    res = await f(`${creds.portalUrl}/api/payments/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ licenseKey: creds.licenseKey, deviceId: creds.deviceId, provider })
    })
  } catch {
    // Offline: a cached token that has not actually expired is still usable.
    if (cached && new Date(cached.expiresAt).getTime() > now.getTime())
      return { ok: true, accessToken: cached.accessToken, meta: cached.meta }
    return {
      ok: false,
      code: 'network',
      message: "Can't reach Vantis to get the payment connection. Check the internet."
    }
  }
  const body = await res.json().catch(() => ({}))
  if (res.status === 200 && body.accessToken) {
    await saveOAuth(db, provider, {
      accessToken: body.accessToken,
      expiresAt: body.expiresAt,
      merchantId: body.merchantId,
      meta: body.meta
    })
    return { ok: true, accessToken: body.accessToken, meta: body.meta }
  }
  const code: string = body?.error?.code ?? 'error'
  if (code === 'not_connected') await clearOAuth(db, provider)
  const message =
    code === 'not_connected'
      ? `${provider === 'square' ? 'Square' : 'Clover'} is not connected yet. Press Connect in Settings > Payments.`
      : code === 'license_restricted'
        ? 'Your Vantis license is restricted.'
        : code === 'refresh_failed'
          ? 'The connection expired. Press Connect again in Settings > Payments.'
          : 'Vantis could not provide the payment connection. Try again.'
  return { ok: false, code, message }
}
