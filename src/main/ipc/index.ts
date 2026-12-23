import { ipcMain } from 'electron'
import { PrismaClient } from '@prisma/client'
import { registerSetupHandlers } from './setupHandlers'
import { registerDrawerHandlers } from './drawerHandlers'
import { PRACTICE_BLOCKED_CHANNELS } from '../../shared/practice'
import { assertNotPractice } from '../practice/practice'
import { registerFeatureFlagHandlers } from './featureFlagHandlers'
import { registerPosHandlers } from './posHandlers'
import { registerBarcodeHandlers } from './barcodeHandlers'
import { registerReceiptHandlers } from './receiptHandlers'
import { registerPaymentHandlers } from './paymentHandlers'
import { registerTerminalHandlers } from './terminalHandlers'
import { registerComplianceHandlers } from './complianceHandlers'
import { registerCatalogHandlers } from './catalogHandlers'
import { registerCustomerHandlers } from './customerHandlers'
import { registerReportHandlers } from './reportHandlers'
import { registerUserHandlers } from './userHandlers'
import { registerRefundHandlers } from './refundHandlers'
import { registerBackupHandlers } from './backupHandlers'
import type { DriveBackup } from '../backup/driveBackupScheduler'
import { registerCustomerDisplayHandlers } from './customerDisplayHandlers'
import { registerReportEmailHandlers } from './reportEmailHandlers'
import { registerReportCsvExportHandlers } from './reportCsvExportHandlers'
import { registerDangerZoneHandlers } from './dangerZoneHandlers'
import { registerBlisterHandlers } from './blisterHandlers'
import { registerLicenseHandlers } from './licenseHandlers'
import { registerSupportHandlers } from './supportHandlers'
import { registerOrderingHandlers } from './orderingHandlers'

/** Wraps ipcMain.handle so channels that change real records are refused in Practice mode. */
function withPracticeGuard(register: () => void): void {
  const handle = ipcMain.handle
  ipcMain.handle = (channel, listener) =>
    handle.call(
      ipcMain,
      channel,
      PRACTICE_BLOCKED_CHANNELS.has(channel)
        ? (event, ...args) => {
            assertNotPractice()
            return listener(event, ...args)
          }
        : listener
    )
  try {
    register()
  } finally {
    ipcMain.handle = handle
  }
}

/** Returns the Drive backup service, whose schedule the caller starts. */
export function registerAllHandlers(db: PrismaClient): DriveBackup {
  let driveBackup!: DriveBackup
  withPracticeGuard(() => {
    driveBackup = registerHandlers(db)
  })
  return driveBackup
}

function registerHandlers(db: PrismaClient): DriveBackup {
  registerSetupHandlers(db)
  registerDrawerHandlers(db)
  registerUserHandlers(db)
  registerFeatureFlagHandlers(db)
  registerPosHandlers(db)
  registerBarcodeHandlers(db)
  registerReceiptHandlers(db)
  registerPaymentHandlers(db)
  registerTerminalHandlers(db)
  registerComplianceHandlers(db)
  registerCatalogHandlers(db)
  registerCustomerHandlers(db)
  registerReportHandlers(db)
  registerRefundHandlers(db)
  const driveBackup = registerBackupHandlers(db)
  registerCustomerDisplayHandlers(db)
  registerReportEmailHandlers(db)
  registerReportCsvExportHandlers(db)
  registerDangerZoneHandlers(db)
  registerBlisterHandlers(db)
  registerLicenseHandlers(db)
  registerSupportHandlers(db)
  registerOrderingHandlers(db)
  return driveBackup
}
