import { ipcMain } from 'electron'
import { PrismaClient } from '@prisma/client'
import { IPC } from '../../shared/channels'
import { getActiveProvider } from '../payment/paymentService'
import { getTerminalConfigDTO, terminalTest } from '../payment/terminalService'
import { assertLicenseAllows } from '../license/licenseRuntime'
import { isPracticeMode } from '../practice/practice'
import { friendlyErrorMessage } from '../../shared/license'
import type {
  ChargeOptions,
  ChargeResult,
  RefundResult,
  VoidResult,
  ReaderStatus
} from '../../shared/types'

/**
 * Legacy PaymentProvider IPC. Only the Manual / standalone terminal flows through here now
 * (the cashier confirms Approved or Declined). Real terminals use the terminal:* channels
 * (see terminalHandlers.ts), which add idempotency, persistence, cancel and unknown-outcome recovery.
 */
export function registerPaymentHandlers(db: PrismaClient): void {
  ipcMain.handle(
    IPC.PAYMENT_CHARGE,
    async (
      _e,
      args: { amountCents: number; orderRef: string; options?: ChargeOptions }
    ): Promise<ChargeResult> => {
      try {
        assertLicenseAllows('payment.take')
        const provider = await getActiveProvider(db)
        return await provider.charge(args.amountCents, args.orderRef, args.options)
      } catch (err) {
        return {
          status: 'error',
          amountCents: args.amountCents,
          message: friendlyErrorMessage(err)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.PAYMENT_REFUND,
    async (_e, args: { transactionId: string; amountCents?: number }): Promise<RefundResult> => {
      try {
        assertLicenseAllows('refund')
        const provider = await getActiveProvider(db)
        return await provider.refund(args.transactionId, args.amountCents)
      } catch (err) {
        return { status: 'error', message: friendlyErrorMessage(err) }
      }
    }
  )

  ipcMain.handle(
    IPC.PAYMENT_VOID,
    async (_e, args: { transactionId: string }): Promise<VoidResult> => {
      try {
        assertLicenseAllows('refund')
        const provider = await getActiveProvider(db)
        return await provider.void(args.transactionId)
      } catch (err) {
        return { status: 'error', message: (err as Error).message }
      }
    }
  )

  ipcMain.handle(IPC.PAYMENT_GET_READER_STATUS, async (): Promise<ReaderStatus> => {
    const cfg = await getTerminalConfigDTO(db)
    if (cfg.provider === 'manual')
      return {
        connected: true,
        provider: 'manual',
        label: 'External / standalone terminal',
        message: 'Manual mode: run the card on your standalone terminal, then confirm here'
      }
    const t = await terminalTest(db)
    return { connected: t.connected, provider: cfg.provider, label: t.label, message: t.message }
  })

  // Existing checkout reads this for `interactionMode`; now backed by the per-register terminal config.
  ipcMain.handle(IPC.SETTINGS_GET_PAYMENT, async () => {
    const config = await getTerminalConfigDTO(db)
    return isPracticeMode()
      ? { ...config, provider: 'manual', interactionMode: 'manual', capabilities: null }
      : config
  })
}
