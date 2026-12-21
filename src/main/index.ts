import { app, shell, BrowserWindow, nativeImage, Menu, net } from 'electron'
import { autoUpdater } from 'electron-updater'
import { hostname } from 'os'
import { join } from 'path'
import { existsSync } from 'fs'
import http from 'http'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { getDb, closeDb } from './db/prisma'
import { listPendingMigrations, runPendingMigrations } from './db/migrate'
import { registerAllHandlers } from './ipc'
import { ensureSetupState } from './setup/setupState'
import { loadPracticeMode } from './practice/practice'
import { broadcastOrderingNotice } from './ipc/orderingHandlers'
import { initOrderingScheduler } from './ordering/scheduler'
import { setPackagedBuild } from './ordering/adapters/registry'
import { recoverUnknownOnStartup } from './payment/terminalService'
import { applyPendingRestoreIfStaged } from './backup/backupService'
import { resolveDbFilePath } from './backup/dbPath'
import { initDriveBackupScheduler } from './backup/driveBackupScheduler'
import { buildBackupEnv } from './ipc/backupHandlers'
import { initLogger, log } from './logging/logger'
import { UpdateService, type UpdaterLike } from './update/updateService'
import { UpdateStore } from './update/updateStore'
import { runStartupGuard } from './update/startupGuard'
import { registerUpdateHandlers } from './ipc/updateHandlers'
import { registerSupportHandlers } from './ipc/supportHandlers'
import { IPC as IPC_CHANNELS } from '../shared/channels'
import { initCustomerDisplayWindow, teardownCustomerDisplayWindow } from './customerDisplayWindow'
import { initReportEmailScheduler } from './reports/reportEmailScheduler'
import { initReportCsvExportScheduler } from './reports/reportCsvExportScheduler'
import {
  registerSlideMediaProtocolPrivileges,
  registerSlideMediaProtocolHandler
} from './customerDisplay/slideMediaStore'
import { join as joinPath } from 'path'
import { IPC } from '../shared/channels'
import type { PrismaClient } from '@prisma/client'
import type { UpdateStatus } from '../shared/types'
import { LicenseService, DEFAULT_PORTAL_URL } from './license/licenseService'
import { createSettingsLicenseStore, safeStorageCodec } from './license/licenseStore'
import { setLicenseService } from './license/licenseRuntime'
import { saleTracker } from './license/saleTracker'
import { getLicensePublicKey } from './license/public-key'
import { broadcastLicenseStatus } from './ipc/licenseHandlers'
import { describeOs } from './support/diagnostics'

// Must run before app.whenReady() — Electron requires privileged custom schemes
// to be declared at module load time.
registerSlideMediaProtocolPrivileges()

// .env (dev-only, gitignored) is the only thing that sets DATABASE_URL under normal
// circumstances, and it's intentionally excluded from the packaged app.
//
// `app.relaunch()` (used for staged backup restores) spawns a bare `electron` process
// outside electron-vite's dev orchestration, so `.env` never gets reinjected into
// `process.env` on the relaunched process — see the loadRenderer() comment below for the
// same gotcha. That means `process.env.DATABASE_URL` can legitimately be unset here even
// in dev, right after a relaunch. Falling back to the packaged-style userData path in
// that case would silently connect to a brand-new, unmigrated database instead of the
// real `prisma/dev.db` — so the dev fallback below must match what `.env` normally provides.
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = is.dev
    ? `file:${joinPath(app.getAppPath(), 'prisma', 'dev.db')}`
    : `file:${joinPath(app.getPath('userData'), 'pharmapos.db')}`
}

/**
 * Checks that the electron-vite dev server is actually reachable before pointing the
 * window at it. Necessary because `app.relaunch()` (used after a staged restore) spawns
 * a fresh `electron .` process outside electron-vite's dev orchestration — that process
 * still inherits `ELECTRON_RENDERER_URL` from the original session even after the dev
 * server behind it has been torn down, which otherwise leaves the window loading a dead
 * URL and showing a permanently blank screen.
 */
function isDevServerReachable(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 800 }, (res) => {
      res.resume()
      resolve(true)
    })
    req.on('timeout', () => {
      req.destroy()
      resolve(false)
    })
    req.on('error', () => resolve(false))
  })
}

async function loadRenderer(
  mainWindow: BrowserWindow,
  query?: Record<string, string>
): Promise<void> {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (is.dev && devUrl && (await isDevServerReachable(devUrl))) {
    await mainWindow.loadURL(devUrl)
    return
  }

  const builtIndex = join(__dirname, '../renderer/index.html')
  if (existsSync(builtIndex)) {
    await mainWindow.loadFile(builtIndex, query ? { query } : undefined)
    return
  }

  // Neither the dev server nor a built renderer is available (e.g. relaunched after a
  // restore while only `electron-vite dev` was running) — show a clear message instead
  // of a silent blank window that looks like the restore wiped the data.
  await mainWindow.loadURL(
    'data:text/html,' +
      encodeURIComponent(
        `<body style="font-family:sans-serif;padding:2rem">
          <h2>App restarted, but the dev server isn't running</h2>
          <p>The database restore/backup completed successfully. This window can't reach the
          Vite dev server (it stops when the app restarts during <code>npm run dev</code>).</p>
          <p>Close this window and run <code>npm run dev</code> again to continue.</p>
        </body>`
      )
  )
}

/** Standard menu plus Help -> Report a problem (works for every role in every license state). */
function installApplicationMenu(): void {
  const isMac = process.platform === 'darwin'
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        {
          label: 'Report a problem…',
          click: (): void => {
            for (const win of BrowserWindow.getAllWindows()) {
              if (!win.isDestroyed()) win.webContents.send(IPC.SUPPORT_OPEN_REQUESTED)
            }
          }
        }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function createWindow(query?: Record<string, string>): BrowserWindow {
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 1100,
    height: 750,
    show: false,
    autoHideMenuBar: true,
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  void loadRenderer(mainWindow, query)
  return mainWindow
}

function startLicenseService(db: PrismaClient): void {
  // Licensing: opens on cached status; checks run in the background (never during a sale).
  const licenseService = new LicenseService({
    store: createSettingsLicenseStore(db),
    codec: safeStorageCodec,
    fetchFn: (url, init) => net.fetch(url, init as RequestInit) as never,
    now: () => new Date(),
    publicKeyBase64: getLicensePublicKey(),
    defaultPortalUrl:
      (import.meta.env.MAIN_VITE_PORTAL_URL as string | undefined)?.trim() || DEFAULT_PORTAL_URL,
    appInfo: () => ({ version: app.getVersion(), deviceName: hostname(), os: describeOs() }),
    saleTracker,
    onStatusChanged: broadcastLicenseStatus
  })
  setLicenseService(licenseService)
  void licenseService.init()
}

let windowForUpdates: BrowserWindow | null = null

function broadcastUpdateStatus(status: UpdateStatus): void {
  if (windowForUpdates && !windowForUpdates.isDestroyed()) {
    windowForUpdates.webContents.send(IPC_CHANNELS.UPDATE_STATUS_CHANGED, status)
  }
}

function createUpdateService(store: UpdateStore): UpdateService {
  const updater = autoUpdater as unknown as UpdaterLike
  // Test-only feed: baked in at build time ONLY when MAIN_VITE_E2E_UPDATE_URL is set while
  // building an end-to-end test installer. Release builds never set it, so the bundler
  // drops this block (CI greps the bundle for the marker to prove it).
  const e2eFeed = import.meta.env.MAIN_VITE_E2E_UPDATE_URL as string | undefined
  if (e2eFeed) {
    log('UPDATE', { source: 'e2e-update-feed', message: `TEST FEED ${e2eFeed}` })
    autoUpdater.setFeedURL({ provider: 'generic', url: e2eFeed })
  }
  const service = new UpdateService({
    updater,
    store,
    sales: saleTracker,
    currentVersion: app.getVersion(),
    enabled: !is.dev,
    onStatus: broadcastUpdateStatus,
    log: (details) => log('UPDATE', details)
  })
  app.on('before-quit', () => service.onBeforeQuit())
  return service
}

app.whenReady().then(async () => {
  electronApp.setAppUserModelId('com.pharmacy.pos')
  registerSlideMediaProtocolHandler()

  // BrowserWindow's `icon` option is a no-op on macOS (window icons aren't a thing there) —
  // only the Dock icon is visible, and in dev that defaults to Electron's own atom icon
  // since there's no packaged .app bundle to source it from. Packaged builds get the right
  // icon automatically from build/icon.icns via electron-builder, so this only matters here.
  if (process.platform === 'darwin' && is.dev) {
    app.dock?.setIcon(nativeImage.createFromPath(icon))
  }

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  initLogger(join(app.getPath('userData'), 'logs'))

  const restore = applyPendingRestoreIfStaged(resolveDbFilePath())
  if (restore.applied) log('RESTORE_STAGED', { dbFilePath: resolveDbFilePath() })

  const db = getDb()
  const updateStore = new UpdateStore(join(app.getPath('userData'), 'update-state.json'))

  // Before the app is usable: back up the DB when the version changed, run migrations, and
  // restore the backup if a migration fails (see update/startupGuard.ts). Dev builds keep
  // their old behaviour (schema managed with the Prisma CLI).
  const guard = is.dev
    ? ({ ok: true } as const)
    : await runStartupGuard({
        currentVersion: app.getVersion(),
        dbPath: resolveDbFilePath(),
        backupDir: join(app.getPath('userData'), 'pre-update-backups'),
        store: updateStore,
        countPendingMigrations: async () => (await listPendingMigrations(db)).length,
        runMigrations: () => runPendingMigrations(db),
        closeDb,
        log: (details) => log(details.event === 'migration-failed' ? 'ERROR' : 'UPDATE', details)
      })

  const updateService = createUpdateService(updateStore)

  if (!guard.ok) {
    // Never start the normal app on a half-migrated database. The DB has been put back to
    // its pre-update state (or left untouched); show a safe screen with Report a problem,
    // and keep the updater running so a fixed release can still arrive.
    log('ERROR', { source: 'startupGuard', message: guard.error, restored: guard.restored })
    await closeDb()
    const safeDb = getDb()
    registerSupportHandlers(safeDb)
    registerUpdateHandlers(updateService, updateStore)
    startLicenseService(safeDb)
    installApplicationMenu()
    const failedWindow = createWindow({ updateFailed: '1', restored: guard.restored ? '1' : '0' })
    windowForUpdates = failedWindow
    updateService.start()
    return
  }

  setPackagedBuild(app.isPackaged)
  // Before any window: decide (once) whether this is a brand-new install, and restore Practice mode.
  await ensureSetupState(db)
  await loadPracticeMode(db)
  registerAllHandlers(db)
  registerUpdateHandlers(updateService, updateStore)

  process.on('uncaughtException', (error) => {
    log('ERROR', { message: error.message, stack: error.stack, source: 'uncaughtException' })
  })
  process.on('unhandledRejection', (reason) => {
    log('ERROR', {
      message: reason instanceof Error ? reason.message : String(reason),
      source: 'unhandledRejection'
    })
  })

  startLicenseService(db)

  // Resolve any card payment left PENDING/UNKNOWN by a crash or restart, by asking the provider.
  // New card payments on this register stay blocked until each is resolved (see PaymentEngine.charge).
  void recoverUnknownOnStartup(db).catch((e) => log('ERROR', { message: String(e), source: 'payment-recovery' }))

  installApplicationMenu()

  const mainWindow = createWindow()
  windowForUpdates = mainWindow

  // Second, customer-facing kiosk window (no-op when only one display is present).
  initCustomerDisplayWindow(db)
  // The kiosk window is a BrowserWindow too, so leaving it open would stop
  // 'window-all-closed' from ever firing when the cashier closes the POS window.
  mainWindow.on('closed', () => {
    teardownCustomerDisplayWindow()
  })

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) {
      // Keep status broadcasts pointed at whichever window is actually on screen.
      windowForUpdates = createWindow()
    }
  })

  // Background updater: checks 30 s after startup, then every 4 h; downloads quietly and
  // installs only when no sale is open (see update/updateService.ts).
  updateService.start()

  // Polls for a due scheduled report-digest email and sends it — see
  // main/reports/reportEmailScheduler.ts. Fire-and-forget, same lifecycle as
  // initAutoUpdater above (no explicit teardown; Electron just kills the timer on quit).
  initReportEmailScheduler(db)

  // Polls for a due scheduled Complete Products Sales Report CSV export — see
  // main/reports/reportCsvExportScheduler.ts. Same fire-and-forget lifecycle.
  initReportCsvExportScheduler(db)

  // Polls for a due scheduled Google Drive auto-backup — see
  // main/backup/driveBackupScheduler.ts. Same fire-and-forget lifecycle.
  initDriveBackupScheduler(db, buildBackupEnv())

  // Daily supplier-order suggestions (drafts only; auto-send is per supplier and OFF by default).
  // See main/ordering/scheduler.ts.
  initOrderingScheduler(db, broadcastOrderingNotice)
})

app.on('window-all-closed', () => {
  teardownCustomerDisplayWindow()
  closeDb().finally(() => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })
})
