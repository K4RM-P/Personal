import http from 'http'
import type { AddressInfo } from 'net'
import { createHash, randomBytes } from 'crypto'
import {
  DRIVE_NOT_AVAILABLE_MESSAGE,
  GOOGLE_ENDPOINTS,
  GoogleError,
  OFFLINE_MESSAGE,
  getGoogleCredentials,
  type GoogleCredentials,
  type GoogleEndpoints
} from './googleConfig'

const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file'
// drive.file only reaches files Vantis itself created. userinfo.email labels the connection.
const SCOPES = [DRIVE_FILE_SCOPE, 'https://www.googleapis.com/auth/userinfo.email']
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000
const REQUEST_TIMEOUT_MS = 30 * 1000

export interface SignInOptions {
  openExternal: (url: string) => Promise<void> | void
  signal?: AbortSignal
  credentials?: GoogleCredentials | null
  endpoints?: GoogleEndpoints
  timeoutMs?: number
}

/** PKCE (RFC 7636): the verifier stays here; only its SHA-256 goes through the browser. */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

const page = (text: string): string =>
  `<!doctype html><meta charset="utf-8"><title>Vantis</title><body style="font-family:sans-serif;padding:2rem">${text}</body>`

async function googleFetch(
  url: string,
  init: RequestInit = {},
  signal?: AbortSignal
): Promise<Response> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  try {
    return await fetch(url, {
      ...init,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    })
  } catch {
    if (signal?.aborted) throw cancelled()
    throw new GoogleError('offline', OFFLINE_MESSAGE)
  }
}

const cancelled = (): GoogleError =>
  new GoogleError('cancelled', 'Google sign-in was cancelled. Nothing was changed.')

/**
 * Signs in through the default browser and a one-time local address (Google's flow for desktop
 * apps), using PKCE and a random state value. Replies without the right state are ignored, so
 * another page or an old browser tab can neither complete nor break a sign-in.
 */
export async function signInToGoogle(
  options: SignInOptions
): Promise<{ refreshToken: string; email: string }> {
  const { openExternal, signal } = options
  const credentials =
    options.credentials === undefined ? getGoogleCredentials() : options.credentials
  const endpoints = options.endpoints ?? GOOGLE_ENDPOINTS
  if (!credentials) throw new GoogleError('unavailable', DRIVE_NOT_AVAILABLE_MESSAGE)

  // Any answer at all proves the internet works.
  await googleFetch(endpoints.reachable, {}, signal)

  const { verifier, challenge } = createPkcePair()
  const state = randomBytes(24).toString('base64url')
  let redirectUri = ''

  const code = await new Promise<string>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const reply = (status: number, text: string): void => {
        res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' })
        res.end(page(text))
      }
      if (url.pathname !== '/oauth2callback') return reply(404, 'Not found.')
      if (url.searchParams.get('state') !== state)
        return reply(
          400,
          'This sign-in link is out of date. Go back to Vantis and press Connect again.'
        )
      const error = url.searchParams.get('error')
      const received = url.searchParams.get('code')
      if (error) {
        reply(200, 'Sign-in cancelled. You can close this tab and go back to Vantis.')
        return finish(
          error === 'access_denied'
            ? cancelled()
            : new GoogleError('other', 'Google could not complete the sign-in. Please try again.')
        )
      }
      if (!received) return reply(400, 'Google did not send a sign-in code. Please try again.')
      reply(200, 'Almost done. You can close this tab and go back to Vantis.')
      finish(null, received)
    })
    const timer = setTimeout(
      () =>
        finish(
          new GoogleError(
            'timeout',
            'Google sign-in took too long. Press Connect Google Drive to try again.'
          )
        ),
      options.timeoutMs ?? SIGN_IN_TIMEOUT_MS
    )
    const onAbort = (): void => finish(cancelled())
    let settled = false
    function finish(error: Error | null, value = ''): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      server.close()
      if (error) reject(error)
      else resolve(value)
    }
    if (signal?.aborted) return onAbort()
    signal?.addEventListener('abort', onAbort)
    server.on('error', () =>
      finish(
        new GoogleError('other', 'Vantis could not start the Google sign-in. Please try again.')
      )
    )
    server.listen(0, '127.0.0.1', () => {
      redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/oauth2callback`
      const url = new URL(endpoints.auth)
      url.search = new URLSearchParams({
        client_id: credentials.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: SCOPES.join(' '),
        // Both are needed for Google to return a refresh token every time.
        access_type: 'offline',
        prompt: 'consent',
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256'
      }).toString()
      Promise.resolve()
        .then(() => openExternal(url.toString()))
        .catch(() =>
          finish(new GoogleError('other', 'Vantis could not open your web browser to sign in.'))
        )
    })
  })

  const res = await googleFetch(
    endpoints.token,
    {
      method: 'POST',
      body: new URLSearchParams({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        code,
        code_verifier: verifier,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri
      })
    },
    signal
  )
  const tokens = (await res.json().catch(() => ({}))) as {
    access_token?: string
    refresh_token?: string
    scope?: string
  }
  if (!res.ok || !tokens.access_token || !tokens.refresh_token)
    throw new GoogleError('other', 'Google could not complete the sign-in. Please try again.')
  // Google lets people untick single permissions on the consent page.
  if (tokens.scope !== undefined && !tokens.scope.split(' ').includes(DRIVE_FILE_SCOPE))
    throw new GoogleError(
      'other',
      'Vantis was not given permission to save files. Connect again and tick the Google Drive box.'
    )

  // Only a label, so a failure here must not throw away a good sign-in.
  const email = await googleFetch(
    endpoints.userInfo,
    { headers: { Authorization: `Bearer ${tokens.access_token}` } },
    signal
  )
    .then(async (r) => (r.ok ? ((await r.json()) as { email?: string }).email : undefined))
    .catch(() => undefined)
  if (signal?.aborted) throw cancelled()
  return { refreshToken: tokens.refresh_token, email: email ?? 'your Google account' }
}
