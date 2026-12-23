import { app, dialog, ipcMain, shell } from 'electron'
import { PrismaClient } from '@prisma/client'
import { hostname } from 'os'
import { basename, join } from 'path'
import { IPC } from '../../shared/channels'
import { getExternalDrives } from '../backup/drives'
import {
  performBackup,
  getLastBackupLog,
  listRestorableBackups,
  restoreBackup,
  type BackupEnv
} from '../backup/backupService'
import { resolveDbFilePath } from '../backup/dbPath'
import { DailyBackup } from '../backup/dailyBackupScheduler'
import { DriveBackup } from '../backup/driveBackupScheduler'
import {
  getBackupPromptOnLogout,
  saveBackupPromptOnLogout,
  getBackupDestination,
  saveBackupDestination
} from '../db/queries/settingsQueries'
import type { DailyBackupStatus, DriveBackupStatus } from '../../shared/types'
import { getSession, requireManager } from '../auth/session'
import { saleTracker } from '../license/saleTracker'
import { isPracticeMode } from '../practice/practice'
import { log } from '../logging/logger'

export function buildBackupEnv(): BackupEnv {
  return {
    dbFilePath: resolveDbFilePath(),
    posVersion: app.getVersion(),
    migrationsDir: join(app.getAppPath(), 'prisma', 'migrations'),
    hostname: hostname()
  }
}

/** Wraps a handler so a thrown error surfaces as a clean message, not an unhandled rejection. */
function guard<A extends unknown[], R>(
  label: string,
  fn: (...args: A) => Promise<R>
): (...args: A) => Promise<R> {
  return async (...args: A) => {
    try {
      return await fn(...args)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`${label}: ${message}`)
    }
  }
}

/** Returns the automatic backup services so startup can start their schedules. */
export function registerBackupHandlers(
  db: PrismaClient,
  driveBackup = new DriveBackup({
    db,
    env: buildBackupEnv,
    sales: saleTracker,
    isPractice: isPracticeMode
  }),
  dailyBackup = new DailyBackup({
    db,
    env: buildBackupEnv,
    sales: saleTracker,
    isPractice: isPracticeMode
  })
): { driveBackup: DriveBackup; dailyBackup: DailyBackup } {
  ipcMain.handle(
    IPC.BACKUP_GET_EXTERNAL_DRIVES,
    guard('List external drives', async () => getExternalDrives())
  )

  ipcMain.handle(
    IPC.BACKUP_PICK_FOLDER,
    guard('Pick backup folder', async () => {
      const result = await dialog.showOpenDialog({
        title: 'Choose a backup destination',
        properties: ['openDirectory', 'createDirectory']
      })
      if (result.canceled || result.filePaths.length === 0) return null
      return result.filePaths[0]
    })
  )

  ipcMain.handle(
    IPC.BACKUP_RUN,
    guard(
      'Backup',
      async (
        _e: Electron.IpcMainInvokeEvent,
        args: { drivePath: string; driveName?: string; initiatedByUserId: number }
      ) => {
        const driveName = args.driveName ?? basename(args.drivePath) ?? args.drivePath
        try {
          const result = await performBackup(
            db,
            { drivePath: args.drivePath, driveName, initiatedByUserId: args.initiatedByUserId },
            buildBackupEnv()
          )
          log('BACKUP_RUN', { backupDir: result.backupDir, driveName })
          return result
        } catch (error) {
          log('BACKUP_FAILED', {
            driveName,
            message: error instanceof Error ? error.message : String(error)
          })
          throw error
        }
      }
    )
  )

  ipcMain.handle(
    IPC.BACKUP_GET_LAST,
    guard('Get last backup', async () => getLastBackupLog(db))
  )

  ipcMain.handle(
    IPC.BACKUP_OPEN_FOLDER,
    guard('Open backup folder', async (_e: Electron.IpcMainInvokeEvent, path: string) => {
      const error = await shell.openPath(path)
      if (error) throw new Error(error)
    })
  )

  ipcMain.handle(
    IPC.BACKUP_GET_PROMPT_ON_LOGOUT,
    guard('Get backup prompt setting', async () => getBackupPromptOnLogout(db))
  )

  ipcMain.handle(
    IPC.BACKUP_SAVE_PROMPT_ON_LOGOUT,
    guard(
      'Save backup prompt setting',
      async (_e: Electron.IpcMainInvokeEvent, enabled: boolean) => {
        await saveBackupPromptOnLogout(db, enabled)
      }
    )
  )

  ipcMain.handle(
    IPC.BACKUP_GET_DRIVE_PATH,
    guard('Get backup destination', async () => getBackupDestination(db))
  )

  ipcMain.handle(
    IPC.BACKUP_SAVE_DRIVE_PATH,
    guard(
      'Save backup destination',
      async (_e: Electron.IpcMainInvokeEvent, args: { drivePath: string; driveName: string }) => {
        await saveBackupDestination(db, args.drivePath, args.driveName)
        await dailyBackup.onDestinationChanged()
      }
    )
  )

  ipcMain.handle(
    IPC.BACKUP_LIST_RESTORABLE,
    guard('List restorable backups', async (_e: Electron.IpcMainInvokeEvent, drivePath: string) => {
      requireManager()
      return listRestorableBackups(drivePath)
    })
  )

  ipcMain.handle(
    IPC.BACKUP_RESTORE,
    guard(
      'Restore backup',
      async (_e: Electron.IpcMainInvokeEvent, args: { backupDir: string }) => {
        const session = requireManager()
        return restoreBackup(
          { backupDir: args.backupDir, dbFilePath: resolveDbFilePath() },
          session.role
        )
      }
    )
  )

  ipcMain.handle(
    IPC.BACKUP_RELAUNCH,
    guard('Restart application', async () => {
      requireManager()
      app.relaunch()
      app.exit(0)
    })
  )

  // Daily backup to the chosen drive. Errors are already written for people.
  ipcMain.handle(IPC.BACKUP_DAILY_GET_STATUS, () => dailyBackup.status())

  ipcMain.handle(
    IPC.BACKUP_DAILY_SAVE_SETTINGS,
    async (_e, args: { enabled: boolean; time: string }): Promise<DailyBackupStatus> => {
      requireManager()
      await dailyBackup.saveSettings(args.enabled === true, String(args.time))
      return dailyBackup.status()
    }
  )

  // Google Drive. Errors are already written for people, so they carry no label in front.
  ipcMain.handle(IPC.BACKUP_DRIVE_CONNECT, async (): Promise<DriveBackupStatus> => {
    requireManager()
    await driveBackup.connect((url) => shell.openExternal(url))
    return driveBackup.status()
  })

  ipcMain.handle(IPC.BACKUP_DRIVE_CANCEL_CONNECT, () => {
    requireManager()
    driveBackup.cancelConnect()
  })

  ipcMain.handle(IPC.BACKUP_DRIVE_DISCONNECT, async () => {
    requireManager()
    await driveBackup.disconnect()
  })

  ipcMain.handle(IPC.BACKUP_DRIVE_GET_STATUS, () => driveBackup.status())

  ipcMain.handle(
    IPC.BACKUP_DRIVE_SAVE_SETTINGS,
    async (_e, args: { enabled: boolean; intervalHours: number }): Promise<DriveBackupStatus> => {
      requireManager()
      await driveBackup.saveSettings(args.enabled === true, Number(args.intervalHours))
      return driveBackup.status()
    }
  )

  ipcMain.handle(IPC.BACKUP_DRIVE_RUN_NOW, async () => {
    const { userId } = requireManager()
    return driveBackup.backUp(userId, 'manual')
  })

  ipcMain.handle(IPC.BACKUP_DRIVE_ON_LOGOUT, () => {
    // Any signed-in person may log out. The upload never holds that up.
    if (getSession()) void driveBackup.onLogout()
  })

  ipcMain.handle(IPC.BACKUP_DRIVE_LIST, async () => {
    requireManager()
    return driveBackup.listBackups()
  })

  ipcMain.handle(IPC.BACKUP_DRIVE_RESTORE, async (_e, args: { backupId: string }) => {
    requireManager()
    return driveBackup.restore(String(args.backupId), requireManager)
  })

  return { driveBackup, dailyBackup }
}
