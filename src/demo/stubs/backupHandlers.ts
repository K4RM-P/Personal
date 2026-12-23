/** Demo backups: the screens work, but no file is ever written. */
import { ipcMain } from 'electron'
import type { PrismaClient } from '@prisma/client'
import { requireManager } from '../../main/auth/session'
import {
  getBackupDestination,
  getBackupPromptOnLogout,
  getDailyBackupSettings,
  saveBackupDestination,
  saveBackupPromptOnLogout,
  saveDailyBackupSettings
} from '../../main/db/queries/settingsQueries'
import { IPC } from '../../shared/channels'
import type {
  BackupLogSummary,
  BackupRunResult,
  DailyBackupStatus,
  DriveBackupStatus,
  ExternalDrive
} from '../../shared/types'
import { demoUi } from '../ui/demoUi'

const DRIVE: ExternalDrive = {
  name: 'Demo USB drive',
  path: 'Demo USB drive',
  totalBytes: 64_000_000_000,
  freeBytes: 48_000_000_000
}
const DRIVE_STATUS: DriveBackupStatus = {
  available: true,
  connected: false,
  accountEmail: '',
  enabled: false,
  intervalHours: 24,
  lastBackupAt: '',
  lastError: '',
  lastErrorAt: '',
  nextRunAt: '',
  needsReconnect: false,
  running: false,
  progress: '',
  paused: '',
  cleanupWarning: '',
  warning: ''
}

function notInDemo(what: string): () => never {
  return () => {
    throw new Error(`Demo: ${what} works in the installed app.`)
  }
}

export function registerBackupHandlers(db: PrismaClient): void {
  let last: BackupLogSummary | null = null

  ipcMain.handle(IPC.BACKUP_GET_EXTERNAL_DRIVES, () => [DRIVE])
  ipcMain.handle(IPC.BACKUP_PICK_FOLDER, () => DRIVE.path)
  ipcMain.handle(IPC.BACKUP_RUN, (): BackupRunResult => {
    const createdAt = new Date().toISOString()
    last = {
      id: 1,
      timestamp: createdAt,
      backupPath: 'Demo only, no file was written',
      driveName: DRIVE.name,
      drivePath: DRIVE.path,
      backupSizeBytes: 0,
      status: 'SUCCESS',
      errorMessage: null
    }
    demoUi.toast('Demo: a backup would run now. No file was written.')
    return { backupDir: last.backupPath, files: [], createdAt }
  })
  ipcMain.handle(IPC.BACKUP_GET_LAST, () => last)
  ipcMain.handle(IPC.BACKUP_OPEN_FOLDER, notInDemo('opening the backup folder'))
  ipcMain.handle(IPC.BACKUP_GET_PROMPT_ON_LOGOUT, () => getBackupPromptOnLogout(db))
  ipcMain.handle(IPC.BACKUP_SAVE_PROMPT_ON_LOGOUT, (_e, enabled: boolean) =>
    saveBackupPromptOnLogout(db, enabled)
  )
  ipcMain.handle(IPC.BACKUP_GET_DRIVE_PATH, () => getBackupDestination(db))
  ipcMain.handle(
    IPC.BACKUP_SAVE_DRIVE_PATH,
    async (_e, args: { drivePath: string; driveName: string }) => {
      await saveBackupDestination(db, args.drivePath, args.driveName)
    }
  )
  // The switch and time are saved, but nothing in the demo ever runs a daily backup.
  const dailyStatus = async (): Promise<DailyBackupStatus> => {
    const { enabled, time } = await getDailyBackupSettings(db)
    const destination = await getBackupDestination(db)
    return {
      enabled,
      time,
      driveName: destination?.driveName ?? '',
      driveConnected: true,
      lastBackupAt: '',
      lastError: '',
      nextRunAt: '',
      running: false,
      paused: enabled ? 'The demo never writes backups. This works in the installed app.' : '',
      warning: ''
    }
  }
  ipcMain.handle(IPC.BACKUP_DAILY_GET_STATUS, dailyStatus)
  ipcMain.handle(
    IPC.BACKUP_DAILY_SAVE_SETTINGS,
    async (_e, args: { enabled: boolean; time: string }) => {
      requireManager()
      if (args.enabled && !(await getBackupDestination(db)))
        throw new Error('Choose a USB drive or folder for backups first.')
      await saveDailyBackupSettings(db, args.enabled, args.time)
      return dailyStatus()
    }
  )
  ipcMain.handle(IPC.BACKUP_LIST_RESTORABLE, () => {
    requireManager()
    return []
  })
  ipcMain.handle(IPC.BACKUP_RESTORE, notInDemo('restoring a backup'))
  ipcMain.handle(IPC.BACKUP_RELAUNCH, () => location.reload())
  ipcMain.handle(IPC.BACKUP_DRIVE_CONNECT, notInDemo('connecting Google Drive'))
  ipcMain.handle(IPC.BACKUP_DRIVE_DISCONNECT, () => undefined)
  ipcMain.handle(IPC.BACKUP_DRIVE_GET_STATUS, () => DRIVE_STATUS)
  ipcMain.handle(IPC.BACKUP_DRIVE_SAVE_SETTINGS, () => DRIVE_STATUS)
  ipcMain.handle(IPC.BACKUP_DRIVE_RUN_NOW, notInDemo('backing up to Google Drive'))
  ipcMain.handle(IPC.BACKUP_DRIVE_CANCEL_CONNECT, () => undefined)
  ipcMain.handle(IPC.BACKUP_DRIVE_ON_LOGOUT, () => undefined)
  ipcMain.handle(IPC.BACKUP_DRIVE_LIST, () => {
    requireManager()
    return []
  })
  ipcMain.handle(IPC.BACKUP_DRIVE_RESTORE, notInDemo('restoring from Google Drive'))
}
