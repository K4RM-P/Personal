/** The demo is always licensed and never contacts the portal. */
import { ipcMain } from 'electron'
import { saleTracker } from '../../main/license/saleTracker'
import { IPC } from '../../shared/channels'
import type {
  LicenseActivateResult,
  LicenseCheckResult,
  LicenseStatusDto
} from '../../shared/types'
import { demoUi } from '../ui/demoUi'

const status: LicenseStatusDto = {
  state: 'active',
  reason: 'demo',
  daysLeft: null,
  graceEndsAt: null,
  offline: false,
  banner: 'none',
  hasKey: false,
  keyLast4: null,
  deviceId: 'demo',
  lastCheckedAt: null,
  lastSuccessfulCheckAt: null,
  lastCheckError: null,
  portalUrl: 'https://vantis-portal.vercel.app',
  portalUrlOverride: null,
  checking: false
}

export function registerLicenseHandlers(): void {
  ipcMain.handle(IPC.LICENSE_GET_STATUS, () => status)
  ipcMain.handle(IPC.LICENSE_ACTIVATE, (): LicenseActivateResult => ({
    ok: false,
    error: 'Demo: no license key is needed here. Keys work in the installed app.',
    status
  }))
  ipcMain.handle(IPC.LICENSE_CHECK_NOW, (): LicenseCheckResult => {
    demoUi.toast('Demo: licensing is turned off here.')
    return { status, deferred: false }
  })
  ipcMain.handle(IPC.LICENSE_SET_PORTAL_URL, () => status)
  ipcMain.handle(IPC.SALE_SET_IN_PROGRESS, (_e, inProgress: boolean): void => {
    if (inProgress) saleTracker.begin()
    else saleTracker.end()
  })
}
