import type { PrismaClient } from '@prisma/client'
import { mkdtempSync, readdirSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { DriveBackupEntry, DriveBackupStatus, RestoreBackupResult } from '../../shared/types'
import type { Session } from '../auth/session'
import {
  clearDriveBackupConnection,
  getDriveBackupSettings,
  getDriveBackupState,
  resetDriveBackupState,
  saveDriveBackupAutoSettings,
  saveDriveBackupConnection,
  saveDriveBackupLastGoodAt,
  updateDriveBackupState,
  type DriveBackupSettings,
  type DriveBackupState
} from '../db/queries/settingsQueries'
import type { SaleTracker } from '../license/saleTracker'
import { log } from '../logging/logger'
import { decryptSecret, encryptSecret } from '../payment/credentialStore'
import { performBackup, restoreBackup, type BackupEnv } from './backupService'
import { DriveClient, type DriveClientOptions } from './driveClient'
import { signInToGoogle, type SignInOptions } from './googleAuth'
import {
  DRIVE_NOT_AVAILABLE_MESSAGE,
  GoogleError,
  REVOKED_MESSAGE,
  getGoogleCredentials
} from './googleConfig'
import {
  deleteExpiredBackups,
  downloadBackup,
  listDriveBackups,
  openBackupFolder,
  uploadBackup
} from './googleDrive'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
export const DRIVE_RETENTION_DAYS = 30
const FIRST_CHECK_MS = 2 * MINUTE
const CHECK_EVERY_MS = 5 * MINUTE
const SALE_CHECK_MS = 2000
const FIRST_RETRY_MS = 15 * MINUTE
const MAX_RETRY_MS = 6 * HOUR
const WARN_AFTER_MS = 48 * HOUR
/** After opening Vantis, give an overdue backup this long to run before warning about it. */
const STARTUP_GRACE_MS = 30 * MINUTE
/** Several people log out in a day: skip the logout backup when there is a fresh one. */
const LOGOUT_MIN_GAP_MS = HOUR
const SCRATCH_PREFIX = 'pharmacy-pos-drive-'

const PRACTICE_PAUSED = 'Paused while Practice mode is on.'

/** 15 minutes, 30, 1 hour, 2, 4, then every 6 hours. */
export function retryDelayMs(failures: number): number {
  return Math.min(FIRST_RETRY_MS * 2 ** Math.max(0, failures - 1), MAX_RETRY_MS)
}

export interface DriveBackupDeps {
  db: PrismaClient
  env: () => BackupEnv
  sales: Pick<SaleTracker, 'isInProgress'>
  isPractice: () => boolean
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Tests point these at a fake Google. */
  google?: Pick<DriveClientOptions, 'credentials' | 'endpoints' | 'chunkTimeoutMs'>
}

/**
 * Everything the app does with Google Drive backup. One backup or restore runs at a time. Work
 * waits while a sale is open, and nothing is uploaded in Practice mode.
 */
export class DriveBackup {
  private job: 'backup' | 'restore' | null = null
  private progress = ''
  private waitingForSale = false
  private stopRequested = false
  private signIn: AbortController | null = null
  private started = false
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly openedAt: number

  constructor(private readonly deps: DriveBackupDeps) {
    this.now = deps.now ?? Date.now
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    this.openedAt = this.now()
  }

  // ---- schedule ------------------------------------------------------------------------

  start(): void {
    if (this.started) return
    this.started = true
    this.removeOldScratchFolders()
    setTimeout(() => void this.tick(), FIRST_CHECK_MS).unref()
    setInterval(() => void this.tick(), CHECK_EVERY_MS).unref()
  }

  /** Runs a backup if one is due. Never throws. */
  async tick(): Promise<void> {
    await this.runInBackground(({ settings, state }) => this.now() >= this.nextRun(settings, state))
  }

  /** Called when someone logs out. Returns at once; the backup carries on by itself. */
  async onLogout(): Promise<void> {
    await this.runInBackground(({ settings, state }) => {
      if (state.failures > 0) return this.now() >= this.nextRun(settings, state)
      const last = Date.parse(settings.lastBackupAt) || 0
      return Math.abs(this.now() - last) >= LOGOUT_MIN_GAP_MS
    })
  }

  private async runInBackground(
    isDue: (saved: { settings: DriveBackupSettings; state: DriveBackupState }) => boolean
  ): Promise<void> {
    const { db } = this.deps
    try {
      if (this.job || !this.available() || this.deps.isPractice()) return
      if (this.deps.sales.isInProgress()) return
      const settings = await getDriveBackupSettings(db)
      if (!settings.enabled || !settings.connected) return
      const state = await getDriveBackupState(db)
      if (!state.watchingSince)
        await updateDriveBackupState(db, { watchingSince: new Date(this.now()).toISOString() })
      if (state.needsReconnect || !isDue({ settings, state })) return
      const manager = await db.user.findFirst({
        where: { role: 'MANAGER' },
        orderBy: { id: 'asc' }
      })
      if (manager) await this.backUp(manager.id, 'automatic')
    } catch {
      // Already logged and saved for the Settings screen by backUp().
    }
  }

  private nextRun(settings: DriveBackupSettings, state: DriveBackupState): number {
    const now = this.now()
    if (state.failures > 0) {
      const retryAt = Date.parse(state.retryAt) || 0
      // A time further off than the longest wait means the computer's clock was changed.
      return retryAt > now + MAX_RETRY_MS ? now : retryAt
    }
    const last = Date.parse(settings.lastBackupAt) || 0
    return !last || last > now + HOUR ? now : last + settings.intervalHours * HOUR
  }

  // ---- backup --------------------------------------------------------------------------

  async backUp(userId: number, source: 'automatic' | 'manual'): Promise<{ fileCount: number }> {
    const { db } = this.deps
    if (this.deps.isPractice())
      throw new GoogleError('cancelled', 'Backups to Google Drive are off in Practice mode.')
    this.begin('backup', 'Connecting to Google')
    let scratch = ''
    try {
      const drive = await this.openDrive(true)
      const startedAt = new Date(this.now()).toISOString()
      // First, so a lost connection or removed access is found before any heavy work.
      const rootId = await openBackupFolder(drive)

      this.progress = 'Preparing the backup'
      scratch = mkdtempSync(join(tmpdir(), SCRATCH_PREFIX))
      const local = await performBackup(
        db,
        { drivePath: scratch, driveName: 'Google Drive', initiatedByUserId: userId },
        this.deps.env(),
        { temporary: true, beforeStep: () => this.gate(true) }
      )
      this.progress = 'Uploading: 0%'
      const { fileCount } = await uploadBackup(drive, rootId, local.backupDir, (percent) => {
        this.progress = percent >= 100 ? 'Checking the upload' : `Uploading: ${percent}%`
      })

      // The upload is checked, so this is a good backup whatever happens to the old ones below.
      await saveDriveBackupLastGoodAt(db, startedAt)
      await updateDriveBackupState(db, {
        failures: 0,
        lastError: '',
        lastErrorAt: '',
        retryAt: '',
        needsReconnect: false
      })
      log('BACKUP_RUN', { source: `drive-${source}`, fileCount })
      await this.cleanUp(drive)
      return { fileCount }
    } catch (error) {
      throw await this.recordFailure(error, source)
    } finally {
      this.end(scratch)
    }
  }

  private async cleanUp(drive: DriveClient): Promise<void> {
    let cleanupError = ''
    try {
      await deleteExpiredBackups(drive, DRIVE_RETENTION_DAYS, this.now())
    } catch (error) {
      cleanupError =
        'Some backups over 30 days old could not be deleted. Vantis will try again after the next backup.'
      log('ERROR', { source: 'drive-cleanup', message: String(error) })
    }
    await updateDriveBackupState(this.deps.db, { cleanupError }).catch(() => undefined)
  }

  /** Saves a failure for the Settings screen and returns the error to show. */
  private async recordFailure(error: unknown, source: string): Promise<GoogleError> {
    const shown =
      error instanceof GoogleError
        ? error
        : new GoogleError(
            'other',
            (error as NodeJS.ErrnoException)?.code === 'ENOSPC'
              ? 'This computer is out of disk space, so the backup could not be prepared.'
              : 'The backup could not be prepared on this computer. Vantis will try again.'
          )
    if (shown.kind === 'cancelled') return shown
    log('BACKUP_FAILED', {
      source: `drive-${source}`,
      kind: shown.kind,
      message: error instanceof Error ? error.message : String(error)
    })
    try {
      const failures = (await getDriveBackupState(this.deps.db)).failures + 1
      await updateDriveBackupState(this.deps.db, {
        failures,
        lastError: shown.message,
        lastErrorAt: new Date(this.now()).toISOString(),
        retryAt: new Date(this.now() + retryDelayMs(failures)).toISOString(),
        ...(shown.kind === 'revoked' && { needsReconnect: true })
      })
    } catch {
      // The original error matters more than failing to save it.
    }
    return shown
  }

  // ---- restore -------------------------------------------------------------------------

  async listBackups(): Promise<DriveBackupEntry[]> {
    try {
      return await listDriveBackups(await this.openDrive(false))
    } catch (error) {
      throw await this.noteRevoked(error)
    }
  }

  /**
   * Downloads and checks a Drive backup, then stages it through the same safe restore as a USB
   * backup: the swap happens on restart and keeps a copy of the current database.
   */
  async restore(backupId: string, requireManager: () => Session): Promise<RestoreBackupResult> {
    requireManager()
    this.assertNoSale()
    this.begin('restore', 'Downloading: 0%')
    let scratch = ''
    try {
      const drive = await this.openDrive(false)
      scratch = mkdtempSync(join(tmpdir(), SCRATCH_PREFIX))
      const backupDir = await downloadBackup(drive, backupId, scratch, (percent) => {
        this.progress = percent >= 100 ? 'Checking the backup' : `Downloading: ${percent}%`
      })
      // A long download leaves time for a logout or a new sale, so check both again.
      const { role } = requireManager()
      this.assertNoSale()
      const result = await restoreBackup(
        { backupDir, dbFilePath: this.deps.env().dbFilePath },
        role
      )
      log('RESTORE_STAGED', { source: 'drive' })
      return result
    } catch (error) {
      throw await this.noteRevoked(error)
    } finally {
      this.end(scratch)
    }
  }

  private assertNoSale(): void {
    if (this.deps.sales.isInProgress())
      throw new Error('Finish or cancel the current sale before restoring a backup.')
  }

  private async noteRevoked(error: unknown): Promise<unknown> {
    if (error instanceof GoogleError && error.kind === 'revoked')
      return this.recordFailure(error, 'restore')
    return error
  }

  // ---- connection ----------------------------------------------------------------------

  async connect(openExternal: SignInOptions['openExternal']): Promise<void> {
    const { db, google } = this.deps
    this.signIn?.abort()
    const attempt = new AbortController()
    this.signIn = attempt
    try {
      const { refreshToken, email } = await signInToGoogle({
        openExternal,
        signal: attempt.signal,
        credentials: google?.credentials,
        endpoints: google?.endpoints
      })
      const encrypted = encryptSecret(refreshToken)
      const before = await getDriveBackupSettings(db)
      this.stopRunningBackup()
      await saveDriveBackupConnection(db, email, encrypted)
      await resetDriveBackupState(db)
      await updateDriveBackupState(db, { watchingSince: new Date(this.now()).toISOString() })
      if (!before.connected) await saveDriveBackupAutoSettings(db, true, before.intervalHours)
      // Another account has none of our backups yet, so the next one is due now.
      if (before.accountEmail !== email) await saveDriveBackupLastGoodAt(db, '')
    } finally {
      if (this.signIn === attempt) this.signIn = null
    }
    void this.tick()
  }

  cancelConnect(): void {
    this.signIn?.abort()
  }

  async disconnect(): Promise<void> {
    // Google's "revoke" would also cut off other computers using this account, so only forget it.
    this.cancelConnect()
    this.stopRunningBackup()
    await clearDriveBackupConnection(this.deps.db)
    await resetDriveBackupState(this.deps.db)
  }

  async saveSettings(enabled: boolean, intervalHours: number): Promise<void> {
    const { db } = this.deps
    if (![6, 12, 24, 48].includes(intervalHours)) throw new Error('Pick a time from the list.')
    const before = await getDriveBackupSettings(db)
    if (enabled && !before.connected)
      throw new Error('Connect a Google account before turning on automatic backups.')
    await saveDriveBackupAutoSettings(db, enabled, intervalHours)
    if (enabled && !before.enabled)
      await updateDriveBackupState(db, { watchingSince: new Date(this.now()).toISOString() })
  }

  // ---- status --------------------------------------------------------------------------

  async status(): Promise<DriveBackupStatus> {
    const settings = await getDriveBackupSettings(this.deps.db)
    const state = await getDriveBackupState(this.deps.db)
    const available = this.available()
    const practice = this.deps.isPractice()
    const automatic = settings.connected && settings.enabled
    const scheduled = automatic && available && !practice && !state.needsReconnect
    return {
      available,
      connected: settings.connected,
      accountEmail: settings.accountEmail,
      enabled: settings.enabled,
      intervalHours: settings.intervalHours,
      lastBackupAt: settings.lastBackupAt,
      lastError: state.lastError,
      lastErrorAt: state.lastErrorAt,
      nextRunAt: scheduled ? new Date(this.nextRun(settings, state)).toISOString() : '',
      needsReconnect: state.needsReconnect,
      running: this.job !== null,
      progress: this.waitingForSale ? 'Waiting for the current sale to finish' : this.progress,
      paused: automatic && practice ? PRACTICE_PAUSED : '',
      cleanupWarning: state.cleanupError,
      warning: automatic && !practice ? this.warning(settings, state, available) : ''
    }
  }

  private warning(
    settings: DriveBackupSettings,
    state: DriveBackupState,
    available: boolean
  ): string {
    if (state.needsReconnect) return `Google Drive backups have stopped. ${REVOKED_MESSAGE}`
    if (!available) return `Google Drive backups are not running. ${DRIVE_NOT_AVAILABLE_MESSAGE}.`
    const since = Math.max(
      Date.parse(settings.lastBackupAt) || 0,
      Date.parse(state.watchingSince) || 0
    )
    // With a 48-hour schedule the next backup only starts at 2 days, so give it time to finish.
    const limit = settings.intervalHours >= 48 ? WARN_AFTER_MS + 3 * HOUR : WARN_AFTER_MS
    if (!since || this.now() - since <= limit) return ''
    if (state.failures === 0 && this.now() - this.openedAt < STARTUP_GRACE_MS) return ''
    return `There has been no good Google Drive backup for more than 2 days. ${state.lastError}`.trim()
  }

  // ---- helpers -------------------------------------------------------------------------

  private available(): boolean {
    const injected = this.deps.google?.credentials
    return !!(injected === undefined ? getGoogleCredentials() : injected)
  }

  private begin(job: 'backup' | 'restore', progress: string): void {
    if (this.job)
      throw new GoogleError(
        'cancelled',
        `A Google Drive ${this.job} is already running. Please wait for it to finish.`
      )
    this.job = job
    this.progress = progress
    this.stopRequested = false
  }

  private end(scratch: string): void {
    if (scratch) {
      try {
        rmSync(scratch, { recursive: true, force: true })
      } catch {
        // Removed the next time Vantis opens (see removeOldScratchFolders).
      }
    }
    this.job = null
    this.progress = ''
    this.waitingForSale = false
  }

  private stopRunningBackup(): void {
    if (this.job === 'backup') this.stopRequested = true
  }

  /** Waits while a sale is open. Stops an upload if Practice mode was turned on. */
  private async gate(uploading: boolean): Promise<void> {
    for (;;) {
      if (uploading && (this.stopRequested || this.deps.isPractice()))
        throw new GoogleError('cancelled', 'The Google Drive backup was stopped.')
      this.waitingForSale = this.deps.sales.isInProgress()
      if (!this.waitingForSale) return
      await this.sleep(SALE_CHECK_MS)
    }
  }

  private async openDrive(uploading: boolean): Promise<DriveClient> {
    if (!this.available()) throw new GoogleError('unavailable', DRIVE_NOT_AVAILABLE_MESSAGE)
    const settings = await getDriveBackupSettings(this.deps.db)
    if (!settings.connected) throw new GoogleError('cancelled', 'Connect Google Drive first.')
    let refreshToken: string
    try {
      refreshToken = decryptSecret(settings.refreshTokenEnc)
    } catch {
      // The saved access only opens on the computer and Windows account that made it.
      throw new GoogleError('revoked', REVOKED_MESSAGE)
    }
    return new DriveClient({
      ...this.deps.google,
      refreshToken,
      sleep: this.sleep,
      gate: () => this.gate(uploading)
    })
  }

  /** A crash can leave a temporary copy of the pharmacy's data behind. */
  private removeOldScratchFolders(): void {
    try {
      for (const name of readdirSync(tmpdir())) {
        if (!name.startsWith(SCRATCH_PREFIX)) continue
        const path = join(tmpdir(), name)
        if (Date.now() - statSync(path).mtimeMs > 12 * HOUR)
          rmSync(path, { recursive: true, force: true })
      }
    } catch {
      // Best effort.
    }
  }
}
