import { PrismaClient } from '@prisma/client'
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
import { registerCustomerDisplayHandlers } from './customerDisplayHandlers'
import { registerReportEmailHandlers } from './reportEmailHandlers'
import { registerReportCsvExportHandlers } from './reportCsvExportHandlers'
import { registerDangerZoneHandlers } from './dangerZoneHandlers'
import { registerBlisterHandlers } from './blisterHandlers'
import { registerLicenseHandlers } from './licenseHandlers'
import { registerSupportHandlers } from './supportHandlers'
import { registerOrderingHandlers } from './orderingHandlers'

export function registerAllHandlers(db: PrismaClient): void {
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
  registerBackupHandlers(db)
  registerCustomerDisplayHandlers(db)
  registerReportEmailHandlers(db)
  registerReportCsvExportHandlers(db)
  registerDangerZoneHandlers(db)
  registerBlisterHandlers(db)
  registerLicenseHandlers()
  registerSupportHandlers(db)
  registerOrderingHandlers(db)
}
