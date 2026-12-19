import { app, BrowserWindow, ipcMain, net } from 'electron'
import { join } from 'node:path'
import type { PrismaClient } from '@prisma/client'
import { IPC } from '../../shared/channels'
import type {
  SupportPreview,
  SupportQueueStatus,
  SupportReportInput,
  SupportSubmitResult,
  SupportSeverity
} from '../../shared/types'
import { collectScrubbedDiagnostics, describeOs } from '../support/diagnostics'
import { deriveSubject, fitDiagnosticsJson, MAX_SCREENSHOT_BYTES } from '../support/multipart'
import { ReportQueue } from '../support/reportQueue'
import { getLicenseService } from '../license/licenseRuntime'

let queue: ReportQueue | null = null
const RETRY_TICK_MS = 60_000

const SEVERITIES: ReadonlySet<string> = new Set(['low', 'normal', 'urgent'])

function buildDescription(input: SupportReportInput): string {
  const happened = input.whatHappened.trim()
  const expected = input.expected?.trim()
  return expected ? `${happened}\n\nWhat I expected:\n${expected}` : happened
}

function validate(input: SupportReportInput): string | null {
  if (!input || typeof input.whatHappened !== 'string' || !input.whatHappened.trim()) {
    return 'Please describe what happened.'
  }
  if (input.whatHappened.length > 9000 || (input.expected?.length ?? 0) > 900) {
    return 'That description is too long. Please shorten it.'
  }
  if (!SEVERITIES.has(input.severity)) return 'Choose how serious this is.'
  return null
}

/** Preview = the exact fields that will be sent (minus licenseKey/deviceId, shown separately). */
async function buildPreview(db: PrismaClient, input: SupportReportInput): Promise<SupportPreview> {
  const { diagnostics, redactions } = await collectScrubbedDiagnostics(db)
  return {
    fields: {
      subject: deriveSubject(input.whatHappened ?? ''),
      description: buildDescription({ ...input, whatHappened: input.whatHappened ?? '' }),
      severity: (SEVERITIES.has(input.severity) ? input.severity : 'normal') as SupportSeverity,
      appVersion: app.getVersion(),
      os: describeOs(),
      diagnostics
    },
    willSendScreenshot: !!input.includeScreenshot,
    hasLicenseKey: !!getLicenseService()?.getCredentials(),
    redactions
  }
}

export function registerSupportHandlers(db: PrismaClient): void {
  queue = new ReportQueue({
    dir: join(app.getPath('userData'), 'support-queue'),
    fetchFn: (url, init) => net.fetch(url, init as RequestInit) as never,
    now: Date.now,
    getCredentials: () => getLicenseService()?.getCredentials() ?? null,
    onDeviceNotActivated: () => void getLicenseService()?.checkNow()
  })
  const tick = (): void => {
    void queue?.processDue().catch(() => undefined)
  }
  setTimeout(tick, 15_000).unref?.()
  setInterval(tick, RETRY_TICK_MS).unref?.()

  // Every role, every license state: no requireManager / assertLicenseAllows here by design.
  ipcMain.handle(
    IPC.SUPPORT_COLLECT_DIAGNOSTICS,
    (_e, input: SupportReportInput): Promise<SupportPreview> => buildPreview(db, input)
  )

  ipcMain.handle(
    IPC.SUPPORT_SUBMIT,
    async (
      event,
      payload: { input: SupportReportInput; preview?: SupportPreview }
    ): Promise<SupportSubmitResult> => {
      const input = payload?.input
      const problem = validate(input)
      if (problem) return { kind: 'rejected', message: problem }
      // Send exactly what the user previewed when they did; otherwise collect fresh.
      const preview = payload.preview ?? (await buildPreview(db, input))

      let screenshot: Buffer | null = null
      if (input.includeScreenshot) {
        try {
          // capturePage() on the Vantis window only — never desktopCapturer / the whole desktop.
          const win = BrowserWindow.fromWebContents(event.sender)
          const image = await win?.webContents.capturePage()
          const png = image?.toPNG()
          if (png && png.length <= MAX_SCREENSHOT_BYTES) screenshot = png
        } catch {
          screenshot = null
        }
      }

      const { json } = fitDiagnosticsJson(
        preview.fields.diagnostics as unknown as { logs: string[] } & Record<string, unknown>
      )
      const result = await queue!.submit({
        subject: preview.fields.subject,
        description: preview.fields.description,
        severity: preview.fields.severity,
        appVersion: preview.fields.appVersion,
        os: preview.fields.os,
        diagnosticsJson: json,
        screenshot
      })
      return result
    }
  )

  ipcMain.handle(IPC.SUPPORT_QUEUE_STATUS, (): SupportQueueStatus => queue!.status())
}
