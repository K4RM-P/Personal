/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ReportQueue, backoffDelayMs, BACKOFF_MS } from '../main/support/reportQueue'
import { buildMultipart, deriveSubject, fitDiagnosticsJson } from '../main/support/multipart'

type Res = { status: number; body?: unknown; headers?: Record<string, string>; throws?: boolean }

function setup(
  creds: { licenseKey: string; deviceId: string; portalUrl: string } | null = {
    licenseKey: 'VNTS-AAAA-BBBB-CCCC-DDDD',
    deviceId: 'dev-1',
    portalUrl: 'http://localhost:3000'
  }
) {
  const dir = mkdtempSync(join(tmpdir(), 'vq-'))
  const clock = { t: Date.parse('2026-08-01T12:00:00Z') }
  const calls: { url: string; body: Buffer; contentType: string }[] = []
  const queue: Res[] = []
  let notActivated = 0
  const q = new ReportQueue({
    dir,
    now: () => clock.t,
    getCredentials: () => creds,
    onDeviceNotActivated: () => notActivated++,
    fetchFn: async (url, init) => {
      calls.push({ url, body: init.body, contentType: init.headers['Content-Type'] })
      const r = queue.shift() ?? { status: 200, body: { ticketNumber: 'VT-000001' } }
      if (r.throws) throw new Error('network down')
      return {
        status: r.status,
        headers: { get: (n: string) => r.headers?.[n] ?? null },
        json: async () => r.body ?? {}
      }
    }
  })
  return { dir, clock, calls, queue, q, notActivated: () => notActivated }
}
const report = {
  subject: 's',
  description: 'd',
  severity: 'normal' as const,
  appVersion: '1.0.0',
  os: 'Win',
  diagnosticsJson: '{"logs":[]}',
  screenshot: null
}

let dirs: string[] = []
afterEach(() => {
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  dirs = []
})
beforeEach(() => {
  dirs = []
})

describe('ReportQueue', () => {
  it('sends immediately and leaves nothing queued', async () => {
    const s = setup()
    dirs.push(s.dir)
    const r = await s.q.submit(report)
    expect(r).toEqual({ kind: 'sent', ticketNumber: 'VT-000001' })
    expect(s.calls[0].url).toBe('http://localhost:3000/api/tickets/from-device')
    expect(s.q.list()).toHaveLength(0)
  })

  it('queues on network failure and retries on the backoff schedule with a fake clock', async () => {
    const s = setup()
    dirs.push(s.dir)
    s.queue.push({ status: 0, throws: true })
    expect(await s.q.submit(report)).toEqual({ kind: 'queued', reason: 'offline' })
    expect(s.q.status().pending).toBe(1)

    // not due yet
    s.clock.t += 30_000
    await s.q.processDue()
    expect(s.calls).toHaveLength(1)

    // due after 1 minute; fails again (503) -> next delay 5 min
    s.clock.t += 31_000
    s.queue.push({ status: 503 })
    await s.q.processDue()
    expect(s.calls).toHaveLength(2)
    expect(Date.parse(s.q.list()[0].nextAttemptAt!) - s.clock.t).toBe(BACKOFF_MS[1])

    s.clock.t += BACKOFF_MS[1] - 1
    await s.q.processDue()
    expect(s.calls).toHaveLength(2)
    s.clock.t += 1
    const done = await s.q.processDue() // default success
    expect(done.sent).toEqual(['VT-000001'])
    expect(s.q.list()).toHaveLength(0)
    expect(readdirSync(s.dir)).toEqual([])
  })

  it('backoff is 1m,5m,30m,2h,6h then capped', () => {
    expect([1, 2, 3, 4, 5, 6, 20].map(backoffDelayMs)).toEqual([
      60_000, 300_000, 1_800_000, 7_200_000, 21_600_000, 21_600_000, 21_600_000
    ])
  })

  it('429 honours Retry-After when longer than the backoff', async () => {
    const s = setup()
    dirs.push(s.dir)
    s.queue.push({
      status: 429,
      headers: { 'Retry-After': '600' },
      body: { error: { code: 'rate_limited', message: 'slow' } }
    })
    expect(await s.q.submit(report)).toEqual({ kind: 'queued', reason: 'offline' })
    expect(Date.parse(s.q.list()[0].nextAttemptAt!) - s.clock.t).toBe(600_000)
  })

  it('does not retry 4xx (other than 429): surfaces the error and marks failed', async () => {
    const s = setup()
    dirs.push(s.dir)
    s.queue.push({ status: 400, body: { error: { code: 'bad_request', message: 'bad field' } } })
    expect(await s.q.submit(report)).toEqual({ kind: 'rejected', message: 'bad field' })
    s.clock.t += 10 * 3_600_000
    await s.q.processDue()
    expect(s.calls).toHaveLength(1)
    expect(s.q.status()).toMatchObject({ pending: 0, failed: 1 })
  })

  it('413 and 401 are also terminal', async () => {
    const s = setup()
    dirs.push(s.dir)
    s.queue.push({ status: 413, body: { error: { code: 'payload_too_large', message: 'big' } } })
    expect((await s.q.submit(report)).kind).toBe('rejected')
    s.queue.push({ status: 401, body: { error: { code: 'invalid_license', message: 'no' } } })
    expect((await s.q.submit(report)).kind).toBe('rejected')
  })

  it('device_not_activated is retried and nudges licensing', async () => {
    const s = setup()
    dirs.push(s.dir)
    s.queue.push({ status: 404, body: { error: { code: 'device_not_activated', message: 'x' } } })
    expect((await s.q.submit(report)).kind).toBe('queued')
    expect(s.notActivated()).toBe(1)
  })

  it('without a license key it saves and waits; sends once a key exists', async () => {
    let creds: { licenseKey: string; deviceId: string; portalUrl: string } | null = null
    const dir = mkdtempSync(join(tmpdir(), 'vq-'))
    dirs.push(dir)
    const calls: string[] = []
    const q = new ReportQueue({
      dir,
      now: () => 0,
      getCredentials: () => creds,
      fetchFn: async (url) => {
        calls.push(url)
        return {
          status: 200,
          headers: { get: () => null },
          json: async () => ({ ticketNumber: 'VT-000009' })
        }
      }
    })
    expect(await q.submit(report)).toEqual({ kind: 'queued', reason: 'no_license_key' })
    expect(calls).toHaveLength(0)
    expect(q.status().waitingForKey).toBe(1)
    await q.processDue()
    expect(calls).toHaveLength(0)
    creds = { licenseKey: 'K', deviceId: 'd', portalUrl: 'http://x' }
    expect((await q.processDue()).sent).toEqual(['VT-000009'])
    expect(q.list()).toHaveLength(0)
  })

  it('survives a restart: a new queue instance on the same dir sees pending reports', async () => {
    const s = setup()
    dirs.push(s.dir)
    s.queue.push({ status: 0, throws: true })
    await s.q.submit({ ...report, screenshot: Buffer.from([1, 2, 3]) })
    const again = new ReportQueue({
      dir: s.dir,
      now: () => s.clock.t + 120_000,
      getCredentials: () => ({ licenseKey: 'K', deviceId: 'd', portalUrl: 'http://x' }),
      fetchFn: async (_u, init) => {
        expect(init.body.includes(Buffer.from([1, 2, 3]))).toBe(true) // screenshot persisted
        return {
          status: 200,
          headers: { get: () => null },
          json: async () => ({ ticketNumber: 'VT-000002' })
        }
      }
    })
    expect(again.status().pending).toBe(1)
    expect((await again.processDue()).sent).toEqual(['VT-000002'])
    expect(existsSync(s.dir) && readdirSync(s.dir).length).toBe(0)
  })

  it('sends licenseKey/deviceId/fields and the screenshot as multipart', async () => {
    const s = setup()
    dirs.push(s.dir)
    await s.q.submit({ ...report, screenshot: Buffer.from('PNGDATA') })
    const text = s.calls[0].body.toString('latin1')
    expect(s.calls[0].contentType).toMatch(/^multipart\/form-data; boundary=/)
    for (const n of [
      'licenseKey',
      'deviceId',
      'subject',
      'description',
      'severity',
      'appVersion',
      'os',
      'diagnostics',
      'screenshot'
    ])
      expect(text).toContain(`name="${n}"`)
    expect(text).toContain('Content-Type: image/png')
    expect(text).toContain('PNGDATA')
    expect(text).toContain('VNTS-AAAA-BBBB-CCCC-DDDD')
  })
})

describe('buildMultipart', () => {
  it('produces a well-formed body', () => {
    const { body, contentType, boundary } = buildMultipart(
      { a: '1', b: 'two\nlines' },
      [{ name: 'f', filename: 'x.png', contentType: 'image/png', data: Buffer.from([0, 255, 10]) }],
      'BOUND'
    )
    expect(boundary).toBe('BOUND')
    expect(contentType).toBe('multipart/form-data; boundary=BOUND')
    const s = body.toString('latin1')
    expect(s.startsWith('--BOUND\r\nContent-Disposition: form-data; name="a"\r\n\r\n1\r\n')).toBe(
      true
    )
    expect(s).toContain('name="b"\r\n\r\ntwo\nlines\r\n')
    expect(s).toContain('name="f"; filename="x.png"\r\nContent-Type: image/png\r\n\r\n')
    expect(s.endsWith('--BOUND--\r\n')).toBe(true)
    expect(body.includes(Buffer.from([0, 255, 10]))).toBe(true)
  })
  it('sanitises quotes/newlines in names and keeps UTF-8 intact', () => {
    const { body } = buildMultipart({ 'a"b\n': 'é✓' }, [], 'B')
    const s = body.toString('utf8')
    expect(s).toContain('name="a%22b "')
    expect(s).toContain('é✓')
  })
  it('generates a unique boundary by default', () => {
    expect(buildMultipart({}).boundary).not.toBe(buildMultipart({}).boundary)
  })
})

describe('deriveSubject / fitDiagnosticsJson', () => {
  it('uses the first line, capped at 80 chars', () => {
    expect(deriveSubject('Printer jams\nmore text')).toBe('Printer jams')
    expect(deriveSubject('  \n\nx')).toBe('x')
    expect(deriveSubject('a'.repeat(200)).length).toBeLessThanOrEqual(80)
    expect(deriveSubject('')).toBe('Problem report')
  })
  it('keeps small diagnostics intact', () => {
    const d = { appVersion: '1', logs: ['a', 'b'] }
    expect(JSON.parse(fitDiagnosticsJson(d).json)).toEqual(d)
  })
  it('truncates oldest log lines first to fit the limit', () => {
    const logs = Array.from(
      { length: 2000 },
      (_, i) => `line-${String(i).padStart(4, '0')}-${'x'.repeat(200)}`
    )
    const { json, truncatedLogLines } = fitDiagnosticsJson({ appVersion: '1', logs }, 100 * 1024)
    expect(Buffer.byteLength(json)).toBeLessThanOrEqual(100 * 1024)
    expect(truncatedLogLines).toBeGreaterThan(0)
    const parsed = JSON.parse(json)
    expect(parsed.appVersion).toBe('1')
    expect(parsed.logs.at(-1)).toBe(logs.at(-1)) // newest kept
    expect(parsed.logs[0]).not.toBe(logs[0]) // oldest dropped
  })
  it('falls back to no logs if even the rest is too big', () => {
    const { json } = fitDiagnosticsJson({ big: 'y'.repeat(5000), logs: ['a'] }, 1000)
    expect(JSON.parse(json).logs).toEqual([])
  })
})
