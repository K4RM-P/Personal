/** IPC for first-run setup, practice mode, customer import and external help links. */
import { dialog, ipcMain, screen, shell } from 'electron'
import { readFileSync, writeFileSync } from 'fs'
import type { PrismaClient } from '@prisma/client'
import { IPC } from '../../shared/channels'
import { HELP_BASE_URL } from '../../shared/help'
import { DEFAULT_BOOKING_URL, GET_STARTED_URL } from '../../shared/links'
import { TEMPLATE_CSV, type ImportMapping } from '../../shared/customerImport'
import type { PricingMode, SetupState } from '../../shared/setup'
import type { PricingTier } from '../../shared/pricingEngine'
import type { TransactionWithItems } from '../../shared/types'
import { requireManager } from '../auth/session'
import { assertLicenseAllows, getLicenseService } from '../license/licenseRuntime'
import { saleTracker } from '../license/saleTracker'
import { log } from '../logging/logger'
import { getSetupStatus, requireManagerOrFreshSetup, saveSetupState } from '../setup/setupState'
import { applyPricing } from '../setup/pricing'
import {
  clearPracticeSales,
  countPracticeSales,
  isPracticeMode,
  setPracticeMode
} from '../practice/practice'
import {
  commitImport,
  describeImportFile,
  lastImport,
  previewImport,
  undoImport
} from '../customers/importService'
import { getPrinterConfig, getStoreInfo } from '../db/queries/settingsQueries'
import { printReceipt } from '../receipt/receiptPrinter'
import { verifyBackupFolder } from '../backup/backupService'
import { buildSampleTransaction } from './receiptHandlers'

/** Only Vantis pages (and the configured portal) may be opened in the browser. */
export function isAllowedExternalUrl(
  url: string,
  portalUrl: string | null,
  bookingUrl?: string
): boolean {
  if (url.startsWith(HELP_BASE_URL)) return true
  if (url === GET_STARTED_URL || url === DEFAULT_BOOKING_URL) return true
  if (bookingUrl && url === bookingUrl) return true
  try {
    return !!portalUrl && new URL(url).origin === new URL(portalUrl).origin
  } catch {
    return false
  }
}

export function registerSetupHandlers(db: PrismaClient): void {
  ipcMain.handle(IPC.SETUP_GET_STATUS, () => getSetupStatus(db))
  ipcMain.handle(IPC.SETUP_SAVE_STATE, async (_e, state: SetupState) => {
    await requireManagerOrFreshSetup(db)
    return saveSetupState(db, state)
  })

  ipcMain.handle(IPC.SETUP_TEST_RECEIPT, async () => {
    requireManager()
    const sample: TransactionWithItems = { ...buildSampleTransaction(), isPractice: true }
    const [printerConfig, storeInfo] = await Promise.all([getPrinterConfig(db), getStoreInfo(db)])
    const result = await printReceipt({ transaction: sample, printerConfig, storeInfo })
    return { success: result.success, message: result.message }
  })
  ipcMain.handle(IPC.SETUP_DISPLAY_COUNT, () => screen.getAllDisplays().length)
  ipcMain.handle(IPC.SETUP_VERIFY_BACKUP, (_e, backupDir: string) => {
    requireManager()
    return verifyBackupFolder(backupDir)
  })
  ipcMain.handle(
    IPC.SETUP_APPLY_PRICING,
    (_e, input: { mode: PricingMode; tiers: PricingTier[] }) => {
      requireManager()
      assertLicenseAllows('catalog.edit')
      return applyPricing(db, input)
    }
  )

  ipcMain.handle(IPC.SYSTEM_OPEN_EXTERNAL, async (_e, url: string) => {
    const license = getLicenseService()
    if (
      !isAllowedExternalUrl(
        url,
        license?.getPortalUrl() ?? null,
        license?.getStatus().bookingUrl
      )
    )
      throw new Error('That link cannot be opened.')
    await shell.openExternal(url)
  })

  ipcMain.handle(IPC.PRACTICE_GET, async () => ({
    enabled: isPracticeMode(),
    sales: await countPracticeSales(db)
  }))
  ipcMain.handle(IPC.PRACTICE_SET, async (_e, on: boolean) => {
    requireManager()
    await setPracticeMode(db, on === true, saleTracker)
    log('PRACTICE_MODE', { enabled: on === true })
    return { enabled: isPracticeMode(), sales: await countPracticeSales(db) }
  })
  ipcMain.handle(IPC.PRACTICE_CLEAR, () => {
    requireManager()
    return clearPracticeSales(db)
  })

  // The renderer never sends a path: only the file picked in the dialog is ever read.
  let picked: { path: string; buffer: Buffer } | null = null
  const file = (): { path: string; buffer: Buffer } => {
    requireManager()
    if (!picked) throw new Error('Choose a file first.')
    return picked
  }

  ipcMain.handle(IPC.IMPORT_PICK, async () => {
    requireManager()
    const result = await dialog.showOpenDialog({
      title: 'Choose your customer list',
      properties: ['openFile'],
      filters: [{ name: 'Spreadsheet (CSV or Excel)', extensions: ['csv', 'xlsx'] }]
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const path = result.filePaths[0]
    const buffer = readFileSync(path)
    const description = describeImportFile(buffer, path)
    picked = { path, buffer }
    return description
  })
  ipcMain.handle(IPC.IMPORT_PREVIEW, (_e, mapping: ImportMapping) => {
    const f = file()
    return previewImport(db, f.buffer, f.path, mapping)
  })
  ipcMain.handle(IPC.IMPORT_COMMIT, async (_e, mapping: ImportMapping) => {
    const f = file()
    const result = await commitImport(db, f.buffer, f.path, mapping, requireManager().userId)
    picked = null
    log('CUSTOMER_IMPORT', { batchId: result.batchId, customers: result.customers })
    return result
  })
  ipcMain.handle(IPC.IMPORT_LAST, () => {
    requireManager()
    return lastImport(db)
  })
  ipcMain.handle(IPC.IMPORT_UNDO, async (_e, batchId: number) => {
    requireManager()
    const result = await undoImport(db, batchId)
    log('CUSTOMER_IMPORT_UNDONE', { batchId, ...result })
    return result
  })
  ipcMain.handle(IPC.IMPORT_TEMPLATE, async () => {
    requireManager()
    const result = await dialog.showSaveDialog({
      title: 'Save the customer template',
      defaultPath: 'vantis-customers-template.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    })
    if (result.canceled || !result.filePath) return null
    writeFileSync(result.filePath, TEMPLATE_CSV)
    return { path: result.filePath }
  })
}
