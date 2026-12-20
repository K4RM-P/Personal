import { ipcMain } from 'electron'
import type { PrismaClient } from '@prisma/client'
import { IPC } from '../../shared/channels'
import { requireManager } from '../auth/session'
import { assertLicenseAllows } from '../license/licenseRuntime'
import { friendlyErrorMessage } from '../../shared/license'
import type {
  TerminalChargeInput,
  TerminalOutcomeDTO,
  TerminalSaveInput
} from '../../shared/terminalTypes'
import {
  getTerminalConfigDTO,
  listUnresolved,
  saveTerminalConfigDTO,
  terminalCancel,
  terminalCharge,
  terminalCheckOAuth,
  terminalConnectOAuth,
  terminalManualResolve,
  terminalPair,
  terminalRefund,
  terminalResolve,
  terminalReverse,
  terminalTest,
  terminalVoid
} from '../payment/terminalService'

const err = (e: unknown): TerminalOutcomeDTO => ({
  status: 'ERROR',
  message: friendlyErrorMessage(e),
  attempt: null
})

/**
 * Terminal payment IPC. Secrets never cross this boundary: the renderer only ever sees "is set" flags.
 * Settings-changing calls are Manager-only and re-checked here, not just in the UI.
 */
export function registerTerminalHandlers(db: PrismaClient): void {
  ipcMain.handle(IPC.TERMINAL_CHARGE, async (_e, input: TerminalChargeInput) => {
    try {
      assertLicenseAllows('payment.take')
      return await terminalCharge(db, input)
    } catch (e) {
      return err(e)
    }
  })
  ipcMain.handle(IPC.TERMINAL_CANCEL, (_e, key: string) => terminalCancel(db, key))
  ipcMain.handle(IPC.TERMINAL_RESOLVE, async (_e, id: number) => {
    try {
      return await terminalResolve(db, id)
    } catch (e) {
      return err(e)
    }
  })
  ipcMain.handle(IPC.TERMINAL_UNRESOLVED, () => listUnresolved(db))
  ipcMain.handle(
    IPC.TERMINAL_MANUAL_RESOLVE,
    async (_e, a: { attemptId: number; decision: 'NOT_CHARGED' | 'CHARGED'; note: string }) => {
      try {
        const user = requireManager()
        return await terminalManualResolve(db, a.attemptId, a.decision, a.note, user.fullName)
      } catch (e) {
        return err(e)
      }
    }
  )
  ipcMain.handle(
    IPC.TERMINAL_REFUND,
    async (_e, a: { attemptId: number; amountCents: number; reason?: string }) => {
      try {
        assertLicenseAllows('refund')
        requireManager()
        return await terminalRefund(db, a)
      } catch (e) {
        return err(e)
      }
    }
  )
  ipcMain.handle(IPC.TERMINAL_VOID, async (_e, a: { attemptId: number }) => {
    try {
      assertLicenseAllows('refund')
      return await terminalVoid(db, a.attemptId)
    } catch (e) {
      return err(e)
    }
  })

  // Cashier-allowed: undoing a charge on a sale that is still open (line removed or sale cancelled).
  ipcMain.handle(IPC.TERMINAL_REVERSE, async (_e, a: { attemptId: number }) => {
    try {
      assertLicenseAllows('payment.take')
      return await terminalReverse(db, a.attemptId)
    } catch (e) {
      return err(e)
    }
  })

  ipcMain.handle(IPC.TERMINAL_GET_CONFIG, () => getTerminalConfigDTO(db))
  ipcMain.handle(IPC.TERMINAL_SAVE_CONFIG, async (_e, input: TerminalSaveInput) => {
    requireManager()
    return saveTerminalConfigDTO(db, input)
  })
  ipcMain.handle(IPC.TERMINAL_PAIR, async (_e, input: Record<string, string>) => {
    requireManager()
    return terminalPair(db, input)
  })
  ipcMain.handle(IPC.TERMINAL_TEST, async () => {
    requireManager()
    return terminalTest(db)
  })
  ipcMain.handle(IPC.TERMINAL_OAUTH_CONNECT, async (_e, provider: 'square' | 'clover') => {
    requireManager()
    return terminalConnectOAuth(db, provider)
  })
  ipcMain.handle(IPC.TERMINAL_OAUTH_CHECK, async (_e, provider: 'square' | 'clover') => {
    requireManager()
    return terminalCheckOAuth(db, provider)
  })
}
