import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  existsSync
} from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { SupportQueueStatus, SupportSeverity, SupportSubmitResult } from '../../shared/types'
import { buildMultipart, MAX_SCREENSHOT_BYTES } from './multipart'

/** Retry delays after the Nth failed attempt: 1m, 5m, 30m, 2h, 6h (cap). */
export const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000]
export const SEND_TIMEOUT_MS = 30_000

export function backoffDelayMs(attempts: number): number {
  return BACKOFF_MS[Math.min(Math.max(attempts, 1), BACKOFF_MS.length) - 1]
}

export interface PendingReport {
  id: string
  createdAt: string
  subject: string
  description: string
  severity: SupportSeverity
  appVersion: string
  os: string
  /** Exact JSON string that is POSTed as the `diagnostics` field. */
  diagnosticsJson: string
  hasScreenshot: boolean
  attempts: number
  nextAttemptAt: string | null
  status: 'pending' | 'waiting_for_key' | 'failed'
  lastError: string | null
}

type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: Buffer; signal?: AbortSignal }
) => Promise<{
  status: number
  headers: { get(name: string): string | null }
  json(): Promise<unknown>
}>

export interface ReportQueueDeps {
  dir: string
  fetchFn: FetchLike
  now: () => number
  getCredentials: () => { licenseKey: string; deviceId: string; portalUrl: string } | null
  /** Called when the portal says this device isn't activated, so licensing can re-activate. */
  onDeviceNotActivated?: () => void
}

type Attempt =
  | { kind: 'sent'; ticketNumber: string }
  | { kind: 'retry'; message: string; retryAfterMs?: number }
  | { kind: 'rejected'; message: string }

export class ReportQueue {
  private busy = false
  constructor(private deps: ReportQueueDeps) {
    mkdirSync(deps.dir, { recursive: true })
  }

  private jsonPath(id: string): string {
    return join(this.deps.dir, `${id}.json`)
  }
  private pngPath(id: string): string {
    return join(this.deps.dir, `${id}.png`)
  }

  private write(report: PendingReport): void {
    const tmp = this.jsonPath(report.id) + '.tmp'
    writeFileSync(tmp, JSON.stringify(report))
    renameSync(tmp, this.jsonPath(report.id))
  }

  private remove(id: string): void {
    rmSync(this.jsonPath(id), { force: true })
    rmSync(this.pngPath(id), { force: true })
  }

  list(): PendingReport[] {
    if (!existsSync(this.deps.dir)) return []
    const out: PendingReport[] = []
    for (const f of readdirSync(this.deps.dir)) {
      if (!f.endsWith('.json')) continue
      try {
        out.push(JSON.parse(readFileSync(join(this.deps.dir, f), 'utf8')) as PendingReport)
      } catch {
        // corrupt entry — skip rather than crash
      }
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  status(): SupportQueueStatus {
    const items = this.list()
    const next = items
      .filter((i) => i.status === 'pending' && i.nextAttemptAt)
      .map((i) => i.nextAttemptAt as string)
      .sort()[0]
    return {
      pending: items.filter((i) => i.status === 'pending').length,
      waitingForKey: items.filter((i) => i.status === 'waiting_for_key').length,
      failed: items.filter((i) => i.status === 'failed').length,
      nextAttemptAt: next ?? null
    }
  }

  private async attempt(report: PendingReport): Promise<Attempt | { kind: 'no_key' }> {
    const creds = this.deps.getCredentials()
    if (!creds) return { kind: 'no_key' }
    let screenshot: Buffer | null = null
    if (report.hasScreenshot && existsSync(this.pngPath(report.id))) {
      const buf = readFileSync(this.pngPath(report.id))
      if (buf.length <= MAX_SCREENSHOT_BYTES) screenshot = buf
    }
    const { body, contentType } = buildMultipart(
      {
        licenseKey: creds.licenseKey,
        deviceId: creds.deviceId,
        subject: report.subject,
        description: report.description,
        severity: report.severity,
        appVersion: report.appVersion,
        os: report.os,
        diagnostics: report.diagnosticsJson
      },
      screenshot
        ? [
            {
              name: 'screenshot',
              filename: 'screenshot.png',
              contentType: 'image/png',
              data: screenshot
            }
          ]
        : []
    )
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS)
    try {
      const res = await this.deps.fetchFn(`${creds.portalUrl}/api/tickets/from-device`, {
        method: 'POST',
        headers: { 'Content-Type': contentType },
        body,
        signal: controller.signal
      })
      let json: Record<string, unknown> = {}
      try {
        json = ((await res.json()) ?? {}) as Record<string, unknown>
      } catch {
        // ignore
      }
      if (res.status === 200 && typeof json.ticketNumber === 'string') {
        return { kind: 'sent', ticketNumber: json.ticketNumber }
      }
      const err = (json.error ?? {}) as { code?: string; message?: string }
      const message = err.message || `The server responded with ${res.status}.`
      if (res.status === 404 && err.code === 'device_not_activated') {
        this.deps.onDeviceNotActivated?.()
        return { kind: 'retry', message }
      }
      if (res.status === 429) {
        const ra = Number(res.headers.get('Retry-After'))
        return {
          kind: 'retry',
          message,
          retryAfterMs: Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined
        }
      }
      if (res.status >= 500) return { kind: 'retry', message }
      return { kind: 'rejected', message }
    } catch {
      return { kind: 'retry', message: 'Could not reach Vantis.' }
    } finally {
      clearTimeout(timer)
    }
  }

  private applyOutcome(report: PendingReport, outcome: Attempt | { kind: 'no_key' }): void {
    const now = this.deps.now()
    if (outcome.kind === 'sent') {
      this.remove(report.id)
    } else if (outcome.kind === 'no_key') {
      this.write({ ...report, status: 'waiting_for_key', nextAttemptAt: null })
    } else if (outcome.kind === 'retry') {
      const attempts = report.attempts + 1
      const delay = Math.max(backoffDelayMs(attempts), outcome.retryAfterMs ?? 0)
      this.write({
        ...report,
        attempts,
        status: 'pending',
        lastError: outcome.message,
        nextAttemptAt: new Date(now + delay).toISOString()
      })
    } else {
      // 4xx other than 429: never retried. Kept on disk (marked failed) so nothing is silently lost.
      this.write({
        ...report,
        attempts: report.attempts + 1,
        status: 'failed',
        lastError: outcome.message,
        nextAttemptAt: null
      })
    }
  }

  /** Try to send now; on network/5xx/429 or a missing key, persist for later. */
  async submit(input: {
    subject: string
    description: string
    severity: SupportSeverity
    appVersion: string
    os: string
    diagnosticsJson: string
    screenshot: Buffer | null
  }): Promise<SupportSubmitResult> {
    const report: PendingReport = {
      id: randomUUID(),
      createdAt: new Date(this.deps.now()).toISOString(),
      subject: input.subject,
      description: input.description,
      severity: input.severity,
      appVersion: input.appVersion,
      os: input.os,
      diagnosticsJson: input.diagnosticsJson,
      hasScreenshot: !!input.screenshot && input.screenshot.length <= MAX_SCREENSHOT_BYTES,
      attempts: 0,
      nextAttemptAt: null,
      status: 'pending',
      lastError: null
    }
    // Persist first: a crash mid-send must not lose the report.
    this.write(report)
    if (report.hasScreenshot && input.screenshot)
      writeFileSync(this.pngPath(report.id), input.screenshot)

    const outcome = await this.attempt(report)
    this.applyOutcome(report, outcome)
    if (outcome.kind === 'sent') return { kind: 'sent', ticketNumber: outcome.ticketNumber }
    if (outcome.kind === 'no_key') return { kind: 'queued', reason: 'no_license_key' }
    if (outcome.kind === 'retry') return { kind: 'queued', reason: 'offline' }
    return { kind: 'rejected', message: outcome.message }
  }

  /** Retry everything that is due (and anything waiting for a key that now exists). */
  async processDue(): Promise<{ sent: string[] }> {
    if (this.busy) return { sent: [] }
    this.busy = true
    const sent: string[] = []
    try {
      const now = this.deps.now()
      for (const r of this.list()) {
        const due =
          (r.status === 'pending' && (!r.nextAttemptAt || Date.parse(r.nextAttemptAt) <= now)) ||
          (r.status === 'waiting_for_key' && this.deps.getCredentials() !== null)
        if (!due) continue
        const outcome = await this.attempt(r)
        this.applyOutcome(r, outcome)
        if (outcome.kind === 'sent') sent.push(outcome.ticketNumber)
      }
    } finally {
      this.busy = false
    }
    return { sent }
  }
}
