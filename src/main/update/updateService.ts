import type { UpdateOverview, UpdateSettings, UpdateStatus } from '../../shared/types'
import type { UpdateStore } from './updateStore'

/**
 * Background updater (electron-updater + GitHub Releases), written around one rule:
 * an update may only be INSTALLED when no sale is open. Downloading is always safe.
 *
 * Install paths, and what guards each one:
 *   - autoInstallOnAppQuit: installs when Vantis closes normally. If a sale is open at quit
 *     time the flag is switched off for that quit (see onBeforeQuit).
 *   - After-hours: a downloaded update installs by itself between 1:00 and 5:00 AM, once no
 *     sale has been open for 30 minutes.
 *   - "Restart and update now" (Manager): refused while a sale is open.
 *
 * All collaborators are injected so the timing rules are unit-tested with fake timers.
 */

export const FIRST_CHECK_DELAY_MS = 30 * 1000
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
export const AFTER_HOURS_TICK_MS = 60 * 1000
export const AFTER_HOURS_QUIET_MS = 30 * 60 * 1000
export const AFTER_HOURS_START_HOUR = 1 // inclusive, local time
export const AFTER_HOURS_END_HOUR = 5 // exclusive
const ERROR_RETRY_DELAY_MS = 15 * 60 * 1000
const MAX_NOTES_CHARS = 400

/** The slice of electron-updater's AppUpdater this service touches. */
export interface UpdaterLike {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowPrerelease: boolean
  allowDowngrade: boolean
  checkForUpdates(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
  on(event: string, listener: (...args: never[]) => void): unknown
}

export interface SaleGate {
  isInProgress(): boolean
  /** ms since a sale was last open; null if none this session. */
  idleForMs(): number | null
}

export interface UpdateServiceDeps {
  updater: UpdaterLike
  store: UpdateStore
  sales: SaleGate
  currentVersion: string
  /** False in dev builds: no feed exists, so the service stays inert. */
  enabled: boolean
  onStatus: (status: UpdateStatus) => void
  log: (details: Record<string, unknown>) => void
  now?: () => Date
  /** Time the service started; the after-hours rule needs 30 quiet minutes since then too. */
  startedAt?: number
}

export type InstallResult =
  { ok: true } | { ok: false; reason: 'sale_in_progress' | 'not_ready' | 'disabled' }

interface ReleaseNoteEntry {
  version?: string
  note?: string | null
}

/** Release notes arrive as HTML/markdown text or a per-version array; reduce to short plain text. */
export function summarizeReleaseNotes(
  raw: string | ReleaseNoteEntry[] | null | undefined
): string | null {
  if (!raw) return null
  const text = Array.isArray(raw) ? raw.map((r) => r.note ?? '').join('\n') : raw
  const plain = text
    .replace(/<\/(p|li|h[1-6]|div|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[-*]|#{1,6})\s+/, '').trim())
    .filter(Boolean)
    .join('\n')
    .trim()
  if (!plain) return null
  return plain.length > MAX_NOTES_CHARS
    ? `${plain.slice(0, MAX_NOTES_CHARS - 3).trimEnd()}...`
    : plain
}

export class UpdateService {
  private status: UpdateStatus = { state: 'idle' }
  private downloadedVersion: string | null = null
  private checking = false
  private started = false
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private readonly now: () => Date
  private readonly startedAt: number

  constructor(private readonly deps: UpdateServiceDeps) {
    this.now = deps.now ?? ((): Date => new Date())
    this.startedAt = deps.startedAt ?? this.now().getTime()
  }

  // ---- lifecycle -----------------------------------------------------------------------

  start(): void {
    if (this.started || !this.deps.enabled) return
    this.started = true
    const u = this.deps.updater
    u.autoDownload = true // electron-updater verifies each download's sha512 from latest.yml
    u.autoInstallOnAppQuit = true
    u.allowDowngrade = false // rollback = publish a HIGHER version, never an automatic downgrade
    u.allowPrerelease = this.deps.store.get().settings.getUpdatesEarly

    u.on('update-available', ((info: { version: string }) => {
      this.recordCheck('update_found', null)
      this.setStatus({ state: 'available', version: info.version })
    }) as never)
    u.on('update-not-available', (() => {
      this.recordCheck('up_to_date', null)
      if (!this.downloadedVersion) this.setStatus({ state: 'idle' })
    }) as never)
    u.on('download-progress', ((p: { percent?: number }) => {
      if (this.downloadedVersion) return
      this.setStatus({
        state: 'downloading',
        version: this.status.version,
        percent: Math.max(0, Math.min(100, Math.round(p?.percent ?? 0)))
      })
    }) as never)
    u.on('update-downloaded', ((info: {
      version: string
      releaseNotes?: string | ReleaseNoteEntry[] | null
    }) => {
      this.downloadedVersion = info.version
      this.deps.store.update({
        downloadedNotes: { version: info.version, notes: summarizeReleaseNotes(info.releaseNotes) }
      })
      this.setStatus({ state: 'ready', version: info.version })
    }) as never)
    u.on('error', ((err: Error) => this.handleError(err)) as never)

    // Never block startup: the first check waits 30 s, then every 4 h.
    setTimeout(() => void this.checkNow(), FIRST_CHECK_DELAY_MS).unref?.()
    setInterval(() => void this.checkNow(), CHECK_INTERVAL_MS).unref?.()
    setInterval(() => this.maybeInstallAfterHours(), AFTER_HOURS_TICK_MS).unref?.()
  }

  // ---- checks --------------------------------------------------------------------------

  async checkNow(): Promise<void> {
    if (!this.deps.enabled) return
    if (this.checking || this.status.state === 'downloading') return
    if (this.downloadedVersion) return // already staged; nothing newer to chase until restart
    this.checking = true
    this.deps.updater.allowPrerelease = this.deps.store.get().settings.getUpdatesEarly
    if (this.status.state === 'idle' || this.status.state === 'error') {
      this.setStatus({ state: 'checking' })
    }
    try {
      await this.deps.updater.checkForUpdates()
    } catch (err) {
      this.handleError(err instanceof Error ? err : new Error(String(err)))
    } finally {
      this.checking = false
    }
  }

  private handleError(err: Error): void {
    // Logged and kept for the Manager's update screen only. Cashiers never see it.
    this.deps.log({ source: 'updateService', message: err.message })
    this.recordCheck('error', err.message)
    if (this.downloadedVersion) {
      // A failed re-check must not hide an update that is already downloaded and ready.
      this.setStatus({ state: 'ready', version: this.downloadedVersion })
      return
    }
    this.setStatus({ state: 'error', error: err.message })
    if (!this.retryTimer) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null
        void this.checkNow()
      }, ERROR_RETRY_DELAY_MS)
      this.retryTimer.unref?.()
    }
  }

  private recordCheck(result: 'up_to_date' | 'update_found' | 'error', error: string | null): void {
    this.deps.store.update({
      lastCheckAt: this.now().toISOString(),
      lastCheckResult: result,
      lastError: error
    })
  }

  // ---- install -------------------------------------------------------------------------

  installNow(): InstallResult {
    if (!this.deps.enabled) return { ok: false, reason: 'disabled' }
    if (this.status.state !== 'ready') return { ok: false, reason: 'not_ready' }
    if (this.deps.sales.isInProgress()) return { ok: false, reason: 'sale_in_progress' }
    this.deps.log({ source: 'updateService', event: 'install-now', version: this.status.version })
    // isSilent=true: NSIS /S, no installer UI. isForceRunAfter=true: relaunch Vantis after.
    this.deps.updater.quitAndInstall(true, true)
    return { ok: true }
  }

  /** True when the local clock is inside the 1:00-5:00 AM install window. */
  isAfterHours(): boolean {
    const h = this.now().getHours()
    return h >= AFTER_HOURS_START_HOUR && h < AFTER_HOURS_END_HOUR
  }

  maybeInstallAfterHours(): boolean {
    if (!this.deps.enabled || this.status.state !== 'ready') return false
    if (!this.deps.store.get().settings.installAfterHours) return false
    if (!this.isAfterHours()) return false
    if (this.deps.sales.isInProgress()) return false
    const saleIdle = this.deps.sales.idleForMs()
    const sinceStart = this.now().getTime() - this.startedAt
    // 30 quiet minutes: since the last sale activity, or since launch if there was none.
    if ((saleIdle ?? sinceStart) < AFTER_HOURS_QUIET_MS) return false
    if (sinceStart < AFTER_HOURS_QUIET_MS) return false
    this.deps.log({
      source: 'updateService',
      event: 'after-hours-install',
      version: this.status.version
    })
    this.deps.updater.quitAndInstall(true, true)
    return true
  }

  /** Call from app 'before-quit': a quit during a sale must not trigger an install. */
  onBeforeQuit(): void {
    if (this.deps.sales.isInProgress()) this.deps.updater.autoInstallOnAppQuit = false
  }

  // ---- state for the UI ----------------------------------------------------------------

  getStatus(): UpdateStatus {
    return this.status
  }

  setSettings(patch: Partial<UpdateSettings>): UpdateSettings {
    const next: UpdateSettings = { ...this.deps.store.get().settings }
    if (typeof patch.installAfterHours === 'boolean')
      next.installAfterHours = patch.installAfterHours
    if (typeof patch.getUpdatesEarly === 'boolean') next.getUpdatesEarly = patch.getUpdatesEarly
    this.deps.store.update({ settings: next })
    this.deps.updater.allowPrerelease = next.getUpdatesEarly
    return next
  }

  getOverview(): UpdateOverview {
    const d = this.deps.store.get()
    return {
      status: this.status,
      currentVersion: this.deps.currentVersion,
      channel: d.settings.getUpdatesEarly ? 'early' : 'stable',
      lastCheckAt: d.lastCheckAt,
      lastCheckResult: d.lastCheckResult,
      lastError: d.lastError,
      saleInProgress: this.deps.sales.isInProgress(),
      updatesAvailableInThisBuild: this.deps.enabled,
      settings: d.settings
    }
  }

  private setStatus(next: UpdateStatus): void {
    this.status = next
    this.deps.onStatus(next)
  }
}
