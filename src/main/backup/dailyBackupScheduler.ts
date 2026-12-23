import type { PrismaClient } from '@prisma/client'
import { mkdtempSync, readdirSync, rmSync, statSync } from 'fs'
import { stat } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import type { DailyBackupStatus } from '../../shared/types'
import {
  getBackupDestination,
  getDailyBackupSettings,
  getDailyBackupState,
  saveDailyBackupSettings,
  updateDailyBackupState,
  type DailyBackupState
} from '../db/queries/settingsQueries'
import type { SaleTracker } from '../license/saleTracker'
import { log } from '../logging/logger'
import { performBackup, saveStagedBackup, type BackupEnv } from './backupService'

const MINUTE = 60 * 1000
const FIRST_CHECK_MS = 2 * MINUTE
const CHECK_EVERY_MS = MINUTE
const RETRY_MS = 30 * MINUTE
const SALE_CHECK_MS = 2000
const SCRATCH_PREFIX = 'pharmacy-pos-daily-'

class Stopped extends Error {}

export interface DailyBackupDeps {
  db: PrismaClient
  env: () => BackupEnv
  sales: Pick<SaleTracker, 'isInProgress'>
  isPractice: () => boolean
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/** The most recent time the clock showed `time` ("HH:MM", local), at or before `now`. */
function lastDue(time: string, now: number): Date {
  const [hours, minutes] = time.split(':').map(Number)
  const due = new Date(now)
  due.setHours(hours, minutes, 0, 0)
  if (due.getTime() > now) due.setDate(due.getDate() - 1)
  return due
}

const isReachable = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

/**
 * The daily backup to the USB drive or folder chosen in Settings. The backup is made on this
 * computer first and then copied, so a slow drive never holds up the register. Every step waits
 * while a sale is open. Nothing runs in Practice mode, and the demo never starts this.
 */
export class DailyBackup {
  private running = false
  private started = false
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>

  constructor(private readonly deps: DailyBackupDeps) {
    this.now = deps.now ?? Date.now
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.removeOldScratchFolders()
    setTimeout(() => void this.tick(), FIRST_CHECK_MS).unref()
    setInterval(() => void this.tick(), CHECK_EVERY_MS).unref()
  }

  /** Runs the backup if it is due, or overdue because the computer was off. Never throws. */
  async tick(): Promise<void> {
    const { db, sales, isPractice } = this.deps
    if (this.running || isPractice() || sales.isInProgress()) return
    this.running = true
    try {
      const { enabled, time } = await getDailyBackupSettings(db)
      const destination = await getBackupDestination(db)
      if (!enabled || !destination) return
      const state = await getDailyBackupState(db)
      if (!this.isDue(time, state)) return
      if (!(await isReachable(destination.drivePath))) return await this.noteMissing(state)
      const retryAt = Date.parse(state.retryAt) || 0
      // A time further off than one retry means the computer's clock was changed.
      if (retryAt > this.now() && retryAt <= this.now() + RETRY_MS) return
      const manager = await db.user.findFirst({
        where: { role: 'MANAGER' },
        orderBy: { id: 'asc' }
      })
      if (manager) await this.backUp(destination, manager.id)
    } catch (error) {
      log('ERROR', { source: 'daily-backup', message: String(error) })
    } finally {
      this.running = false
    }
  }

  private isDue(time: string, state: DailyBackupState): boolean {
    const due = lastDue(time, this.now()).getTime()
    const last = Date.parse(state.lastBackupAt) || 0
    // A last backup in the future means the clock was changed, so it proves nothing.
    const alreadyDone = last >= due && last <= this.now()
    return !alreadyDone && (Date.parse(state.watchingSince) || 0) <= due
  }

  private async backUp(
    destination: { drivePath: string; driveName: string },
    userId: number
  ): Promise<void> {
    const { db } = this.deps
    const startedAt = new Date(this.now()).toISOString()
    const gate = (): Promise<void> => this.gate()
    let scratch = ''
    try {
      scratch = mkdtempSync(join(tmpdir(), SCRATCH_PREFIX))
      const staged = await performBackup(
        db,
        { drivePath: scratch, driveName: destination.driveName, initiatedByUserId: userId },
        this.deps.env(),
        { temporary: true, beforeStep: gate }
      )
      const backupDir = await saveStagedBackup(
        db,
        staged,
        { ...destination, initiatedByUserId: userId },
        gate
      )
      await updateDailyBackupState(db, {
        lastBackupAt: startedAt,
        lastError: '',
        driveMissing: false,
        retryAt: ''
      })
      log('BACKUP_RUN', { source: 'daily', backupDir })
    } catch (error) {
      if (error instanceof Stopped) return
      const state = await getDailyBackupState(db)
      if (!(await isReachable(destination.drivePath))) return await this.noteMissing(state)
      log('BACKUP_FAILED', { source: 'daily', message: String(error) })
      const full = (error as NodeJS.ErrnoException)?.code === 'ENOSPC'
      await updateDailyBackupState(db, {
        driveMissing: false,
        lastError: full
          ? `There is not enough free space for the backup to "${destination.driveName}".`
          : `The backup could not be saved to "${destination.driveName}". Check that the drive works and is not write-protected.`,
        retryAt: new Date(this.now() + RETRY_MS).toISOString()
      })
    } finally {
      if (scratch) {
        try {
          rmSync(scratch, { recursive: true, force: true })
        } catch {
          // Removed the next time Vantis opens (see removeOldScratchFolders).
        }
      }
    }
  }

  private async noteMissing(state: DailyBackupState): Promise<void> {
    if (state.driveMissing) return
    log('BACKUP_FAILED', { source: 'daily', message: 'drive not found' })
    // No retry time: the backup runs within a minute of the drive coming back.
    await updateDailyBackupState(this.deps.db, { driveMissing: true, lastError: '', retryAt: '' })
  }

  /** Waits while a sale is open. Stops if Practice mode was turned on. */
  private async gate(): Promise<void> {
    for (;;) {
      if (this.deps.isPractice()) throw new Stopped()
      if (!this.deps.sales.isInProgress()) return
      await this.sleep(SALE_CHECK_MS)
    }
  }

  async saveSettings(enabled: boolean, time: string): Promise<void> {
    const { db } = this.deps
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Pick a time for the backup.')
    if (enabled && !(await getBackupDestination(db)))
      throw new Error('Choose a USB drive or folder for backups first.')
    const before = await getDailyBackupSettings(db)
    await saveDailyBackupSettings(db, enabled, time)
    if (enabled !== before.enabled || time !== before.time)
      await updateDailyBackupState(db, {
        watchingSince: new Date(this.now()).toISOString(),
        lastError: '',
        driveMissing: false,
        retryAt: ''
      })
  }

  /** Another drive was chosen, so problems with the old one no longer matter. */
  async onDestinationChanged(): Promise<void> {
    await updateDailyBackupState(this.deps.db, { lastError: '', driveMissing: false, retryAt: '' })
  }

  async status(): Promise<DailyBackupStatus> {
    const { db } = this.deps
    const { enabled, time } = await getDailyBackupSettings(db)
    const state = await getDailyBackupState(db)
    const destination = await getBackupDestination(db)
    const practice = this.deps.isPractice()
    const due = lastDue(time, this.now())
    const next = new Date(due)
    if (!this.isDue(time, state)) next.setDate(next.getDate() + 1)

    let warning = ''
    if (enabled && !practice && (state.driveMissing || state.lastError)) {
      const which =
        due.toDateString() === new Date(this.now()).toDateString()
          ? "Today's backup"
          : 'The last daily backup'
      warning = state.driveMissing
        ? `${which} did not run because "${destination?.driveName ?? ''}" was not found. Plug the drive in and Vantis will back up by itself.`
        : `${which} did not finish. ${state.lastError} Vantis will try again.`
    }
    return {
      enabled,
      time,
      driveName: destination?.driveName ?? '',
      driveConnected: !!destination && (await isReachable(destination.drivePath)),
      lastBackupAt: state.lastBackupAt,
      lastError: state.lastError,
      nextRunAt: enabled && !practice ? next.toISOString() : '',
      running: this.running,
      paused: enabled && practice ? 'Paused while Practice mode is on.' : '',
      warning
    }
  }

  /** A crash can leave a temporary copy of the pharmacy's data behind. */
  private removeOldScratchFolders(): void {
    try {
      for (const name of readdirSync(tmpdir())) {
        if (!name.startsWith(SCRATCH_PREFIX)) continue
        const path = join(tmpdir(), name)
        if (Date.now() - statSync(path).mtimeMs > 12 * 60 * MINUTE)
          rmSync(path, { recursive: true, force: true })
      }
    } catch {
      // Best effort.
    }
  }
}
