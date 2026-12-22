import { ipcMain } from 'electron'
import { IPC } from '../../shared/channels'

export function registerDangerZoneHandlers(): void {
  ipcMain.handle(IPC.DANGER_ZONE_DELETE_ALL_DATA, () => ({
    ok: false,
    message: 'Demo: use the Reset demo button at the top to start over.'
  }))
}
