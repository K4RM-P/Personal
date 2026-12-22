import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AFTER_HOURS_QUIET_MS,
  CHECK_INTERVAL_MS,
  FIRST_CHECK_DELAY_MS,
  UpdateService,
  summarizeReleaseNotes,
  type SaleGate,
  type UpdaterLike
} from '../main/update/updateService'
import { UpdateStore } from '../main/update/updateStore'
import { SaleTracker } from '../main/license/saleTracker'

class FakeUpdater extends EventEmitter implements UpdaterLike {
  autoDownload = false
  autoInstallOnAppQuit = false
  allowPrerelease = false
  allowDowngrade = true
  checks = 0
  installs: Array<[boolean | undefined, boolean | undefined]> = []
  checkError: Error | null = null
  async checkForUpdates(): Promise<unknown> {
    this.checks++
    if (this.checkError) throw this.checkError
    return null
  }
  quitAndInstall(a?: boolean, b?: boolean): void {
    this.installs.push([a, b])
  }
}

let dir: string
let updater: FakeUpdater
let store: UpdateStore
let sale: { inProgress: boolean; idle: number | null }
let clock: Date
let statuses: string[]

const gate = (): SaleGate => ({ isInProgress: () => sale.inProgress, idleForMs: () => sale.idle })

function make(enabled = true): UpdateService {
  const s = new UpdateService({
    updater,
    store,
    sales: gate(),
    currentVersion: '1.3.0',
    enabled,
    onStatus: (st) => statuses.push(st.state),
    log: () => undefined,
    now: () => clock,
    startedAt: clock.getTime() - 10 * 3600_000
  })
  s.start()
  return s
}

beforeEach(() => {
  vi.useFakeTimers()
  dir = mkdtempSync(join(tmpdir(), 'upd-'))
  updater = new FakeUpdater()
  store = new UpdateStore(join(dir, 'update-state.json'))
  sale = { inProgress: false, idle: 60 * 60_000 }
  clock = new Date(2026, 5, 10, 2, 30, 0) // 2:30 AM local
  statuses = []
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

function downloaded(version = '1.4.0', notes: unknown = null): void {
  updater.emit('update-available', { version })
  updater.emit('update-downloaded', { version, releaseNotes: notes })
}

describe('configuration', () => {
  it('auto-downloads, installs on quit, never downgrades', () => {
    make()
    expect(updater.autoDownload).toBe(true)
    expect(updater.autoInstallOnAppQuit).toBe(true)
    expect(updater.allowDowngrade).toBe(false)
  })
  it('"Get updates early" maps to allowPrerelease, default off, and follows changes', () => {
    const s = make()
    expect(updater.allowPrerelease).toBe(false)
    s.setSettings({ getUpdatesEarly: true })
    expect(updater.allowPrerelease).toBe(true)
    s.setSettings({ getUpdatesEarly: false })
    expect(updater.allowPrerelease).toBe(false)
  })
  it('defaults: after-hours install on, early updates off', () => {
    const s = make()
    expect(s.getOverview().settings).toEqual({ installAfterHours: true, getUpdatesEarly: false })
    expect(s.getOverview().channel).toBe('stable')
  })
  it('stays inert when disabled (dev builds)', async () => {
    const s = make(false)
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 2)
    expect(updater.checks).toBe(0)
    expect(s.installNow()).toEqual({ ok: false, reason: 'disabled' })
  })
})

describe('check schedule', () => {
  it('does not check at startup, checks after 30 s, then every 4 h', async () => {
    make()
    expect(updater.checks).toBe(0)
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS - 1)
    expect(updater.checks).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(updater.checks).toBe(1)
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
    expect(updater.checks).toBe(2)
  })
  it('manual check works and records last check time/result', async () => {
    const s = make()
    updater.checkForUpdates = async () => {
      updater.checks++
      updater.emit('update-not-available')
      return null
    }
    await s.checkNow()
    const o = s.getOverview()
    expect(o.lastCheckResult).toBe('up_to_date')
    expect(o.lastCheckAt).toBe(clock.toISOString())
    expect(o.status.state).toBe('idle')
  })
  it('errors are kept for the manager screen, never thrown, and retried later', async () => {
    const s = make()
    updater.checkError = new Error('offline')
    await expect(s.checkNow()).resolves.toBeUndefined()
    expect(s.getOverview().lastError).toBe('offline')
    expect(s.getOverview().lastCheckResult).toBe('error')
    expect(s.getStatus()).toMatchObject({ state: 'error', error: 'offline' })
    updater.checkError = null
    const before = updater.checks
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(updater.checks).toBeGreaterThan(before)
  })
  it('a failed re-check does not hide an already-downloaded update', async () => {
    const s = make()
    downloaded()
    updater.emit('error', new Error('boom'))
    expect(s.getStatus()).toMatchObject({ state: 'ready', version: '1.4.0' })
  })
  it('reports download progress', () => {
    const s = make()
    updater.emit('update-available', { version: '1.4.0' })
    updater.emit('download-progress', { percent: 41.6 })
    expect(s.getStatus()).toMatchObject({ state: 'downloading', percent: 42, version: '1.4.0' })
  })
})

describe('install gating: never during a sale', () => {
  it('Restart and update now installs when idle (silent, relaunch)', () => {
    const s = make()
    downloaded()
    expect(s.installNow()).toEqual({ ok: true })
    expect(updater.installs).toEqual([[true, true]])
  })
  it('Restart and update now is refused while a sale is open', () => {
    const s = make()
    downloaded()
    sale.inProgress = true
    expect(s.installNow()).toEqual({ ok: false, reason: 'sale_in_progress' })
    expect(updater.installs).toHaveLength(0)
    expect(s.getOverview().saleInProgress).toBe(true)
  })
  it('refused when nothing is downloaded', () => {
    expect(make().installNow()).toEqual({ ok: false, reason: 'not_ready' })
  })
  it('quitting during a sale turns autoInstallOnAppQuit off for that quit', () => {
    const s = make()
    sale.inProgress = true
    s.onBeforeQuit()
    expect(updater.autoInstallOnAppQuit).toBe(false)
  })
  it('a normal quit leaves autoInstallOnAppQuit on', () => {
    const s = make()
    s.onBeforeQuit()
    expect(updater.autoInstallOnAppQuit).toBe(true)
  })
})

describe('after-hours auto-install', () => {
  it('installs at 2:30 AM when downloaded, setting on, idle 60 min', () => {
    const s = make()
    downloaded()
    expect(s.maybeInstallAfterHours()).toBe(true)
    expect(updater.installs).toEqual([[true, true]])
  })
  it('the timer drives it (checked every minute)', async () => {
    make()
    downloaded()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(updater.installs).toHaveLength(1)
  })
  it.each([
    ['not downloaded', () => undefined],
    ['sale open', () => (sale.inProgress = true)],
    ['sale idle only 29 min', () => (sale.idle = AFTER_HOURS_QUIET_MS - 60_000)],
    ['setting off', () => undefined]
  ])('does not install: %s', (name, arrange) => {
    const s = make()
    if (name !== 'not downloaded') downloaded()
    arrange()
    if (name === 'setting off') s.setSettings({ installAfterHours: false })
    expect(s.maybeInstallAfterHours()).toBe(false)
    expect(updater.installs).toHaveLength(0)
  })
  it.each([0, 0.9, 5, 12, 23])('does not install outside 1:00-5:00 AM (hour %s)', (h) => {
    clock = new Date(2026, 5, 10, Math.floor(h), Math.round((h % 1) * 60))
    const s = make()
    downloaded()
    expect(s.maybeInstallAfterHours()).toBe(false)
  })
  it.each([1, 3, 4])('installs at hour %s', (h) => {
    clock = new Date(2026, 5, 10, h, 0)
    const s = make()
    downloaded()
    expect(s.maybeInstallAfterHours()).toBe(true)
  })
  it('app launched less than 30 min ago does not count as 30 quiet minutes', () => {
    const s = new UpdateService({
      updater,
      store,
      sales: { isInProgress: () => false, idleForMs: () => null },
      currentVersion: '1.3.0',
      enabled: true,
      onStatus: () => undefined,
      log: () => undefined,
      now: () => clock,
      startedAt: clock.getTime() - 10 * 60_000
    })
    s.start()
    downloaded()
    expect(s.maybeInstallAfterHours()).toBe(false)
  })
  it('no sale all session and app up for hours counts as quiet', () => {
    sale.idle = null
    const s = make()
    downloaded()
    expect(s.maybeInstallAfterHours()).toBe(true)
  })
})

describe('what is new', () => {
  it('captures release notes at download time for the post-update toast', () => {
    make()
    downloaded('1.4.0', '<h2>Fixes</h2><ul><li>Faster checkout</li><li>Barcode fix</li></ul>')
    expect(store.get().downloadedNotes).toEqual({
      version: '1.4.0',
      notes: 'Fixes\nFaster checkout\nBarcode fix'
    })
  })
  it('summarizes array notes, strips markup and truncates', () => {
    expect(summarizeReleaseNotes([{ version: '1.4.0', note: '<p>One &amp; two</p>' }])).toBe(
      'One & two'
    )
    expect(summarizeReleaseNotes(null)).toBeNull()
    expect(summarizeReleaseNotes('x'.repeat(1000))!.length).toBeLessThanOrEqual(400)
  })
})

describe('SaleTracker.idleForMs (feeds the 30 minute rule)', () => {
  it('null before any sale, 0 during, elapsed after', () => {
    let t = 1_000_000
    const st = new SaleTracker(() => t)
    expect(st.idleForMs()).toBeNull()
    st.begin()
    t += 5000
    expect(st.idleForMs()).toBe(0)
    st.end()
    t += 31 * 60_000
    expect(st.idleForMs()).toBe(31 * 60_000)
  })
})
