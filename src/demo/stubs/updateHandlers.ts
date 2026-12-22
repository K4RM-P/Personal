/** The demo is a web page, so there is never an update to install. */
import { ipcMain } from 'electron'
import { requireManager } from '../../main/auth/session'
import { IPC } from '../../shared/channels'
import type { UpdateOverview, UpdateSettings } from '../../shared/types'
import { demoUi } from '../ui/demoUi'

export function registerUpdateHandlers(): void {
  let settings: UpdateSettings = { installAfterHours: true, getUpdatesEarly: false }
  let lastCheckAt: string | null = null

  const overview = (): UpdateOverview => ({
    status: { state: 'idle' },
    currentVersion: __DEMO_VERSION__,
    channel: 'stable',
    lastCheckAt,
    lastCheckResult: lastCheckAt ? 'up_to_date' : null,
    lastError: null,
    saleInProgress: false,
    updatesAvailableInThisBuild: true,
    settings
  })

  ipcMain.handle(IPC.APP_GET_VERSION, () => __DEMO_VERSION__)
  ipcMain.handle(IPC.UPDATE_GET_STATUS, () => overview().status)
  ipcMain.handle(IPC.UPDATE_GET_OVERVIEW, overview)
  ipcMain.handle(IPC.UPDATE_CHECK_NOW, () => {
    requireManager()
    lastCheckAt = new Date().toISOString()
    demoUi.toast('Demo: updates install in the background in the real app.')
    return overview()
  })
  ipcMain.handle(IPC.UPDATE_INSTALL_NOW, () => ({
    ok: false,
    reason: 'disabled'
  }))
  ipcMain.handle(IPC.UPDATE_SET_SETTINGS, (_e, patch: Partial<UpdateSettings>) => {
    settings = { ...settings, ...patch }
    return settings
  })
  ipcMain.handle(IPC.UPDATE_TAKE_TOAST, () => null)
}
