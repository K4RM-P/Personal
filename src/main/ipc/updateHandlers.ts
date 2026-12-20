import { app, ipcMain } from 'electron'
import { IPC } from '../../shared/channels'
import type { UpdateOverview, UpdateSettings, UpdatedToast, UpdateStatus } from '../../shared/types'
import { requireManager } from '../auth/session'
import type { InstallResult, UpdateService } from '../update/updateService'
import type { UpdateStore } from '../update/updateStore'

/**
 * Update IPC. Everything except the plain version string is Manager-only and enforced here
 * in the main process (the renderer hiding the UI is not the security boundary).
 */
export function registerUpdateHandlers(service: UpdateService, store: UpdateStore): void {
  // Footer / About: every role may read the version number.
  ipcMain.handle(IPC.APP_GET_VERSION, (): string => app.getVersion())

  ipcMain.handle(IPC.UPDATE_GET_STATUS, (): UpdateStatus => {
    requireManager()
    return service.getStatus()
  })
  ipcMain.handle(IPC.UPDATE_GET_OVERVIEW, (): UpdateOverview => {
    requireManager()
    return service.getOverview()
  })
  ipcMain.handle(IPC.UPDATE_CHECK_NOW, async (): Promise<UpdateOverview> => {
    requireManager()
    await service.checkNow()
    return service.getOverview()
  })
  ipcMain.handle(IPC.UPDATE_INSTALL_NOW, (): InstallResult => {
    requireManager()
    return service.installNow()
  })
  ipcMain.handle(IPC.UPDATE_SET_SETTINGS, (_e, patch: Partial<UpdateSettings>): UpdateSettings => {
    requireManager()
    return service.setSettings(patch ?? {})
  })
  // One-shot "Updated to vX" toast: returned once, then cleared, so it never repeats.
  ipcMain.handle(IPC.UPDATE_TAKE_TOAST, (): UpdatedToast | null => {
    requireManager()
    const toast = store.get().pendingToast
    if (toast) store.update({ pendingToast: null })
    return toast
  })
}
