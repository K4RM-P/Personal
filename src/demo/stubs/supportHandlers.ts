/** Report a problem opens and previews as usual, but the demo sends nothing. */
import { ipcMain } from 'electron'
import { IPC } from '../../shared/channels'
import type {
  SupportPreview,
  SupportQueueStatus,
  SupportReportInput,
  SupportSubmitResult
} from '../../shared/types'

export function registerSupportHandlers(): void {
  ipcMain.handle(
    IPC.SUPPORT_COLLECT_DIAGNOSTICS,
    (_e, input: SupportReportInput): SupportPreview => ({
      fields: {
        subject: (input.whatHappened ?? '').trim().slice(0, 80) || 'Demo report',
        description: input.whatHappened ?? '',
        severity: input.severity,
        appVersion: __DEMO_VERSION__,
        os: 'Browser demo',
        diagnostics: {
          collectedAt: new Date().toISOString(),
          appVersion: __DEMO_VERSION__,
          os: 'Browser demo',
          deviceName: 'Demo register',
          license: { state: 'active', reason: 'demo', daysLeft: null, offline: false },
          hardware: {
            printer: { type: 'Demo', configured: true },
            scanner: { type: 'Demo', status: 'ready' },
            paymentTerminal: { provider: 'Demo', environment: 'demo', connected: true }
          },
          database: { sizeBytes: null },
          lastBackup: null,
          logs: []
        }
      },
      willSendScreenshot: false,
      hasLicenseKey: false,
      redactions: 0
    })
  )
  ipcMain.handle(IPC.SUPPORT_SUBMIT, (): SupportSubmitResult => ({
    kind: 'rejected',
    message: 'Demo: reports are not sent from here. Use Book a call at the top to reach Vantis.'
  }))
  ipcMain.handle(IPC.SUPPORT_QUEUE_STATUS, (): SupportQueueStatus => ({
    pending: 0,
    waitingForKey: 0,
    failed: 0,
    nextAttemptAt: null
  }))
}
