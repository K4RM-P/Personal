import { ipcMain, BrowserWindow } from 'electron'
import { IPC } from '../../shared/channels'
import type {
  LicenseActivateResult,
  LicenseCheckResult,
  LicenseStatusDto
} from '../../shared/types'
import type { PrismaClient } from '@prisma/client'
import { requireManager } from '../auth/session'
import { requireManagerOrFreshSetup } from '../setup/setupState'
import { getLicenseService, assertLicenseAllows } from '../license/licenseRuntime'
import { saleTracker } from '../license/saleTracker'

/** Pushes a status to every open window (main window + any other). */
export function broadcastLicenseStatus(status: LicenseStatusDto): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.LICENSE_STATUS_CHANGED, status)
  }
}

function svc(): NonNullable<ReturnType<typeof getLicenseService>> {
  const s = getLicenseService()
  if (!s) throw new Error('Licensing is not available yet. Please try again in a moment.')
  return s
}

export function registerLicenseHandlers(db: PrismaClient): void {
  // Read-only and safe for every role in every license state.
  ipcMain.handle(IPC.LICENSE_GET_STATUS, (): LicenseStatusDto => svc().getStatus())

  ipcMain.handle(IPC.LICENSE_ACTIVATE, async (_e, key: string): Promise<LicenseActivateResult> => {
    await requireManagerOrFreshSetup(db)
    return svc().activate(String(key ?? ''))
  })

  ipcMain.handle(IPC.LICENSE_CHECK_NOW, (): Promise<LicenseCheckResult> => {
    requireManager()
    return svc().checkNow()
  })

  ipcMain.handle(IPC.LICENSE_SET_PORTAL_URL, (_e, url: string) => {
    requireManager()
    return svc().setPortalUrlOverride(String(url ?? ''))
  })

  // Renderer marks a sale as started/finished. Starting a NEW sale is the one place the
  // restriction bites; an already-running sale keeps going (idempotent heartbeat).
  ipcMain.handle(IPC.SALE_SET_IN_PROGRESS, (_e, inProgress: boolean): void => {
    if (inProgress) {
      assertLicenseAllows('sale.begin')
      saleTracker.begin()
    } else {
      saleTracker.end()
    }
  })
}
