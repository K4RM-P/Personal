/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { describe, it, expect } from 'vitest'
import { LicenseService, normalizePortalUrl } from '../main/license/licenseService'
import { SaleTracker } from '../main/license/saleTracker'
import type { LicenseStore, SecretCodec } from '../main/license/licenseStore'
import { makeKeys, signToken, claims } from './licenseTestUtils'

const keys = makeKeys()
const mem = (): LicenseStore & { data: Map<string, string> } => {
  const data = new Map<string, string>()
  return { data, get: async (k) => data.get(k) ?? '', set: async (k, v) => void data.set(k, v) }
}
const codec = (available = true): SecretCodec => ({
  available: () => available,
  encrypt: (s) => `ENC:${s}`,
  decrypt: (s) => {
    if (!s.startsWith('ENC:')) throw new Error('bad')
    return s.slice(4)
  }
})

function make(
  opts: {
    available?: boolean
    responses?: Array<
      (path: string, body: Record<string, unknown>) => { status: number; json: unknown } | 'throw'
    >
    clock?: { t: number }
  } = {}
) {
  const store = mem()
  const clock = opts.clock ?? { t: Date.parse('2026-08-01T12:00:00Z') }
  const sale = new SaleTracker(() => clock.t)
  const requests: { path: string; body: Record<string, unknown> }[] = []
  const queue = [...(opts.responses ?? [])]
  const svc = new LicenseService({
    store,
    codec: codec(opts.available ?? true),
    now: () => new Date(clock.t),
    publicKeyBase64: keys.publicKeyBase64,
    defaultPortalUrl: 'http://portal.test',
    appInfo: () => ({ version: '1.0.0', deviceName: 'PC', os: 'Win' }),
    saleTracker: sale,
    fetchFn: async (url, init) => {
      const path = url.replace('http://portal.test', '')
      const body = JSON.parse(init.body ?? '{}')
      requests.push({ path, body })
      const next = queue.shift()
      if (!next || next === 'throw') throw new Error('offline')
      const r = next(path, body)
      if (r === 'throw') throw new Error('offline')
      return { status: r.status, json: async () => r.json }
    }
  })
  const tokenFor = (extra: Record<string, unknown> = {}): string =>
    signToken(keys.privateKey, claims(svc.getDeviceId(), new Date(clock.t), extra))
  return { svc, store, clock, sale, requests, tokenFor }
}

const ok = (t: () => string) => () => ({ status: 200, json: { token: t() } })

describe('LicenseService', () => {
  it('first run: persists deviceId + firstLaunchAt; grace not_activated, nobody restricted on update day', async () => {
    const { svc, store } = make()
    await svc.init()
    svc.dispose()
    const s = svc.getStatus()
    expect(s).toMatchObject({
      state: 'grace',
      reason: 'not_activated',
      hasKey: false,
      banner: 'not_activated'
    })
    expect(s.deviceId).toMatch(/^[0-9a-f-]{36}$/)
    expect(store.data.get('license.firstLaunchAt')).toBeTruthy()
    expect(store.data.get('license.deviceId')).toBe(s.deviceId)
  })

  it('firstLaunchAt is persisted once; 31 days later without a key -> restricted', async () => {
    const m = make()
    await m.svc.init()
    m.svc.dispose()
    m.clock.t += 31 * 86400_000
    expect(m.svc.getStatus()).toMatchObject({ state: 'restricted', reason: 'not_activated' })
  })

  it('activate stores the key encrypted, never exposes more than last 4, and goes active', async () => {
    const h: { m?: ReturnType<typeof make> } = {}
    const m = make({ responses: [ok(() => h.m!.tokenFor())] })
    h.m = m
    await m.svc.init()
    m.svc.dispose()
    const res = await m.svc.activate('VNTS-AAAA-BBBB-CCCC-WXYZ')
    expect(res.ok).toBe(true)
    expect(res.status).toMatchObject({ state: 'active', hasKey: true, keyLast4: 'WXYZ' })
    expect(JSON.stringify(res.status)).not.toContain('VNTS-AAAA')
    expect(m.store.data.get('license.keyEnc')).toBe('ENC:VNTS-AAAA-BBBB-CCCC-WXYZ')
    expect(m.requests[0].path).toBe('/api/license/activate')
    expect(m.requests[0].body).toMatchObject({
      licenseKey: 'VNTS-AAAA-BBBB-CCCC-WXYZ',
      deviceName: 'PC'
    })
  })

  it('activation failure keeps previous state and gives a friendly message', async () => {
    const m = make({
      responses: [
        () => ({ status: 401, json: { error: { code: 'invalid_license', message: 'x' } } })
      ]
    })
    await m.svc.init()
    m.svc.dispose()
    const res = await m.svc.activate('BADKEY')
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/wasn't recognized/)
    expect(res.status.hasKey).toBe(false)
    expect(m.store.data.get('license.keyEnc')).toBeUndefined()
  })

  it('refuses to store a key when secure storage is unavailable (never plaintext)', async () => {
    const m = make({ available: false })
    await m.svc.init()
    m.svc.dispose()
    const res = await m.svc.activate('KEY-1234')
    expect(res.ok).toBe(false)
    expect([...m.store.data.values()].join('|')).not.toContain('KEY-1234')
  })

  it('rejects a server token that fails verification (never trusts it)', async () => {
    const forged = signToken(makeKeys().privateKey, claims('whatever', new Date()))
    const m = make({ responses: [() => ({ status: 200, json: { token: forged } })] })
    await m.svc.init()
    m.svc.dispose()
    const res = await m.svc.activate('KEY-1234')
    expect(res.ok).toBe(false)
    expect(res.status.hasKey).toBe(false)
  })

  async function activated(extra: Array<() => { status: number; json: unknown } | 'throw'> = []) {
    const h: { m?: ReturnType<typeof make> } = {}
    const m = make({ responses: [ok(() => h.m!.tokenFor()), ...extra] })
    h.m = m
    await m.svc.init()
    m.svc.dispose()
    await m.svc.activate('KEY-1234')
    m.requests.length = 0
    return m
  }

  it('check: offline/5xx/invalid never downgrade state', async () => {
    const m = await activated([
      'throw',
      () => ({ status: 500, json: {} }),
      () => ({ status: 401, json: { error: { code: 'invalid_license', message: '' } } })
    ])
    for (let i = 0; i < 3; i++) {
      const r = await m.svc.checkNow()
      expect(r.deferred).toBe(false)
      expect(r.status.state).toBe('active')
    }
    expect(m.svc.getStatus().lastCheckError).toBeTruthy()
  })

  it('check: 404 device_not_activated triggers activate and uses its token', async () => {
    const h: { m?: ReturnType<typeof make> } = {}
    const soon = (): string => new Date(Date.now() + 5 * 86400_000).toISOString()
    const m = make({
      responses: [
        () => ({ status: 200, json: { token: h.m!.tokenFor() } }), // initial activate
        () => ({ status: 404, json: { error: { code: 'device_not_activated', message: '' } } }), // check
        () => ({
          status: 200,
          json: {
            token: h.m!.tokenFor({ state: 'grace', graceEndsAt: soon(), reason: 'payment_failed' })
          }
        })
      ]
    })
    h.m = m
    await m.svc.init()
    m.svc.dispose()
    await m.svc.activate('KEY-1234')
    m.requests.length = 0
    const r = await m.svc.checkNow()
    expect(m.requests.map((x) => x.path)).toEqual(['/api/license/check', '/api/license/activate'])
    expect(r.status).toMatchObject({ state: 'grace', reason: 'payment_failed', banner: 'billing' })
  })

  it('defers checks while a sale is in progress, then runs when it completes', async () => {
    const h: { m?: ReturnType<typeof make> } = {}
    const m = make({
      responses: [
        () => ({ status: 200, json: { token: h.m!.tokenFor() } }),
        () => ({ status: 200, json: { token: h.m!.tokenFor() } })
      ]
    })
    h.m = m
    await m.svc.init()
    m.svc.dispose()
    await m.svc.activate('KEY-1234')
    m.requests.length = 0
    m.sale.begin()
    const r = await m.svc.checkNow()
    expect(r.deferred).toBe(true)
    expect(m.requests).toHaveLength(0)
    m.sale.end()
    await new Promise((res) => setTimeout(res, 10))
    expect(m.requests.map((x) => x.path)).toEqual(['/api/license/check'])
  })

  it('a restricted token restricts; offline after expiry falls back to grace then offline_too_long', async () => {
    const h: { m?: ReturnType<typeof make> } = {}
    const m = make({
      responses: [
        () => ({
          status: 200,
          json: { token: h.m!.tokenFor({ state: 'restricted', reason: 'subscription_canceled' }) }
        })
      ]
    })
    h.m = m
    await m.svc.init()
    m.svc.dispose()
    await m.svc.activate('KEY-1234')
    expect(m.svc.getStatus()).toMatchObject({
      state: 'restricted',
      reason: 'subscription_canceled'
    })
    m.clock.t += 8 * 86400_000
    expect(m.svc.getStatus()).toMatchObject({ state: 'grace', reason: 'offline', offline: true })
    m.clock.t += 23 * 86400_000
    expect(m.svc.getStatus()).toMatchObject({ state: 'restricted', reason: 'offline_too_long' })
  })

  it('portal URL override validates and is used for requests', async () => {
    expect(normalizePortalUrl('http://localhost:3000/')).toBe('http://localhost:3000')
    expect(normalizePortalUrl('ftp://x')).toBeNull()
    expect(normalizePortalUrl('nonsense')).toBeNull()
    expect(normalizePortalUrl('  ')).toBe('')
    const m = make()
    await m.svc.init()
    m.svc.dispose()
    expect((await m.svc.setPortalUrlOverride('nope')).ok).toBe(false)
    expect((await m.svc.setPortalUrlOverride('http://localhost:3000')).ok).toBe(true)
    expect(m.svc.getStatus()).toMatchObject({
      portalUrl: 'http://localhost:3000',
      portalUrlOverride: 'http://localhost:3000'
    })
    await m.svc.setPortalUrlOverride('')
    expect(m.svc.getStatus().portalUrl).toBe('http://portal.test')
  })

  it('an undecryptable stored key (e.g. restored on another PC) is treated as not activated, not a crash', async () => {
    const m = make()
    m.store.data.set('license.keyEnc', 'garbage')
    await m.svc.init()
    m.svc.dispose()
    expect(m.svc.getStatus().hasKey).toBe(false)
  })
})

describe('LicenseService key normalisation', () => {
  it('sends and stores the canonical key', async () => {
    const h: { m?: ReturnType<typeof make> } = {}
    const m = make({ responses: [ok(() => h.m!.tokenFor())] })
    h.m = m
    await m.svc.init()
    m.svc.dispose()
    const res = await m.svc.activate(' vnts 7k2qd 0m9xr ab3cd ef4gh jk5mn pq6rs ')
    expect(res.ok).toBe(true)
    expect(m.requests[0].body.licenseKey).toBe('VNTS-7K2QD-0M9XR-AB3CD-EF4GH-JK5MN-PQ6RS')
    expect(res.status.keyLast4).toBe('6RS'.length ? 'PQ6RS'.slice(-4) : '')
  })
})
