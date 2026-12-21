import { ipcMain } from 'electron'
import type { PrismaClient } from '@prisma/client'
import { IPC } from '../../shared/channels'
import type { DrawerConfig, DrawerResult } from '../../shared/drawer'
import { getDrawerConfig, saveDrawerConfig } from '../db/queries/settingsQueries'
import { startOfDay, endOfDay, parseDate } from '../db/queries/reportQueries'
import { openDrawer } from '../hardware/cashDrawer'
import { getNoSaleOpens } from '../hardware/drawerQueries'
import { getSession } from '../auth/session'
import { isRealManager } from './refundHandlers'

/**
 * "No sale / Open drawer": needs a manager, like refunds. The cashier stays signed in; a manager
 * confirms through the quick sign-in prompt and the renderer passes that manager's id, which is
 * re-checked here against the User table.
 */
export async function openNoSale(
  db: PrismaClient,
  args: { managerId?: number; reason?: string } | undefined
): Promise<DrawerResult> {
  if (!(await isRealManager(db, args?.managerId))) {
    return { ok: false, message: "You don't have permission to access this feature" }
  }
  // Logged against the signed-in cashier (the person at the till); the approving manager goes in the note.
  const approver = args?.managerId
    ? (await db.user.findUnique({ where: { id: args.managerId }, select: { fullName: true } }))
        ?.fullName
    : getSession()?.fullName
  const reason = args?.reason?.trim().slice(0, 150)
  return openDrawer('no sale', {
    db,
    userId: getSession()?.userId ?? args?.managerId ?? null,
    note: [approver ? `Approved by ${approver}` : '', reason].filter(Boolean).join('. ') || null,
    announceFailure: false
  })
}

export function registerDrawerHandlers(db: PrismaClient): void {
  ipcMain.handle(IPC.DRAWER_GET_CONFIG, () => getDrawerConfig(db))
  ipcMain.handle(IPC.DRAWER_SAVE_CONFIG, async (_e, config: Partial<DrawerConfig>) => {
    if (!(await isRealManager(db, undefined)))
      throw new Error("You don't have permission to access this feature")
    return saveDrawerConfig(db, config)
  })
  // The Test button works in every mode, including practice. `override` lets the wizard try pin 5
  // without saving it first.
  ipcMain.handle(IPC.DRAWER_TEST, (_e, override?: Partial<DrawerConfig>) =>
    openDrawer('test', {
      db,
      userId: getSession()?.userId ?? null,
      announceFailure: false,
      override
    })
  )
  ipcMain.handle(IPC.DRAWER_NO_SALE, (_e, args) => openNoSale(db, args))
  ipcMain.handle(
    IPC.DRAWER_NO_SALE_REPORT,
    async (_e, { from, to }: { from: string; to: string }) => {
      if (!(await isRealManager(db, undefined)))
        throw new Error("You don't have permission to access this feature")
      return getNoSaleOpens(db, startOfDay(parseDate(from)), endOfDay(parseDate(to)))
    }
  )
}
