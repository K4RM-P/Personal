import { PrismaClient } from '@prisma/client'
import type { PrinterConfig, StoreInfo } from '../../../shared/types'
import {
  DEFAULT_DRAWER_CONFIG,
  defaultConnectionFor,
  parseHexBytes,
  type DrawerConfig
} from '../../../shared/drawer'
import type { ReportEmailInterval, ReportEmailSettingsDTO } from '../../../shared/reportEmail'
import type { ReportCsvExportSettingsDTO } from '../../../shared/reportCsvExport'
import { encryptSecret, decryptSecret } from '../../payment/credentialStore'

const DEFAULTS = {
  'store.name': 'VantisPOS Rx Pharmacy',
  'store.address': '123 Health Ave, Suite 100, Cityville',
  'store.phone': '(555) 019-2831',
  'store.fax': '',
  'store.licenseNumber': '',
  'store.email': '',
  'store.hstNumber': '',
  'store.receiptHeader': '',
  'store.receiptFooter': '',
  'store.logoDataUrl': '',
  'store.useCustomReceiptTemplate': 'false',
  'store.customReceiptTemplateHtml': '',
  'printer.type': 'PDF',
  'printer.networkIp': '',
  'printer.networkPort': '9100',
  'printer.deviceName': '',
  // Payment (Stage 5): default to Manual/External terminal until setup is run.
  'payment.provider': 'manual',
  'payment.environment': 'sandbox',
  'payment.terminalId': '',
  'payment.apiKeyEnc': '',
  // Catalogue (McKesson WEBCAT import)
  'catalog.province': 'ONT',
  'catalog.staleThresholdDays': '90',
  'customer.loyaltyPointsPerDollar': '1',
  // Supplier ordering (defaults per the ordering spec; see src/main/ordering/)
  'inventory.trackStockOnSale': 'false',
  'ordering.velocityWindowDays': '28',
  'ordering.safetyDays': '3',
  'ordering.cycleDays': '7',
  'ordering.cheapestSupplier': 'false',
  'ordering.suggestTime': '21:30',
  'ordering.lastSuggestRun': '',
  'ordering.lastNotice': '',
  // Payment configuration
  'payment.allowCreditCardSurcharge': 'false',
  'payment.cardSurchargePercent': '2',
  // RX/Non-RX custom items added from Checkout are transaction-only by default —
  // they don't get persisted into the Products catalog listing.
  'checkout.saveCustomItemsToCatalog': 'false',
  'backup.promptOnLogout': 'true',
  'backup.drivePath': '',
  'backup.driveName': '',
  // Daily backup to backup.drivePath. The state is JSON, see DailyBackupState.
  'backup.dailyEnabled': 'false',
  'backup.dailyTime': '18:00',
  'backup.dailyState': '',
  // Google Drive auto-backup — refresh token is encrypted via safeStorage (see credentialStore.ts).
  'backup.driveAccountEmail': '',
  'backup.driveRefreshTokenEnc': '',
  'backup.driveAutoBackupEnabled': 'false',
  'backup.driveIntervalHours': '24',
  'backup.driveLastBackupAt': '',
  // Failures, retry times and reconnect state, as JSON. See DriveBackupState.
  'backup.driveState': '',
  // A15 — idle auto-logout. A checkout terminal left signed in as a manager,
  // unattended, can process refunds or adjust customer balances.
  // Idle auto-logout is off by default — logout only happens when a user
  // explicitly clicks Log Out. Set to 1-240 to re-enable a timeout.
  'session.idleTimeoutMinutes': '0',
  // Display density — device-level, not per-user (see docs/superpowers UI guide).
  // Stores the density level number (1-8); the level -> scale multiplier mapping
  // lives in the renderer (src/renderer/src/lib/density.ts).
  'display.densityLevel': '4',
  // Customer-facing display (second screen) — see docs/superpowers/specs/
  // 2026-08-11-customer-facing-display-spec.md §6/§8.4.
  'customerDisplay.enabled': 'true',
  'customerDisplay.slideDurationSeconds': '8',
  'customerDisplay.eTransferEmail': '',
  // Scheduled report-digest emails — see reportEmailScheduler.ts.
  'reportEmail.enabled': 'false',
  'reportEmail.recipientEmail': '',
  'reportEmail.interval': 'DAILY',
  'reportEmail.smtpHost': '',
  'reportEmail.smtpPort': '587',
  'reportEmail.smtpSecure': 'false',
  'reportEmail.smtpUsername': '',
  'reportEmail.smtpPasswordEnc': '',
  'reportEmail.smtpFromAddress': '',
  'reportEmail.lastSentAt': '',
  'reportCsvExport.enabled': 'false',
  'reportCsvExport.folderPath': '',
  'reportCsvExport.interval': 'DAILY',
  'reportCsvExport.lastExportedAt': ''
} as const

export async function getSetting(db: PrismaClient, key: string): Promise<string> {
  const row = await db.setting.findUnique({ where: { key } })
  return row?.value ?? DEFAULTS[key as keyof typeof DEFAULTS] ?? ''
}

export async function setSetting(db: PrismaClient, key: string, value: string): Promise<void> {
  await db.setting.upsert({
    where: { key },
    update: { value },
    create: { key, value }
  })
}

export async function getStoreInfo(db: PrismaClient): Promise<StoreInfo> {
  const [name, address, phone, fax, licenseNumber, email, logoDataUrl, useCustom, customHtml] =
    await Promise.all([
      getSetting(db, 'store.name'),
      getSetting(db, 'store.address'),
      getSetting(db, 'store.phone'),
      getSetting(db, 'store.fax'),
      getSetting(db, 'store.licenseNumber'),
      getSetting(db, 'store.email'),
      getSetting(db, 'store.logoDataUrl'),
      getSetting(db, 'store.useCustomReceiptTemplate'),
      getSetting(db, 'store.customReceiptTemplateHtml')
    ])
  const [hstNumber, receiptHeader, receiptFooter] = await Promise.all([
    getSetting(db, 'store.hstNumber'),
    getSetting(db, 'store.receiptHeader'),
    getSetting(db, 'store.receiptFooter')
  ])
  return {
    hstNumber: hstNumber || undefined,
    receiptHeader: receiptHeader || undefined,
    receiptFooter: receiptFooter || undefined,
    name,
    address,
    phone,
    fax: fax || undefined,
    licenseNumber: licenseNumber || undefined,
    email: email || undefined,
    logoDataUrl: logoDataUrl || undefined,
    useCustomReceiptTemplate: useCustom === 'true',
    customReceiptTemplateHtml: customHtml || undefined
  }
}

export async function saveStoreInfo(db: PrismaClient, info: StoreInfo): Promise<StoreInfo> {
  await setSetting(db, 'store.name', info.name)
  await setSetting(db, 'store.address', info.address)
  await setSetting(db, 'store.phone', info.phone)
  await setSetting(db, 'store.fax', info.fax ?? '')
  await setSetting(db, 'store.licenseNumber', info.licenseNumber ?? '')
  await setSetting(db, 'store.email', info.email ?? '')
  // Only written when supplied, so a caller that doesn't know these fields can't blank them.
  if (info.hstNumber !== undefined) await setSetting(db, 'store.hstNumber', info.hstNumber)
  if (info.receiptHeader !== undefined)
    await setSetting(db, 'store.receiptHeader', info.receiptHeader)
  if (info.receiptFooter !== undefined)
    await setSetting(db, 'store.receiptFooter', info.receiptFooter)
  return getStoreInfo(db)
}

/** Persisted independently of the text fields above so an in-progress, unsaved edit to
 * name/address/etc. isn't clobbered when a logo/template upload round-trips through the DB. */
export async function saveStoreLogo(db: PrismaClient, logoDataUrl: string): Promise<void> {
  await setSetting(db, 'store.logoDataUrl', logoDataUrl)
}

export async function clearStoreLogo(db: PrismaClient): Promise<void> {
  await setSetting(db, 'store.logoDataUrl', '')
}

export async function saveCustomReceiptTemplate(db: PrismaClient, html: string): Promise<void> {
  await setSetting(db, 'store.customReceiptTemplateHtml', html)
  await setSetting(db, 'store.useCustomReceiptTemplate', 'true')
}

export async function clearCustomReceiptTemplate(db: PrismaClient): Promise<void> {
  await setSetting(db, 'store.customReceiptTemplateHtml', '')
  await setSetting(db, 'store.useCustomReceiptTemplate', 'false')
}

export async function setUseCustomReceiptTemplate(
  db: PrismaClient,
  enabled: boolean
): Promise<void> {
  await setSetting(db, 'store.useCustomReceiptTemplate', String(enabled))
}

export async function getPrinterConfig(db: PrismaClient): Promise<PrinterConfig> {
  const type = (await getSetting(db, 'printer.type')) as PrinterConfig['type']
  const ipAddress = await getSetting(db, 'printer.networkIp')
  const portStr = await getSetting(db, 'printer.networkPort')
  const port = parseInt(portStr, 10) || 9100
  const deviceName = await getSetting(db, 'printer.deviceName')
  const language = await getSetting(db, 'printer.language')
  const labelWidthMm = parseFloat(await getSetting(db, 'printer.labelWidthMm'))
  const labelHeightMm = parseFloat(await getSetting(db, 'printer.labelHeightMm'))
  const topMarginMm = parseFloat(await getSetting(db, 'printer.topMarginMm'))

  return {
    type: type === 'NETWORK' || type === 'SYSTEM' ? type : 'PDF',
    ipAddress: ipAddress || undefined,
    port,
    deviceName: deviceName || undefined,
    language: language === 'zpl' ? 'zpl' : 'escpos',
    labelWidthMm: Number.isFinite(labelWidthMm) ? labelWidthMm : undefined,
    labelHeightMm: Number.isFinite(labelHeightMm) ? labelHeightMm : undefined,
    topMarginMm: Number.isFinite(topMarginMm) ? topMarginMm : undefined
  }
}

export async function savePrinterConfig(
  db: PrismaClient,
  config: PrinterConfig
): Promise<PrinterConfig> {
  await setSetting(db, 'printer.type', config.type)
  await setSetting(db, 'printer.networkIp', config.ipAddress ?? '')
  await setSetting(db, 'printer.networkPort', String(config.port ?? 9100))
  await setSetting(db, 'printer.deviceName', config.deviceName ?? '')
  await setSetting(db, 'printer.language', config.language === 'zpl' ? 'zpl' : 'escpos')
  await setSetting(
    db,
    'printer.labelWidthMm',
    config.labelWidthMm != null ? String(config.labelWidthMm) : ''
  )
  await setSetting(
    db,
    'printer.labelHeightMm',
    config.labelHeightMm != null ? String(config.labelHeightMm) : ''
  )
  await setSetting(
    db,
    'printer.topMarginMm',
    config.topMarginMm != null ? String(config.topMarginMm) : ''
  )
  return getPrinterConfig(db)
}

/** Province the catalogue browser filters to by default. */
export async function getCatalogProvince(db: PrismaClient): Promise<string> {
  return (await getSetting(db, 'catalog.province')) || 'ONT'
}

export async function getCatalogStaleThresholdDays(db: PrismaClient): Promise<number> {
  const raw = await getSetting(db, 'catalog.staleThresholdDays')
  return parseInt(raw, 10) || 90
}

export async function setCatalogProvince(db: PrismaClient, province: string): Promise<string> {
  await setSetting(db, 'catalog.province', province)
  return getCatalogProvince(db)
}

export async function seedDefaultSettings(db: PrismaClient): Promise<void> {
  for (const [key, value] of Object.entries(DEFAULTS)) {
    await db.setting.upsert({
      where: { key },
      update: {},
      create: { key, value }
    })
  }
}

export async function getAllowCreditCardSurcharge(db: PrismaClient): Promise<boolean> {
  return (await getSetting(db, 'payment.allowCreditCardSurcharge')) === 'true'
}

export async function getCardSurchargePercent(db: PrismaClient): Promise<number> {
  const raw = await getSetting(db, 'payment.cardSurchargePercent')
  return parseInt(raw, 10) || 2
}

export async function saveAllowCreditCardSurcharge(
  db: PrismaClient,
  enabled: boolean
): Promise<void> {
  await setSetting(db, 'payment.allowCreditCardSurcharge', String(enabled))
}

export async function saveCardSurchargePercent(db: PrismaClient, percent: number): Promise<void> {
  await setSetting(db, 'payment.cardSurchargePercent', String(percent))
}

export async function getSaveCustomItemsToCatalog(db: PrismaClient): Promise<boolean> {
  return (await getSetting(db, 'checkout.saveCustomItemsToCatalog')) === 'true'
}

export async function saveSaveCustomItemsToCatalog(
  db: PrismaClient,
  enabled: boolean
): Promise<void> {
  await setSetting(db, 'checkout.saveCustomItemsToCatalog', String(enabled))
}

export async function getBackupPromptOnLogout(db: PrismaClient): Promise<boolean> {
  return (await getSetting(db, 'backup.promptOnLogout')) === 'true'
}

export async function saveBackupPromptOnLogout(db: PrismaClient, enabled: boolean): Promise<void> {
  await setSetting(db, 'backup.promptOnLogout', String(enabled))
}

/** The manager-configured USB drive backups are written to automatically. Null when not yet set. */
export async function getBackupDestination(
  db: PrismaClient
): Promise<{ drivePath: string; driveName: string } | null> {
  const drivePath = await getSetting(db, 'backup.drivePath')
  if (!drivePath) return null
  const driveName = await getSetting(db, 'backup.driveName')
  return { drivePath, driveName: driveName || drivePath }
}

export async function saveBackupDestination(
  db: PrismaClient,
  drivePath: string,
  driveName: string
): Promise<void> {
  await setSetting(db, 'backup.drivePath', drivePath)
  await setSetting(db, 'backup.driveName', driveName)
}

export interface DailyBackupState {
  /** Only backups due after this count, so turning the switch on does not start one at once. */
  watchingSince: string
  /** Start time of the last daily backup that was copied and read back. */
  lastBackupAt: string
  lastError: string
  /** The drive was not found when the backup was due. */
  driveMissing: boolean
  retryAt: string
}

const EMPTY_DAILY_STATE: DailyBackupState = {
  watchingSince: '',
  lastBackupAt: '',
  lastError: '',
  driveMissing: false,
  retryAt: ''
}

export async function getDailyBackupSettings(
  db: PrismaClient
): Promise<{ enabled: boolean; time: string }> {
  return {
    enabled: (await getSetting(db, 'backup.dailyEnabled')) === 'true',
    time: await getSetting(db, 'backup.dailyTime')
  }
}

export async function saveDailyBackupSettings(
  db: PrismaClient,
  enabled: boolean,
  time: string
): Promise<void> {
  await setSetting(db, 'backup.dailyEnabled', String(enabled))
  await setSetting(db, 'backup.dailyTime', time)
}

export async function getDailyBackupState(db: PrismaClient): Promise<DailyBackupState> {
  try {
    const saved = JSON.parse((await getSetting(db, 'backup.dailyState')) || '{}')
    return { ...EMPTY_DAILY_STATE, ...saved }
  } catch {
    return { ...EMPTY_DAILY_STATE }
  }
}

export async function updateDailyBackupState(
  db: PrismaClient,
  patch: Partial<DailyBackupState>
): Promise<void> {
  const next = { ...(await getDailyBackupState(db)), ...patch }
  await setSetting(db, 'backup.dailyState', JSON.stringify(next))
}

export interface DriveBackupSettings {
  connected: boolean
  accountEmail: string
  refreshTokenEnc: string
  enabled: boolean
  intervalHours: number
  lastBackupAt: string
}

export async function getDriveBackupSettings(db: PrismaClient): Promise<DriveBackupSettings> {
  const [accountEmail, refreshTokenEnc, enabled, intervalHoursRaw, lastBackupAt] =
    await Promise.all([
      getSetting(db, 'backup.driveAccountEmail'),
      getSetting(db, 'backup.driveRefreshTokenEnc'),
      getSetting(db, 'backup.driveAutoBackupEnabled'),
      getSetting(db, 'backup.driveIntervalHours'),
      getSetting(db, 'backup.driveLastBackupAt')
    ])
  const intervalHours = parseInt(intervalHoursRaw, 10) || 24
  return {
    connected: !!refreshTokenEnc,
    accountEmail,
    refreshTokenEnc,
    enabled: enabled === 'true',
    intervalHours,
    lastBackupAt
  }
}

/** Stores the refresh token pre-encrypted (see credentialStore.ts) — never plaintext. */
export async function saveDriveBackupConnection(
  db: PrismaClient,
  accountEmail: string,
  refreshTokenEnc: string
): Promise<void> {
  await setSetting(db, 'backup.driveAccountEmail', accountEmail)
  await setSetting(db, 'backup.driveRefreshTokenEnc', refreshTokenEnc)
}

export async function clearDriveBackupConnection(db: PrismaClient): Promise<void> {
  await setSetting(db, 'backup.driveAccountEmail', '')
  await setSetting(db, 'backup.driveRefreshTokenEnc', '')
  await setSetting(db, 'backup.driveAutoBackupEnabled', 'false')
}

export async function saveDriveBackupAutoSettings(
  db: PrismaClient,
  enabled: boolean,
  intervalHours: number
): Promise<void> {
  await setSetting(db, 'backup.driveAutoBackupEnabled', String(enabled))
  await setSetting(db, 'backup.driveIntervalHours', String(intervalHours))
}

/** Save only once an upload has been checked against Google's copy. */
export async function saveDriveBackupLastGoodAt(
  db: PrismaClient,
  isoTimestamp: string
): Promise<void> {
  await setSetting(db, 'backup.driveLastBackupAt', isoTimestamp)
}

/** What the Drive scheduler remembers between runs. */
export interface DriveBackupState {
  /** When automatic backups were turned on, so a backup that never worked is noticed too. */
  watchingSince: string
  /** Failed runs in a row. */
  failures: number
  lastError: string
  lastErrorAt: string
  /** No automatic run before this time. */
  retryAt: string
  needsReconnect: boolean
  cleanupError: string
}

const EMPTY_DRIVE_STATE: DriveBackupState = {
  watchingSince: '',
  failures: 0,
  lastError: '',
  lastErrorAt: '',
  retryAt: '',
  needsReconnect: false,
  cleanupError: ''
}

export async function getDriveBackupState(db: PrismaClient): Promise<DriveBackupState> {
  try {
    const saved = JSON.parse((await getSetting(db, 'backup.driveState')) || '{}')
    return { ...EMPTY_DRIVE_STATE, ...saved }
  } catch {
    return { ...EMPTY_DRIVE_STATE }
  }
}

export async function updateDriveBackupState(
  db: PrismaClient,
  patch: Partial<DriveBackupState>
): Promise<void> {
  const next = { ...(await getDriveBackupState(db)), ...patch }
  await setSetting(db, 'backup.driveState', JSON.stringify(next))
}

export async function resetDriveBackupState(db: PrismaClient): Promise<void> {
  await setSetting(db, 'backup.driveState', '')
}

/**
 * Minutes of inactivity before the session is force-logged-out. 0 disables
 * idle auto-logout entirely (logout only happens on an explicit click) —
 * that is the default. Manager-configurable.
 */
export async function getIdleTimeoutMinutes(db: PrismaClient): Promise<number> {
  const raw = await getSetting(db, 'session.idleTimeoutMinutes')
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : 0
}

export async function saveIdleTimeoutMinutes(db: PrismaClient, minutes: number): Promise<void> {
  if (!Number.isFinite(minutes) || minutes < 0 || minutes > 240) {
    throw new Error('Idle timeout must be 0 (disabled) or between 1 and 240 minutes.')
  }
  await setSetting(db, 'session.idleTimeoutMinutes', String(Math.round(minutes)))
}

/** Display density (1-8, see src/renderer/src/lib/density.ts). Device-level — not per-user. */
export async function getDisplayDensityLevel(db: PrismaClient): Promise<number> {
  const raw = await getSetting(db, 'display.densityLevel')
  const n = parseInt(raw, 10)
  return Number.isFinite(n) && n >= 1 && n <= 8 ? n : 4
}

export async function saveDisplayDensityLevel(db: PrismaClient, level: number): Promise<number> {
  if (!Number.isFinite(level) || level < 1 || level > 8) {
    throw new Error('Display density level must be between 1 and 8.')
  }
  const rounded = Math.round(level)
  await setSetting(db, 'display.densityLevel', String(rounded))
  return rounded
}

const REPORT_EMAIL_INTERVALS: ReadonlySet<string> = new Set(['DAILY', 'WEEKLY', 'MONTHLY'])

/** Renderer-safe view — never includes the SMTP password, only whether one is on file. */
export async function getReportEmailSettings(db: PrismaClient): Promise<ReportEmailSettingsDTO> {
  const [
    enabled,
    recipientEmail,
    interval,
    smtpHost,
    smtpPort,
    smtpSecure,
    smtpUsername,
    smtpPasswordEnc,
    smtpFromAddress,
    lastSentAt
  ] = await Promise.all([
    getSetting(db, 'reportEmail.enabled'),
    getSetting(db, 'reportEmail.recipientEmail'),
    getSetting(db, 'reportEmail.interval'),
    getSetting(db, 'reportEmail.smtpHost'),
    getSetting(db, 'reportEmail.smtpPort'),
    getSetting(db, 'reportEmail.smtpSecure'),
    getSetting(db, 'reportEmail.smtpUsername'),
    getSetting(db, 'reportEmail.smtpPasswordEnc'),
    getSetting(db, 'reportEmail.smtpFromAddress'),
    getSetting(db, 'reportEmail.lastSentAt')
  ])
  return {
    enabled: enabled === 'true',
    recipientEmail,
    interval: REPORT_EMAIL_INTERVALS.has(interval) ? (interval as ReportEmailInterval) : 'DAILY',
    smtpHost,
    smtpPort: Number(smtpPort) || 587,
    smtpSecure: smtpSecure === 'true',
    smtpUsername,
    smtpFromAddress,
    hasSmtpPassword: Boolean(smtpPasswordEnc),
    lastSentAt: lastSentAt || null
  }
}

export async function saveReportEmailSettings(
  db: PrismaClient,
  input: {
    enabled: boolean
    recipientEmail: string
    interval: ReportEmailInterval
    smtpHost: string
    smtpPort: number
    smtpSecure: boolean
    smtpUsername: string
    smtpFromAddress: string
    smtpPassword?: string
  }
): Promise<ReportEmailSettingsDTO> {
  if (input.enabled && !input.recipientEmail.trim()) {
    throw new Error('A recipient email is required to enable scheduled report emails.')
  }
  if (input.enabled && !input.smtpHost.trim()) {
    throw new Error('An SMTP host is required to enable scheduled report emails.')
  }
  if (!REPORT_EMAIL_INTERVALS.has(input.interval)) {
    throw new Error('Invalid report email interval.')
  }
  await Promise.all([
    setSetting(db, 'reportEmail.enabled', String(input.enabled)),
    setSetting(db, 'reportEmail.recipientEmail', input.recipientEmail.trim()),
    setSetting(db, 'reportEmail.interval', input.interval),
    setSetting(db, 'reportEmail.smtpHost', input.smtpHost.trim()),
    setSetting(db, 'reportEmail.smtpPort', String(Math.round(input.smtpPort) || 587)),
    setSetting(db, 'reportEmail.smtpSecure', String(input.smtpSecure)),
    setSetting(db, 'reportEmail.smtpUsername', input.smtpUsername.trim()),
    setSetting(db, 'reportEmail.smtpFromAddress', input.smtpFromAddress.trim()),
    ...(input.smtpPassword
      ? [setSetting(db, 'reportEmail.smtpPasswordEnc', encryptSecret(input.smtpPassword.trim()))]
      : [])
  ])
  return getReportEmailSettings(db)
}

/** MAIN PROCESS ONLY (mail sender) — includes the decrypted SMTP password. */
export async function getReportEmailSettingsInternal(
  db: PrismaClient
): Promise<ReportEmailSettingsDTO & { smtpPassword: string }> {
  const [view, smtpPasswordEnc] = await Promise.all([
    getReportEmailSettings(db),
    getSetting(db, 'reportEmail.smtpPasswordEnc')
  ])
  return { ...view, smtpPassword: smtpPasswordEnc ? decryptSecret(smtpPasswordEnc) : '' }
}

export async function recordReportEmailSent(db: PrismaClient, sentAt: Date): Promise<void> {
  await setSetting(db, 'reportEmail.lastSentAt', sentAt.toISOString())
}

/**
 * Scheduled CSV auto-export of the Complete Products Sales Report to a folder on
 * disk — same enable/interval/last-run shape as the report-email settings above,
 * minus the email-specific fields, plus a destination folder instead of a
 * recipient.
 */
export async function getReportCsvExportSettings(
  db: PrismaClient
): Promise<ReportCsvExportSettingsDTO> {
  const [enabled, folderPath, interval, lastExportedAt] = await Promise.all([
    getSetting(db, 'reportCsvExport.enabled'),
    getSetting(db, 'reportCsvExport.folderPath'),
    getSetting(db, 'reportCsvExport.interval'),
    getSetting(db, 'reportCsvExport.lastExportedAt')
  ])
  return {
    enabled: enabled === 'true',
    folderPath,
    interval: REPORT_EMAIL_INTERVALS.has(interval) ? (interval as ReportEmailInterval) : 'DAILY',
    lastExportedAt: lastExportedAt || null
  }
}

export async function saveReportCsvExportSettings(
  db: PrismaClient,
  input: { enabled: boolean; folderPath: string; interval: ReportEmailInterval }
): Promise<ReportCsvExportSettingsDTO> {
  if (input.enabled && !input.folderPath.trim()) {
    throw new Error('A destination folder is required to enable scheduled CSV export.')
  }
  if (!REPORT_EMAIL_INTERVALS.has(input.interval)) {
    throw new Error('Invalid report CSV export interval.')
  }
  await Promise.all([
    setSetting(db, 'reportCsvExport.enabled', String(input.enabled)),
    setSetting(db, 'reportCsvExport.folderPath', input.folderPath.trim()),
    setSetting(db, 'reportCsvExport.interval', input.interval)
  ])
  return getReportCsvExportSettings(db)
}

export async function recordReportCsvExportSent(db: PrismaClient, sentAt: Date): Promise<void> {
  await setSetting(db, 'reportCsvExport.lastExportedAt', sentAt.toISOString())
}

// ── Cash drawer ─────────────────────────────────────────────────────────────

const DRAWER_KEYS = [
  'connection',
  'command',
  'pin',
  'onTime',
  'offTime',
  'customHex',
  'openOn',
  'serialPort',
  'baudRate'
] as const

/**
 * Nothing stored means "never configured": the drawer is then wired to the receipt printer
 * if one (NETWORK or SYSTEM) is set up, otherwise not connected. Existing installs keep working.
 */
export async function getDrawerConfig(db: PrismaClient): Promise<DrawerConfig> {
  const rows = await db.setting.findMany({ where: { key: { startsWith: 'drawer.' } } })
  const v: Record<string, string> = {}
  for (const r of rows) v[r.key.slice(7)] = r.value
  const num = (key: string, fallback: number): number => {
    const n = Number(v[key])
    return v[key] !== undefined && v[key] !== '' && Number.isInteger(n) ? n : fallback
  }
  const printer = await getPrinterConfig(db)
  const d = DEFAULT_DRAWER_CONFIG
  return {
    connection: (['printer', 'serial', 'none'] as const).includes(v.connection as never)
      ? (v.connection as DrawerConfig['connection'])
      : defaultConnectionFor(printer),
    command: (['escpos', 'star', 'custom'] as const).includes(v.command as never)
      ? (v.command as DrawerConfig['command'])
      : d.command,
    pin: v.pin === '5' ? 5 : 2,
    onTime: num('onTime', d.onTime),
    offTime: num('offTime', d.offTime),
    customHex: v.customHex ?? '',
    openOn: (['cash', 'every', 'never'] as const).includes(v.openOn as never)
      ? (v.openOn as DrawerConfig['openOn'])
      : d.openOn,
    serialPort: v.serialPort || d.serialPort,
    baudRate: num('baudRate', d.baudRate)
  }
}

export async function saveDrawerConfig(
  db: PrismaClient,
  input: Partial<DrawerConfig>
): Promise<DrawerConfig> {
  const next = { ...(await getDrawerConfig(db)), ...input }
  const byteOk = (n: number): boolean => Number.isInteger(n) && n >= 0 && n <= 255
  if (!byteOk(next.onTime) || !byteOk(next.offTime))
    throw new Error('Pulse times must be whole numbers from 0 to 255.')
  if (next.command === 'custom') parseHexBytes(next.customHex) // throws a plain message
  if (!/^COM\d{1,3}$/i.test(next.serialPort)) throw new Error('Serial port should look like COM3.')
  if (!Number.isInteger(next.baudRate) || next.baudRate < 300 || next.baudRate > 115200)
    throw new Error('Baud rate should be between 300 and 115200.')
  for (const key of DRAWER_KEYS) await setSetting(db, `drawer.${key}`, String(next[key]))
  return getDrawerConfig(db)
}
