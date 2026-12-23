import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { signInToGoogle } from '../main/backup/googleAuth'
import { getGoogleCredentials, GOOGLE_ENDPOINTS } from '../main/backup/googleConfig'
import { CREDENTIALS, FakeGoogle } from './helpers/fakeGoogle'

let google: FakeGoogle
beforeEach(async () => {
  google = new FakeGoogle()
  await google.start()
})
afterEach(() => google.stop())

const signIn = (
  browser: (url: string) => Promise<void> | void,
  extra: { signal?: AbortSignal; timeoutMs?: number } = {}
): ReturnType<typeof signInToGoogle> =>
  signInToGoogle({
    openExternal: browser,
    credentials: CREDENTIALS,
    endpoints: google.endpoints,
    ...extra
  })
const visit = (redirectUri: string, params: Record<string, string>): Promise<Response> =>
  fetch(`${redirectUri}?${new URLSearchParams(params)}`)

describe('Google sign-in', () => {
  it('uses PKCE with S256 and sends the matching verifier', async () => {
    let authUrl = ''
    const result = await signIn((url) => {
      authUrl = url
      const { code, state, redirectUri } = google.authorize(url)
      void visit(redirectUri, { code, state })
    })
    expect(result).toEqual({ refreshToken: 'refresh', email: 'owner@example.com' })

    const params = new URL(authUrl).searchParams
    expect(params.get('code_challenge_method')).toBe('S256')
    expect(params.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//)
    const verifier = google.tokenRequests[0].get('code_verifier')!
    expect(verifier).toMatch(/^[\w-]{43,128}$/)
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(
      params.get('code_challenge')
    )
    expect(authUrl).not.toContain(verifier)
    expect(authUrl).not.toContain(CREDENTIALS.clientSecret)
  })

  it('refuses a reply with a wrong or missing state, then accepts the real one', async () => {
    const result = await signIn(async (url) => {
      const { code, state, redirectUri } = google.authorize(url)
      expect((await visit(redirectUri, { code: 'stolen', state: 'wrong' })).status).toBe(400)
      expect((await visit(redirectUri, { code: 'stolen' })).status).toBe(400)
      expect((await visit(redirectUri, { error: 'access_denied', state: 'wrong' })).status).toBe(400)
      expect(google.tokenRequests).toHaveLength(0)
      void visit(redirectUri, { code, state })
    })
    expect(result.refreshToken).toBe('refresh')
    expect(google.tokenRequests.map((t) => t.get('code'))).not.toContain('stolen')
  })

  it('says so when the person presses Cancel on the Google page', async () => {
    await expect(
      signIn((url) => {
        const { state, redirectUri } = google.authorize(url)
        void visit(redirectUri, { error: 'access_denied', state })
      })
    ).rejects.toMatchObject({ kind: 'cancelled', message: expect.stringMatching(/cancelled/) })
  })

  it('can be cancelled from Vantis', async () => {
    const abort = new AbortController()
    await expect(
      signIn(() => abort.abort(), { signal: abort.signal })
    ).rejects.toMatchObject({ kind: 'cancelled' })
  })

  it('times out with a clear message', async () => {
    await expect(signIn(() => undefined, { timeoutMs: 20 })).rejects.toMatchObject({
      kind: 'timeout',
      message: expect.stringMatching(/took too long/)
    })
  })

  it('says there is no internet without opening the browser', async () => {
    google.fault = (r) => (r.path === '/reachable' ? { drop: true } : undefined)
    const browser = vi.fn()
    await expect(signIn(browser)).rejects.toMatchObject({
      kind: 'offline',
      message: expect.stringMatching(/internet/)
    })
    expect(browser).not.toHaveBeenCalled()
  })

  it('explains it when the Google Drive permission was left unticked', async () => {
    google.grantedScope = 'https://www.googleapis.com/auth/userinfo.email'
    await expect(
      signIn((url) => {
        const { code, state, redirectUri } = google.authorize(url)
        void visit(redirectUri, { code, state })
      })
    ).rejects.toThrow(/tick the Google Drive box/)
  })
})

describe('Google credentials', () => {
  afterEach(() => vi.unstubAllEnvs())
  const set = (id: string, secret: string): void => {
    vi.stubEnv('MAIN_VITE_GOOGLE_DRIVE_CLIENT_ID', id)
    vi.stubEnv('MAIN_VITE_GOOGLE_DRIVE_CLIENT_SECRET', secret)
    vi.stubEnv('GOOGLE_DRIVE_CLIENT_ID', '')
    vi.stubEnv('GOOGLE_DRIVE_CLIENT_SECRET', '')
  }
  it('needs both values', () => {
    set('', '')
    expect(getGoogleCredentials()).toBeNull()
    set('id', ' ')
    expect(getGoogleCredentials()).toBeNull()
    set(' id ', 'value')
    expect(getGoogleCredentials()).toEqual({ clientId: 'id', clientSecret: 'value' })
  })
  it('only talks to Google over https', () => {
    for (const url of Object.values(GOOGLE_ENDPOINTS)) expect(url).toMatch(/^https:\/\/\w+\.google/)
  })
})
