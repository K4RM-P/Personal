import { app } from 'electron'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { hostname, release, arch, version as osVersion } from 'node:os'
import { join } from 'node:path'
import type { PrismaClient } from '@prisma/client'
import type { SupportDiagnostics } from '../../shared/types'
import { getLogDir } from '../logging/logger'
import { resolveDbFilePath } from '../backup/dbPath'
import { getLastBackupLog } from '../backup/backupService'
import { getPrinterConfig } from '../db/queries/settingsQueries'
import { getDrawerDiagnostics } from '../hardware/drawerQueries'
import { getTerminalConfigDTO, terminalTest } from '../payment/terminalService'
import { getLicenseService } from '../license/licenseRuntime'
import { scrubDiagnostics } from './scrubDiagnostics'

export const LOG_LINES_TO_COLLECT = 200

export function describeOs(): string {
  return `${osVersion()} ${release()} (${process.platform} ${arch()})`
}

/** Last N lines across the newest log files (JSON lines, one file per day). */
export function readRecentLogLines(limit = LOG_LINES_TO_COLLECT): string[] {
  const dir = getLogDir()
  if (!dir || !existsSync(dir)) return []
  try {
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.log'))
      .sort()
      .reverse()
    const collected: string[] = []
    for (const f of files) {
      const lines = readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean)
      collected.unshift(...lines)
      if (collected.length >= limit) break
    }
    return collected.slice(-limit)
  } catch {
    return []
  }
}

async function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return await Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))])
}

async function loadCustomerNames(db: PrismaClient): Promise<string[]> {
  try {
    const rows = await db.customer.findMany({
      select: { firstName: true, lastName: true },
      take: 50000
    })
    const names: string[] = []
    for (const r of rows) {
      names.push(`${r.firstName} ${r.lastName}`.trim(), r.firstName, r.lastName)
    }
    return names
  } catch {
    return []
  }
}

/** Collects diagnostics and scrubs them. Returns the exact object that will be POSTed. */
export async function collectScrubbedDiagnostics(
  db: PrismaClient
): Promise<{ diagnostics: SupportDiagnostics; redactions: number }> {
  const lic = getLicenseService()?.getStatus()
  const printer = await getPrinterConfig(db).catch(() => null)
  const payCfg = await getTerminalConfigDTO(db).catch(() => null)
  let payment: SupportDiagnostics['hardware']['paymentTerminal'] = {
    provider: payCfg?.provider ?? 'unknown',
    environment: payCfg?.environment ?? 'unknown',
    connected: false
  }
  try {
    const reader =
      payCfg && payCfg.provider !== 'manual' ? await withTimeout(terminalTest(db), 3000, null) : null
    if (reader) payment = { ...payment, connected: reader.connected, message: reader.message }
  } catch (err) {
    payment = { ...payment, message: (err as Error).message }
  }

  let dbSize: number | null = null
  try {
    dbSize = statSync(resolveDbFilePath()).size
  } catch {
    dbSize = null
  }
  const lastBackup = await getLastBackupLog(db).catch(() => null)

  const raw: SupportDiagnostics = {
    collectedAt: new Date().toISOString(),
    appVersion: app.getVersion(),
    os: describeOs(),
    deviceName: hostname(),
    license: {
      state: lic?.state ?? 'grace',
      reason: lic?.reason ?? 'unknown',
      daysLeft: lic?.daysLeft ?? null,
      offline: lic?.offline ?? false
    },
    hardware: {
      printer: {
        type: printer?.type ?? 'unknown',
        configured: printer
          ? printer.type === 'NETWORK'
            ? !!printer.ipAddress
            : printer.type === 'SYSTEM'
              ? !!printer.deviceName
              : true
          : false
      },
      // Keyboard-wedge (USB HID) scanners have no driver or connection state to query.
      scanner: { type: 'usb-hid-keyboard-wedge', status: 'no connection state (acts as keyboard)' },
      paymentTerminal: payment,
      cashDrawer: await getDrawerDiagnostics(db).catch(() => undefined)
    },
    database: { sizeBytes: dbSize },
    lastBackup: lastBackup
      ? {
          timestamp: lastBackup.timestamp,
          status: lastBackup.status,
          error: lastBackup.errorMessage
        }
      : null,
    logs: readRecentLogLines()
  }

  const knownNames = await loadCustomerNames(db)
  const { logs, ...structured } = raw
  const scrubbed = scrubDiagnostics({ structured, logLines: logs }, { knownNames })
  return {
    diagnostics: {
      ...(scrubbed.structured as unknown as Omit<SupportDiagnostics, 'logs'>),
      logs: scrubbed.logLines
    },
    redactions: scrubbed.redactions
  }
}
