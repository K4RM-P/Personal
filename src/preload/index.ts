import { contextBridge, ipcRenderer } from 'electron'
import type {
  CataloguePreviewDTO,
  FilePeekDTO,
  InvoicePreviewDTO,
  OrderingDashboardDTO,
  OrderingNoticeDTO,
  OrderingReportName,
  OrderingSettingsDTO,
  PoDTO,
  PoExportDTO,
  PoRowDTO,
  ReceiveLineDTO,
  RuleFilterDTO,
  RuleProposalDTO,
  RuleRowDTO,
  StockoutRequestDTO,
  SuggestionResultDTO,
  SupplierDTO,
  SupplierItemDTO,
  SupplierPatchDTO,
  TabularMappingDTO
} from '../shared/orderingTypes'
import type {
  AttemptDTO,
  TerminalActionResult,
  TerminalChargeInput,
  TerminalConfigViewDTO,
  TerminalOutcomeDTO,
  TerminalSaveInput,
  TerminalStatusEvent
} from '../shared/terminalTypes'
import type { DrawerConfig, DrawerResult, NoSaleOpenRow } from '../shared/drawer'
import { IPC } from '../shared/channels'
import type { SetupState, SetupStatus, PricingMode } from '../shared/setup'
import type {
  ImportFileDTO,
  ImportMapping,
  ImportPreviewDTO,
  ImportResultDTO,
  ImportUndoDTO
} from '../shared/customerImport'
import type {
  CustomerDisplayState,
  CustomerDisplaySlideDTO,
  CustomerDisplaySettingsDTO
} from '../shared/customerDisplay'
import type {
  ReportEmailSettingsDTO,
  SaveReportEmailSettingsInput,
  SendTestReportEmailResult
} from '../shared/reportEmail'
import type {
  ReportCsvExportSettingsDTO,
  SaveReportCsvExportSettingsInput,
  RunReportCsvExportResult
} from '../shared/reportCsvExport'
import type {
  LicenseStatusDto,
  LicenseActivateResult,
  LicenseCheckResult,
  SupportReportInput,
  SupportPreview,
  SupportSubmitResult,
  SupportQueueStatus,
  FeatureFlag,
  Product,
  Customer,
  PricingTier,
  CreateTransactionPayload,
  BulkImportProductInput,
  TransactionWithItems,
  BarcodeScanResult,
  PrintReceiptResult,
  PrinterConfig,
  SystemPrinterInfo,
  StoreInfo,
  UploadLogoResult,
  UploadReceiptTemplateResult,
  ExportReceiptResult,
  ChargeOptions,
  ChargeResult,
  RefundResult,
  VoidResult,
  ReaderStatus,
  PrescriptionRecord,
  ComplianceAuditEntry,
  CustomerLedgerEntry,
  ExternalDrive,
  BackupRunResult,
  BackupLogSummary,
  BackupDestination,
  RestorableBackup,
  RestoreBackupResult,
  DriveBackupEntry,
  DriveBackupStatus,
  DailyBackupStatus,
  SalesSummary,
  TopItemRow,
  SlowItemRow,
  DailySalesRow,
  TenderBreakdownRow,
  CashierTotalRow,
  InventoryValuation,
  CreditHealthSummary,
  AlertsSummary,
  DashboardData,
  CustomerActivityRow,
  CustomerDebtReport,
  CompleteProductSaleRow,
  CheckoutSettings,
  AuthUser,
  LoginResult,
  UserRole,
  VerifyManagerResult,
  SaleSearchResult,
  SaleRefundDetail,
  SaleDateRange,
  PendingRefund,
  ProcessRefundPayload,
  ProcessRefundResult,
  UpdateStatus,
  UpdateOverview,
  UpdateSettings,
  UpdatedToast,
  DebtBreakdown,
  BlisterPack,
  CreateBlisterPackInput,
  UpdateBlisterPackInput,
  ListBlisterPacksFilters,
  DispenseBlisterPackResult
} from '../shared/types'
import type {
  AutoImportResult,
  CatalogCommitResult,
  CatalogDealRow,
  CatalogImportProgress,
  CatalogPreview,
  CatalogScanResult,
  CatalogSearchRow,
  CatalogStatus,
  PromoteAllResult
} from '../shared/catalogTypes'
import type { TierChangePreviewItem } from '../shared/pricingEngine'

const api = {
  setup: {
    getStatus: (): Promise<SetupStatus> => ipcRenderer.invoke(IPC.SETUP_GET_STATUS),
    saveState: (state: SetupState): Promise<SetupState> =>
      ipcRenderer.invoke(IPC.SETUP_SAVE_STATE, state),
    testReceipt: (): Promise<{ success: boolean; message: string }> =>
      ipcRenderer.invoke(IPC.SETUP_TEST_RECEIPT),
    displayCount: (): Promise<number> => ipcRenderer.invoke(IPC.SETUP_DISPLAY_COUNT),
    verifyBackup: (
      backupDir: string
    ): Promise<{ ok: boolean; filesChecked: number; message: string }> =>
      ipcRenderer.invoke(IPC.SETUP_VERIFY_BACKUP, backupDir),
    applyPricing: (input: { mode: PricingMode; tiers: PricingTier[] }): Promise<void> =>
      ipcRenderer.invoke(IPC.SETUP_APPLY_PRICING, input)
  },
  system: {
    openExternal: (url: string): Promise<void> =>
      ipcRenderer.invoke(IPC.SYSTEM_OPEN_EXTERNAL, url)
  },
  practice: {
    get: (): Promise<{ enabled: boolean; sales: number }> => ipcRenderer.invoke(IPC.PRACTICE_GET),
    set: (on: boolean): Promise<{ enabled: boolean; sales: number }> =>
      ipcRenderer.invoke(IPC.PRACTICE_SET, on),
    clear: (): Promise<number> => ipcRenderer.invoke(IPC.PRACTICE_CLEAR)
  },
  customerImport: {
    pick: (): Promise<ImportFileDTO | null> => ipcRenderer.invoke(IPC.IMPORT_PICK),
    preview: (mapping: ImportMapping): Promise<ImportPreviewDTO> =>
      ipcRenderer.invoke(IPC.IMPORT_PREVIEW, mapping),
    commit: (mapping: ImportMapping): Promise<ImportResultDTO> =>
      ipcRenderer.invoke(IPC.IMPORT_COMMIT, mapping),
    last: (): Promise<{
      batchId: number
      fileName: string
      customers: number
      createdAt: string
    } | null> => ipcRenderer.invoke(IPC.IMPORT_LAST),
    undo: (batchId: number): Promise<ImportUndoDTO> =>
      ipcRenderer.invoke(IPC.IMPORT_UNDO, batchId),
    saveTemplate: (): Promise<{ path: string } | null> => ipcRenderer.invoke(IPC.IMPORT_TEMPLATE)
  },
  featureFlag: {
    getAll: (): Promise<FeatureFlag[]> => ipcRenderer.invoke(IPC.FEATURE_FLAG_GET_ALL),
    upsert: (key: string, enabled: boolean): Promise<FeatureFlag> =>
      ipcRenderer.invoke(IPC.FEATURE_FLAG_UPSERT, { key, enabled })
  },
  product: {
    getAll: (): Promise<Product[]> => ipcRenderer.invoke(IPC.PRODUCT_GET_ALL),
    search: (query: string, limit = 50): Promise<Product[]> =>
      ipcRenderer.invoke(IPC.PRODUCT_SEARCH, { query, limit }),
    getByBarcode: (barcode: string): Promise<Product | null> =>
      ipcRenderer.invoke(IPC.PRODUCT_GET_BY_BARCODE, barcode),
    create: (data: {
      sku: string
      name: string
      costCents: number
      priceCents?: number
      barcode?: string
      isPinned?: boolean
      excludeFromCatalog?: boolean
    }): Promise<Product> => ipcRenderer.invoke(IPC.PRODUCT_CREATE, data),
    update: (
      id: number,
      data: {
        sku?: string
        name?: string
        costCents?: number
        priceCents?: number
        barcode?: string
        isPinned?: boolean
      }
    ): Promise<Product> => ipcRenderer.invoke(IPC.PRODUCT_UPDATE, { id, data }),
    delete: (id: number): Promise<Product> => ipcRenderer.invoke(IPC.PRODUCT_DELETE, id),
    bulkImport: (inputs: BulkImportProductInput[]): Promise<{ count: number }> =>
      ipcRenderer.invoke(IPC.PRODUCT_BULK_IMPORT, inputs)
  },
  barcode: {
    scan: (barcode: string): Promise<BarcodeScanResult> =>
      ipcRenderer.invoke(IPC.BARCODE_SCAN, barcode)
  },
  pricingTier: {
    getAll: (): Promise<PricingTier[]> => ipcRenderer.invoke(IPC.PRICING_TIER_GET_ALL),
    saveAll: (tiers: PricingTier[]): Promise<PricingTier[]> =>
      ipcRenderer.invoke(IPC.PRICING_TIER_SAVE_ALL, tiers),
    previewImpact: (
      tiers: PricingTier[]
    ): Promise<{ affectedCount: number; sample: TierChangePreviewItem[] }> =>
      ipcRenderer.invoke(IPC.PRICING_TIER_PREVIEW_IMPACT, tiers)
  },
  transaction: {
    create: (payload: CreateTransactionPayload): Promise<TransactionWithItems> =>
      ipcRenderer.invoke(IPC.TRANSACTION_CREATE, payload),
    void: (id: string, reason: string): Promise<TransactionWithItems> =>
      ipcRenderer.invoke(IPC.TRANSACTION_VOID, { id, reason }),
    getDetail: (id: string): Promise<TransactionWithItems> =>
      ipcRenderer.invoke(IPC.TRANSACTION_GET_DETAIL, id)
  },
  customer: {
    search: (query: string): Promise<Customer[]> => ipcRenderer.invoke(IPC.CUSTOMER_SEARCH, query),
    get: (id: number): Promise<Customer> => ipcRenderer.invoke(IPC.CUSTOMER_GET, id),
    create: (input: {
      firstName: string
      lastName: string
      phone: string
      address: string
      email?: string
      loyaltyEnabled?: boolean
      notes?: string
    }) => ipcRenderer.invoke(IPC.CUSTOMER_CREATE, input),
    update: (
      id: number,
      input: {
        firstName: string
        lastName: string
        phone: string
        address: string
        email?: string
        loyaltyEnabled?: boolean
        notes?: string
      }
    ) => ipcRenderer.invoke(IPC.CUSTOMER_UPDATE, { id, input }),
    findDuplicatePhone: (phone: string, excludeId?: number): Promise<Customer | null> =>
      ipcRenderer.invoke(IPC.CUSTOMER_DUPLICATE_PHONE, { phone, excludeId }),
    addFunds: (customerId: number, amountCents: number, note?: string) =>
      ipcRenderer.invoke(IPC.CUSTOMER_ADD_FUNDS, { customerId, amountCents, note }),
    adjustCredit: (
      customerId: number,
      amountCents: number,
      note: string,
      managerGranted: boolean
    ) =>
      ipcRenderer.invoke(IPC.CUSTOMER_ADJUST_CREDIT, {
        customerId,
        amountCents,
        note,
        managerGranted
      }),
    adjustPoints: (customerId: number, points: number, note: string, managerGranted: boolean) =>
      ipcRenderer.invoke(IPC.CUSTOMER_ADJUST_POINTS, { customerId, points, note, managerGranted }),
    getCreditSettings: (): Promise<{
      loyaltyPointsPerDollar: number
      debtWarningThresholdDays: number
    }> => ipcRenderer.invoke(IPC.CUSTOMER_GET_CREDIT_SETTINGS),
    saveCreditSettings: (input: {
      loyaltyPointsPerDollar: number
      debtWarningThresholdDays: number
    }): Promise<{ loyaltyPointsPerDollar: number; debtWarningThresholdDays: number }> =>
      ipcRenderer.invoke(IPC.CUSTOMER_SAVE_CREDIT_SETTINGS, input),
    exportData: (customerId: number): Promise<{ path: string } | null> =>
      ipcRenderer.invoke(IPC.CUSTOMER_EXPORT_DATA, customerId),
    deleteData: (customerId: number): Promise<Customer> =>
      ipcRenderer.invoke(IPC.CUSTOMER_DELETE_DATA, customerId),
    importCsv: (): Promise<{
      total: number
      imported: number
      skippedDuplicates: number
      skippedNoName: number
    } | null> => ipcRenderer.invoke(IPC.CUSTOMER_IMPORT_CSV),
    getDebtBreakdown: (customerId: number): Promise<DebtBreakdown> =>
      ipcRenderer.invoke(IPC.CUSTOMER_GET_DEBT_BREAKDOWN, customerId)
  },
  receipt: {
    print: (transaction: TransactionWithItems): Promise<PrintReceiptResult> =>
      ipcRenderer.invoke(IPC.RECEIPT_PRINT, transaction),
    testNetwork: (
      ipAddress: string,
      port?: number,
      printerOpts?: Pick<
        PrinterConfig,
        'language' | 'labelWidthMm' | 'labelHeightMm' | 'topMarginMm'
      >
    ): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke(IPC.RECEIPT_TEST_NETWORK, { ipAddress, port, ...printerOpts }),
    listPrinters: (): Promise<SystemPrinterInfo[]> => ipcRenderer.invoke(IPC.RECEIPT_LIST_PRINTERS),
    preview: (): Promise<{ ok: boolean }> => ipcRenderer.invoke(IPC.RECEIPT_PREVIEW),
    export: (): Promise<ExportReceiptResult | null> => ipcRenderer.invoke(IPC.RECEIPT_EXPORT),
    savePdf: (transaction: TransactionWithItems): Promise<ExportReceiptResult | null> =>
      ipcRenderer.invoke(IPC.RECEIPT_SAVE_PDF, transaction)
  },
  payment: {
    charge: (
      amountCents: number,
      orderRef: string,
      options?: ChargeOptions
    ): Promise<ChargeResult> =>
      ipcRenderer.invoke(IPC.PAYMENT_CHARGE, { amountCents, orderRef, options }),
    refund: (transactionId: string, amountCents?: number): Promise<RefundResult> =>
      ipcRenderer.invoke(IPC.PAYMENT_REFUND, { transactionId, amountCents }),
    void: (transactionId: string): Promise<VoidResult> =>
      ipcRenderer.invoke(IPC.PAYMENT_VOID, { transactionId }),
    getReaderStatus: (): Promise<ReaderStatus> => ipcRenderer.invoke(IPC.PAYMENT_GET_READER_STATUS)
  },
  terminal: {
    charge: (input: TerminalChargeInput): Promise<TerminalOutcomeDTO> =>
      ipcRenderer.invoke(IPC.TERMINAL_CHARGE, input),
    cancel: (idempotencyKey: string): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke(IPC.TERMINAL_CANCEL, idempotencyKey),
    resolve: (attemptId: number): Promise<TerminalOutcomeDTO> =>
      ipcRenderer.invoke(IPC.TERMINAL_RESOLVE, attemptId),
    manualResolve: (a: {
      attemptId: number
      decision: 'NOT_CHARGED' | 'CHARGED'
      note: string
    }): Promise<TerminalOutcomeDTO> => ipcRenderer.invoke(IPC.TERMINAL_MANUAL_RESOLVE, a),
    unresolved: (): Promise<AttemptDTO[]> => ipcRenderer.invoke(IPC.TERMINAL_UNRESOLVED),
    refund: (a: {
      attemptId: number
      amountCents: number
      reason?: string
    }): Promise<TerminalOutcomeDTO> => ipcRenderer.invoke(IPC.TERMINAL_REFUND, a),
    voidAttempt: (attemptId: number): Promise<TerminalOutcomeDTO> =>
      ipcRenderer.invoke(IPC.TERMINAL_VOID, { attemptId }),
    reverse: (attemptId: number): Promise<TerminalOutcomeDTO> =>
      ipcRenderer.invoke(IPC.TERMINAL_REVERSE, { attemptId }),
    pair: (input: Record<string, string>): Promise<TerminalActionResult> =>
      ipcRenderer.invoke(IPC.TERMINAL_PAIR, input),
    test: (): Promise<{ connected: boolean; label?: string; message?: string }> =>
      ipcRenderer.invoke(IPC.TERMINAL_TEST),
    getConfig: (): Promise<TerminalConfigViewDTO> => ipcRenderer.invoke(IPC.TERMINAL_GET_CONFIG),
    saveConfig: (input: TerminalSaveInput): Promise<TerminalConfigViewDTO> =>
      ipcRenderer.invoke(IPC.TERMINAL_SAVE_CONFIG, input),
    oauthConnect: (provider: 'square' | 'clover'): Promise<TerminalActionResult> =>
      ipcRenderer.invoke(IPC.TERMINAL_OAUTH_CONNECT, provider),
    oauthCheck: (provider: 'square' | 'clover'): Promise<TerminalActionResult> =>
      ipcRenderer.invoke(IPC.TERMINAL_OAUTH_CHECK, provider),
    onStatus: (cb: (e: TerminalStatusEvent) => void): (() => void) => {
      const h = (_: unknown, e: TerminalStatusEvent): void => cb(e)
      ipcRenderer.on(IPC.TERMINAL_STATUS_EVENT, h)
      return () => ipcRenderer.removeListener(IPC.TERMINAL_STATUS_EVENT, h)
    }
  },
  catalog: {
    pickFile: (): Promise<string | null> => ipcRenderer.invoke(IPC.CATALOG_PICK_FILE),
    startImport: (filePath: string): Promise<CatalogPreview> =>
      ipcRenderer.invoke(IPC.CATALOG_START_IMPORT, filePath),
    commitImport: (batchId: number, confirmations?: string[]): Promise<CatalogCommitResult> =>
      ipcRenderer.invoke(IPC.CATALOG_COMMIT_IMPORT, { batchId, confirmations }),
    discardImport: (batchId: number): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke(IPC.CATALOG_DISCARD_IMPORT, batchId),
    rollback: (): Promise<CatalogCommitResult> => ipcRenderer.invoke(IPC.CATALOG_ROLLBACK),
    getStatus: (): Promise<CatalogStatus> => ipcRenderer.invoke(IPC.CATALOG_GET_STATUS),
    search: (
      query: string,
      province?: string | null,
      limit?: number
    ): Promise<CatalogSearchRow[]> =>
      ipcRenderer.invoke(IPC.CATALOG_SEARCH, { query, province, limit }),
    scanLookup: (barcode: string): Promise<CatalogScanResult> =>
      ipcRenderer.invoke(IPC.CATALOG_SCAN_LOOKUP, barcode),
    getDeals: (catalogProductId: number): Promise<CatalogDealRow[]> =>
      ipcRenderer.invoke(IPC.CATALOG_GET_DEALS, catalogProductId),
    promote: (
      catalogProductId: number,
      priceCentsOverride?: number
    ): Promise<{
      productId: number
      created: boolean
      priceCents: number
      costCents: number
      listPriceCents: number
      barcodeSkipped: boolean
      pricePinnedForZeroCost: boolean
    }> => ipcRenderer.invoke(IPC.CATALOG_PROMOTE, { catalogProductId, priceCentsOverride }),
    promoteAll: (): Promise<PromoteAllResult> => ipcRenderer.invoke(IPC.CATALOG_PROMOTE_ALL),
    autoImport: (filePath: string): Promise<AutoImportResult> =>
      ipcRenderer.invoke(IPC.CATALOG_AUTO_IMPORT, filePath),
    getProvince: (): Promise<string> => ipcRenderer.invoke(IPC.CATALOG_GET_PROVINCE),
    setProvince: (province: string): Promise<string> =>
      ipcRenderer.invoke(IPC.CATALOG_SET_PROVINCE, province),
    /** Subscribe to streaming import progress. Returns an unsubscribe function. */
    onImportProgress: (callback: (progress: CatalogImportProgress) => void): (() => void) => {
      const listener = (_e: unknown, progress: CatalogImportProgress): void => callback(progress)
      ipcRenderer.on(IPC.CATALOG_IMPORT_PROGRESS, listener)
      return () => ipcRenderer.removeListener(IPC.CATALOG_IMPORT_PROGRESS, listener)
    }
  },
  drawer: {
    getConfig: (): Promise<DrawerConfig> => ipcRenderer.invoke(IPC.DRAWER_GET_CONFIG),
    saveConfig: (config: Partial<DrawerConfig>): Promise<DrawerConfig> =>
      ipcRenderer.invoke(IPC.DRAWER_SAVE_CONFIG, config),
    test: (override?: Partial<DrawerConfig>): Promise<DrawerResult> =>
      ipcRenderer.invoke(IPC.DRAWER_TEST, override),
    noSale: (args: { managerId: number; reason?: string }): Promise<DrawerResult> =>
      ipcRenderer.invoke(IPC.DRAWER_NO_SALE, args),
    noSaleReport: (from: string, to: string): Promise<NoSaleOpenRow[]> =>
      ipcRenderer.invoke(IPC.DRAWER_NO_SALE_REPORT, { from, to }),
    onFailed: (cb: (message: string) => void): (() => void) => {
      const listener = (_e: unknown, p: { message: string }): void => cb(p.message)
      ipcRenderer.on(IPC.DRAWER_FAILED, listener)
      return () => ipcRenderer.removeListener(IPC.DRAWER_FAILED, listener)
    }
  },
  settings: {
    getPrinter: (): Promise<PrinterConfig> => ipcRenderer.invoke(IPC.SETTINGS_GET_PRINTER),
    savePrinter: (config: PrinterConfig): Promise<PrinterConfig> =>
      ipcRenderer.invoke(IPC.SETTINGS_SAVE_PRINTER, config),
    getStore: (): Promise<StoreInfo> => ipcRenderer.invoke(IPC.SETTINGS_GET_STORE),
    saveStore: (info: StoreInfo): Promise<StoreInfo> =>
      ipcRenderer.invoke(IPC.SETTINGS_SAVE_STORE, info),
    uploadLogo: (): Promise<UploadLogoResult | null> =>
      ipcRenderer.invoke(IPC.SETTINGS_UPLOAD_LOGO),
    removeLogo: (): Promise<{ ok: boolean }> => ipcRenderer.invoke(IPC.SETTINGS_REMOVE_LOGO),
    uploadReceiptTemplate: (): Promise<UploadReceiptTemplateResult | null> =>
      ipcRenderer.invoke(IPC.SETTINGS_UPLOAD_RECEIPT_TEMPLATE),
    clearReceiptTemplate: (): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke(IPC.SETTINGS_CLEAR_RECEIPT_TEMPLATE),
    setUseCustomReceiptTemplate: (enabled: boolean): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke(IPC.SETTINGS_SET_USE_CUSTOM_RECEIPT_TEMPLATE, enabled),
    getPayment: (): Promise<TerminalConfigViewDTO> => ipcRenderer.invoke(IPC.SETTINGS_GET_PAYMENT),
    getCheckout: (): Promise<CheckoutSettings> => ipcRenderer.invoke(IPC.SETTINGS_GET_CHECKOUT),
    saveCheckout: (input: CheckoutSettings): Promise<CheckoutSettings> =>
      ipcRenderer.invoke(IPC.SETTINGS_SAVE_CHECKOUT, input),
    getIdleTimeoutMinutes: (): Promise<number> => ipcRenderer.invoke(IPC.SETTINGS_GET_IDLE_TIMEOUT),
    saveIdleTimeoutMinutes: (minutes: number): Promise<number> =>
      ipcRenderer.invoke(IPC.SETTINGS_SAVE_IDLE_TIMEOUT, minutes),
    getDisplayDensity: (): Promise<number> => ipcRenderer.invoke(IPC.SETTINGS_GET_DISPLAY_DENSITY),
    saveDisplayDensity: (level: number): Promise<number> =>
      ipcRenderer.invoke(IPC.SETTINGS_SAVE_DISPLAY_DENSITY, level)
  },
  compliance: {
    searchRx: (query: string): Promise<PrescriptionRecord[]> =>
      ipcRenderer.invoke(IPC.COMPLIANCE_SEARCH_RX, query),
    getAgingRx: (olderThanDays: number): Promise<PrescriptionRecord[]> =>
      ipcRenderer.invoke(IPC.COMPLIANCE_GET_AGING_RX, olderThanDays),
    logEvent: (
      kind: string,
      summary: string,
      details?: Record<string, unknown>
    ): Promise<ComplianceAuditEntry> =>
      ipcRenderer.invoke(IPC.COMPLIANCE_LOG_EVENT, { kind, summary, details }),
    getAuditLog: (): Promise<ComplianceAuditEntry[]> =>
      ipcRenderer.invoke(IPC.COMPLIANCE_GET_AUDIT_LOG),
    exportAuditLog: (): Promise<{ path: string }> =>
      ipcRenderer.invoke(IPC.COMPLIANCE_EXPORT_AUDIT_LOG),
    captureSignature: (context: string): Promise<{ captured: boolean; dataUrl?: string }> =>
      ipcRenderer.invoke(IPC.COMPLIANCE_CAPTURE_SIGNATURE, context),
    pseValidate: (
      productName: string,
      quantity: number,
      days: number
    ): Promise<{ allowed: boolean; reason?: string }> =>
      ipcRenderer.invoke(IPC.COMPLIANCE_PSE_VALIDATE, { productName, quantity, days }),
    dscsaScan: (barcode: string): Promise<{ ok: boolean; detail?: string }> =>
      ipcRenderer.invoke(IPC.COMPLIANCE_DSCSA_SCAN, barcode),
    fsaHsaCheck: (productName: string): Promise<{ eligible: boolean; reason?: string }> =>
      ipcRenderer.invoke(IPC.COMPLIANCE_FSA_HSA_CHECK, productName)
  },
  customerLedger: {
    get: (customerId: number): Promise<CustomerLedgerEntry[]> =>
      ipcRenderer.invoke(IPC.CUSTOMER_LEDGER_GET, customerId),
    post: (
      customerId: number,
      kind: CustomerLedgerEntry['kind'],
      amountCents: number,
      reference: string,
      notes?: string
    ): Promise<CustomerLedgerEntry> =>
      ipcRenderer.invoke(IPC.CUSTOMER_LEDGER_POST, {
        customerId,
        kind,
        amountCents,
        reference,
        notes
      })
  },
  reports: {
    getDashboard: (): Promise<DashboardData> => ipcRenderer.invoke(IPC.REPORTS_GET_DASHBOARD),
    getSalesSummary: (fromDate: string, toDate: string): Promise<SalesSummary> =>
      ipcRenderer.invoke(IPC.REPORTS_GET_SALES_SUMMARY, { fromDate, toDate }),
    getTopItems: (fromDate: string, toDate: string, limit?: number): Promise<TopItemRow[]> =>
      ipcRenderer.invoke(IPC.REPORTS_GET_TOP_ITEMS, { fromDate, toDate, limit }),
    getSlowItems: (fromDate: string, toDate: string, threshold?: number): Promise<SlowItemRow[]> =>
      ipcRenderer.invoke(IPC.REPORTS_GET_SLOW_ITEMS, { fromDate, toDate, threshold }),
    getDailySales: (fromDate: string, toDate: string): Promise<DailySalesRow[]> =>
      ipcRenderer.invoke(IPC.REPORTS_GET_DAILY_SALES, { fromDate, toDate }),
    getSalesByTender: (fromDate: string, toDate: string): Promise<TenderBreakdownRow[]> =>
      ipcRenderer.invoke(IPC.REPORTS_GET_SALES_BY_TENDER, { fromDate, toDate }),
    getCashierTotals: (fromDate: string, toDate: string): Promise<CashierTotalRow[]> =>
      ipcRenderer.invoke(IPC.REPORTS_GET_CASHIER_TOTALS, { fromDate, toDate }),
    getInventoryValuation: (): Promise<InventoryValuation> =>
      ipcRenderer.invoke(IPC.REPORTS_GET_INVENTORY_VALUATION),
    getCreditHealth: (): Promise<CreditHealthSummary> =>
      ipcRenderer.invoke(IPC.REPORTS_GET_CREDIT_HEALTH),
    getAlerts: (): Promise<AlertsSummary> => ipcRenderer.invoke(IPC.REPORTS_GET_ALERTS),
    getCustomerActivity: (
      fromDate: string,
      toDate: string,
      limit?: number
    ): Promise<CustomerActivityRow[]> =>
      ipcRenderer.invoke(IPC.REPORTS_GET_CUSTOMER_ACTIVITY, { fromDate, toDate, limit }),
    getCustomerDebtReport: (): Promise<CustomerDebtReport> =>
      ipcRenderer.invoke(IPC.REPORTS_GET_CUSTOMER_DEBT),
    getCompleteProductSales: (
      fromDate: string,
      toDate: string
    ): Promise<CompleteProductSaleRow[]> =>
      ipcRenderer.invoke(IPC.REPORTS_GET_COMPLETE_PRODUCT_SALES, { fromDate, toDate })
  },
  backup: {
    getExternalDrives: (): Promise<ExternalDrive[]> =>
      ipcRenderer.invoke(IPC.BACKUP_GET_EXTERNAL_DRIVES),
    pickFolder: (): Promise<string | null> => ipcRenderer.invoke(IPC.BACKUP_PICK_FOLDER),
    run: (
      drivePath: string,
      driveName: string | undefined,
      initiatedByUserId: number
    ): Promise<BackupRunResult> =>
      ipcRenderer.invoke(IPC.BACKUP_RUN, { drivePath, driveName, initiatedByUserId }),
    getLast: (): Promise<BackupLogSummary | null> => ipcRenderer.invoke(IPC.BACKUP_GET_LAST),
    openFolder: (path: string): Promise<void> => ipcRenderer.invoke(IPC.BACKUP_OPEN_FOLDER, path),
    getPromptOnLogout: (): Promise<boolean> => ipcRenderer.invoke(IPC.BACKUP_GET_PROMPT_ON_LOGOUT),
    savePromptOnLogout: (enabled: boolean): Promise<void> =>
      ipcRenderer.invoke(IPC.BACKUP_SAVE_PROMPT_ON_LOGOUT, enabled),
    getDrivePath: (): Promise<BackupDestination | null> =>
      ipcRenderer.invoke(IPC.BACKUP_GET_DRIVE_PATH),
    saveDrivePath: (drivePath: string, driveName: string): Promise<void> =>
      ipcRenderer.invoke(IPC.BACKUP_SAVE_DRIVE_PATH, { drivePath, driveName }),
    /** The daily backup to the chosen USB drive or folder. */
    daily: {
      getStatus: (): Promise<DailyBackupStatus> => ipcRenderer.invoke(IPC.BACKUP_DAILY_GET_STATUS),
      saveSettings: (enabled: boolean, time: string): Promise<DailyBackupStatus> =>
        ipcRenderer.invoke(IPC.BACKUP_DAILY_SAVE_SETTINGS, { enabled, time })
    },
    listRestorable: (drivePath: string): Promise<RestorableBackup[]> =>
      ipcRenderer.invoke(IPC.BACKUP_LIST_RESTORABLE, drivePath),
    restore: (backupDir: string): Promise<RestoreBackupResult> =>
      ipcRenderer.invoke(IPC.BACKUP_RESTORE, { backupDir }),
    relaunch: (): Promise<void> => ipcRenderer.invoke(IPC.BACKUP_RELAUNCH),
    drive: {
      connect: (): Promise<DriveBackupStatus> => ipcRenderer.invoke(IPC.BACKUP_DRIVE_CONNECT),
      disconnect: (): Promise<void> => ipcRenderer.invoke(IPC.BACKUP_DRIVE_DISCONNECT),
      getStatus: (): Promise<DriveBackupStatus> => ipcRenderer.invoke(IPC.BACKUP_DRIVE_GET_STATUS),
      saveSettings: (enabled: boolean, intervalHours: number): Promise<DriveBackupStatus> =>
        ipcRenderer.invoke(IPC.BACKUP_DRIVE_SAVE_SETTINGS, { enabled, intervalHours }),
      runNow: (): Promise<{ fileCount: number }> => ipcRenderer.invoke(IPC.BACKUP_DRIVE_RUN_NOW),
      cancelConnect: (): Promise<void> => ipcRenderer.invoke(IPC.BACKUP_DRIVE_CANCEL_CONNECT),
      /** Starts a backup in the background if automatic backups are on. */
      onLogout: (): Promise<void> => ipcRenderer.invoke(IPC.BACKUP_DRIVE_ON_LOGOUT),
      listBackups: (): Promise<DriveBackupEntry[]> => ipcRenderer.invoke(IPC.BACKUP_DRIVE_LIST),
      /** Downloads, checks and stages a backup. Vantis must restart to finish. */
      restore: (backupId: string): Promise<RestoreBackupResult> =>
        ipcRenderer.invoke(IPC.BACKUP_DRIVE_RESTORE, { backupId })
    }
  },
  dangerZone: {
    deleteAllData: (code: string): Promise<{ ok: boolean; message: string }> =>
      ipcRenderer.invoke(IPC.DANGER_ZONE_DELETE_ALL_DATA, { code })
  },
  auth: {
    checkFirstBoot: (): Promise<boolean> => ipcRenderer.invoke(IPC.AUTH_CHECK_FIRST_BOOT),
    getCurrentUser: (): Promise<AuthUser | null> => ipcRenderer.invoke(IPC.AUTH_GET_CURRENT_USER),
    login: (fullName: string, password: string): Promise<LoginResult> =>
      ipcRenderer.invoke(IPC.AUTH_LOGIN, { fullName, password }),
    logout: (): Promise<void> => ipcRenderer.invoke(IPC.AUTH_LOGOUT),
    setupFirstManager: (fullName: string, password: string): Promise<LoginResult> =>
      ipcRenderer.invoke(IPC.AUTH_SETUP_FIRST_MANAGER, { fullName, password }),
    verifyManager: (fullName: string, password: string): Promise<VerifyManagerResult> =>
      ipcRenderer.invoke(IPC.AUTH_VERIFY_MANAGER, { fullName, password })
  },
  user: {
    list: (): Promise<AuthUser[] | { error: string }> => ipcRenderer.invoke(IPC.USER_LIST),
    create: (input: {
      fullName: string
      password: string
      role: UserRole
    }): Promise<AuthUser | { error: string }> => ipcRenderer.invoke(IPC.USER_CREATE, input),
    update: (
      userId: number,
      role?: UserRole,
      password?: string
    ): Promise<AuthUser | { error: string }> =>
      ipcRenderer.invoke(IPC.USER_UPDATE, { userId, role, password }),
    delete: (userId: number): Promise<{ ok: true } | { error: string }> =>
      ipcRenderer.invoke(IPC.USER_DELETE, userId)
  },
  refund: {
    // `managerId` is the id of whichever manager authenticated for this refund session
    // (either the actually-logged-in user, or one who quick-authenticated via
    // ManagerAuthModal at a cashier terminal — see RefundsScreen). Verified server-side
    // against the real User table before it's trusted for anything beyond "today only".
    searchSales: (
      query?: string,
      range?: SaleDateRange,
      managerId?: number
    ): Promise<SaleSearchResult[]> =>
      ipcRenderer.invoke(IPC.REFUND_SEARCH_SALES, {
        query,
        fromDate: range?.fromDate,
        toDate: range?.toDate,
        managerId
      }),
    getSaleDetails: (transactionId: string, managerId: number): Promise<SaleRefundDetail> =>
      ipcRenderer.invoke(IPC.REFUND_GET_SALE_DETAILS, { transactionId, managerId }),
    process: (payload: ProcessRefundPayload): Promise<ProcessRefundResult> =>
      ipcRenderer.invoke(IPC.REFUND_PROCESS, payload),
    /** E-transfer refunds nobody has marked as sent yet. Managers only. */
    listPending: (): Promise<PendingRefund[]> => ipcRenderer.invoke(IPC.REFUND_LIST_PENDING),
    markSent: (refundId: number): Promise<void> =>
      ipcRenderer.invoke(IPC.REFUND_MARK_SENT, { refundId })
  },
  app: {
    getVersion: (): Promise<string> => ipcRenderer.invoke(IPC.APP_GET_VERSION)
  },
  update: {
    checkNow: (): Promise<UpdateOverview> => ipcRenderer.invoke(IPC.UPDATE_CHECK_NOW),
    installNow: (): Promise<
      { ok: true } | { ok: false; reason: 'sale_in_progress' | 'not_ready' | 'disabled' }
    > => ipcRenderer.invoke(IPC.UPDATE_INSTALL_NOW),
    getStatus: (): Promise<UpdateStatus> => ipcRenderer.invoke(IPC.UPDATE_GET_STATUS),
    getOverview: (): Promise<UpdateOverview> => ipcRenderer.invoke(IPC.UPDATE_GET_OVERVIEW),
    setSettings: (patch: Partial<UpdateSettings>): Promise<UpdateSettings> =>
      ipcRenderer.invoke(IPC.UPDATE_SET_SETTINGS, patch),
    takeToast: (): Promise<UpdatedToast | null> => ipcRenderer.invoke(IPC.UPDATE_TAKE_TOAST),
    /** Subscribe to update status changes. Returns an unsubscribe function. */
    onStatusChanged: (callback: (status: UpdateStatus) => void): (() => void) => {
      const listener = (_e: unknown, status: UpdateStatus): void => callback(status)
      ipcRenderer.on(IPC.UPDATE_STATUS_CHANGED, listener)
      return () => ipcRenderer.removeListener(IPC.UPDATE_STATUS_CHANGED, listener)
    }
  },
  license: {
    getStatus: (): Promise<LicenseStatusDto> => ipcRenderer.invoke(IPC.LICENSE_GET_STATUS),
    activate: (key: string): Promise<LicenseActivateResult> =>
      ipcRenderer.invoke(IPC.LICENSE_ACTIVATE, key),
    checkNow: (): Promise<LicenseCheckResult> => ipcRenderer.invoke(IPC.LICENSE_CHECK_NOW),
    setPortalUrl: (url: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke(IPC.LICENSE_SET_PORTAL_URL, url),
    onStatusChanged: (callback: (status: LicenseStatusDto) => void): (() => void) => {
      const listener = (_e: unknown, status: LicenseStatusDto): void => callback(status)
      ipcRenderer.on(IPC.LICENSE_STATUS_CHANGED, listener)
      return () => ipcRenderer.removeListener(IPC.LICENSE_STATUS_CHANGED, listener)
    }
  },
  sale: {
    /** Tells main a sale is being built (true) or has finished/been abandoned (false). */
    setInProgress: (inProgress: boolean): Promise<void> =>
      ipcRenderer.invoke(IPC.SALE_SET_IN_PROGRESS, inProgress)
  },
  support: {
    collectDiagnostics: (input: SupportReportInput): Promise<SupportPreview> =>
      ipcRenderer.invoke(IPC.SUPPORT_COLLECT_DIAGNOSTICS, input),
    submit: (payload: {
      input: SupportReportInput
      preview?: SupportPreview
    }): Promise<SupportSubmitResult> => ipcRenderer.invoke(IPC.SUPPORT_SUBMIT, payload),
    queueStatus: (): Promise<SupportQueueStatus> => ipcRenderer.invoke(IPC.SUPPORT_QUEUE_STATUS),
    /** Fired when the Help -> Report a problem menu item is chosen. */
    onOpenRequested: (callback: () => void): (() => void) => {
      const listener = (): void => callback()
      ipcRenderer.on(IPC.SUPPORT_OPEN_REQUESTED, listener)
      return () => ipcRenderer.removeListener(IPC.SUPPORT_OPEN_REQUESTED, listener)
    }
  },
  customerDisplay: {
    /** Fire-and-forget state push to the second screen; never blocks checkout. */
    push: (state: CustomerDisplayState): void => ipcRenderer.send(IPC.CUSTOMER_DISPLAY_PUSH, state),
    getSlides: (): Promise<CustomerDisplaySlideDTO[]> =>
      ipcRenderer.invoke(IPC.CUSTOMER_DISPLAY_GET_SLIDES),
    saveSlides: (
      slides: Array<{
        id?: number
        type?: 'TEXT' | 'IMAGE' | 'VIDEO'
        text: string
        imageDataUrl?: string | null
        videoFilePath?: string | null
        durationSeconds?: number | null
      }>
    ): Promise<CustomerDisplaySlideDTO[]> =>
      ipcRenderer.invoke(IPC.CUSTOMER_DISPLAY_SAVE_SLIDES, slides),
    deleteSlide: (id: number): Promise<void> =>
      ipcRenderer.invoke(IPC.CUSTOMER_DISPLAY_DELETE_SLIDE, id),
    uploadSlideImage: (): Promise<{ imageDataUrl: string } | null> =>
      ipcRenderer.invoke(IPC.CUSTOMER_DISPLAY_UPLOAD_SLIDE_IMAGE),
    uploadSlideVideo: (): Promise<{ videoFilePath: string } | null> =>
      ipcRenderer.invoke(IPC.CUSTOMER_DISPLAY_UPLOAD_SLIDE_VIDEO),
    getSettings: (): Promise<CustomerDisplaySettingsDTO> =>
      ipcRenderer.invoke(IPC.CUSTOMER_DISPLAY_GET_SETTINGS),
    saveSettings: (input: {
      enabled: boolean
      slideDurationSeconds: number
      eTransferEmail: string
    }): Promise<CustomerDisplaySettingsDTO> =>
      ipcRenderer.invoke(IPC.CUSTOMER_DISPLAY_SAVE_SETTINGS, input)
  },
  reportEmail: {
    getSettings: (): Promise<ReportEmailSettingsDTO> =>
      ipcRenderer.invoke(IPC.REPORT_EMAIL_GET_SETTINGS),
    saveSettings: (input: SaveReportEmailSettingsInput): Promise<ReportEmailSettingsDTO> =>
      ipcRenderer.invoke(IPC.REPORT_EMAIL_SAVE_SETTINGS, input),
    sendTest: (): Promise<SendTestReportEmailResult> =>
      ipcRenderer.invoke(IPC.REPORT_EMAIL_SEND_TEST)
  },
  reportCsvExport: {
    getSettings: (): Promise<ReportCsvExportSettingsDTO> =>
      ipcRenderer.invoke(IPC.REPORT_CSV_EXPORT_GET_SETTINGS),
    saveSettings: (input: SaveReportCsvExportSettingsInput): Promise<ReportCsvExportSettingsDTO> =>
      ipcRenderer.invoke(IPC.REPORT_CSV_EXPORT_SAVE_SETTINGS, input),
    pickFolder: (): Promise<string | null> => ipcRenderer.invoke(IPC.REPORT_CSV_EXPORT_PICK_FOLDER),
    runNow: (): Promise<RunReportCsvExportResult> =>
      ipcRenderer.invoke(IPC.REPORT_CSV_EXPORT_RUN_NOW)
  },
  ordering: {
    suppliers: (): Promise<SupplierDTO[]> => ipcRenderer.invoke(IPC.ORD_SUPPLIERS_LIST),
    adapters: (): Promise<{ key: string; label: string }[]> =>
      ipcRenderer.invoke(IPC.ORD_ADAPTERS_LIST),
    updateSupplier: (id: number, patch: SupplierPatchDTO): Promise<void> =>
      ipcRenderer.invoke(IPC.ORD_SUPPLIER_UPDATE, id, patch),
    createSupplier: (name: string): Promise<number> =>
      ipcRenderer.invoke(IPC.ORD_SUPPLIER_CREATE, name),
    linkFromWebcat: (supplierId: number): Promise<{ linked: number }> =>
      ipcRenderer.invoke(IPC.ORD_LINK_WEBCAT, supplierId),
    listItems: (f: {
      supplierId?: number
      productId?: number
      search?: string
    }): Promise<SupplierItemDTO[]> => ipcRenderer.invoke(IPC.ORD_ITEMS_LIST, f),
    linkItem: (input: {
      supplierId: number
      productId: number
      supplierItemNumber: string
      upc?: string | null
      description?: string
      packSize?: number
      costCents: number
      supplierRetailCents?: number | null
      isPreferred?: boolean
      isControlled?: boolean
    }): Promise<number> => ipcRenderer.invoke(IPC.ORD_ITEM_LINK, input),
    updateItem: (
      id: number,
      patch: {
        packSize?: number
        isPreferred?: boolean
        useSupplierRetail?: boolean
        isControlled?: boolean
      }
    ): Promise<void> => ipcRenderer.invoke(IPC.ORD_ITEM_UPDATE, id, patch),
    setProductFlags: (
      productId: number,
      flags: { isControlled?: boolean; dinOrderingAllowed?: boolean }
    ): Promise<void> => ipcRenderer.invoke(IPC.ORD_PRODUCT_FLAGS, productId, flags),
    searchProducts: (
      q: string
    ): Promise<{ id: number; name: string; sku: string; barcode: string | null }[]> =>
      ipcRenderer.invoke(IPC.ORD_PRODUCT_SEARCH, q),
    listRules: (f: RuleFilterDTO): Promise<RuleRowDTO[]> =>
      ipcRenderer.invoke(IPC.ORD_RULES_LIST, f),
    upsertRule: (r: {
      productId: number
      mode: 'MINMAX' | 'AUTO'
      minQty: number
      maxQty: number
      enabled?: boolean
    }): Promise<void> => ipcRenderer.invoke(IPC.ORD_RULE_UPSERT, r),
    deleteRule: (productId: number): Promise<void> =>
      ipcRenderer.invoke(IPC.ORD_RULE_DELETE, productId),
    bulkSetRules: (
      filter: RuleFilterDTO,
      rule: { mode: 'MINMAX' | 'AUTO'; minQty: number; maxQty: number }
    ): Promise<{ updated: number }> => ipcRenderer.invoke(IPC.ORD_RULES_BULK, filter, rule),
    suggestRules: (opts: {
      days?: number
      filter?: RuleFilterDTO
      apply?: boolean
      overwrite?: boolean
    }): Promise<RuleProposalDTO[]> => ipcRenderer.invoke(IPC.ORD_RULES_SUGGEST, opts),
    pad: (): Promise<SuggestionResultDTO> => ipcRenderer.invoke(IPC.ORD_PAD),
    createRequest: (input: {
      productId?: number | null
      note?: string
      qty?: number
    }): Promise<void> => ipcRenderer.invoke(IPC.ORD_REQUEST_CREATE, input),
    listRequests: (): Promise<StockoutRequestDTO[]> => ipcRenderer.invoke(IPC.ORD_REQUESTS_LIST),
    updateRequest: (id: number, status: 'ORDERED' | 'DISMISSED'): Promise<void> =>
      ipcRenderer.invoke(IPC.ORD_REQUEST_UPDATE, id, status),
    listPos: (f: { status?: string[]; supplierId?: number }): Promise<PoRowDTO[]> =>
      ipcRenderer.invoke(IPC.ORD_PO_LIST, f),
    getPo: (id: number): Promise<PoDTO> => ipcRenderer.invoke(IPC.ORD_PO_GET, id),
    createPo: (
      supplierId: number,
      lines: { supplierItemId: number; qty: number }[]
    ): Promise<PoDTO> => ipcRenderer.invoke(IPC.ORD_PO_CREATE, supplierId, lines),
    addLine: (poId: number, line: { supplierItemId: number; qty: number }): Promise<void> =>
      ipcRenderer.invoke(IPC.ORD_PO_ADD_LINE, poId, line),
    setLineQty: (lineId: number, qty: number): Promise<void> =>
      ipcRenderer.invoke(IPC.ORD_PO_LINE_QTY, lineId, qty),
    removeLine: (lineId: number): Promise<void> =>
      ipcRenderer.invoke(IPC.ORD_PO_LINE_REMOVE, lineId),
    approve: (id: number): Promise<void> => ipcRenderer.invoke(IPC.ORD_PO_APPROVE, id),
    unapprove: (id: number): Promise<void> => ipcRenderer.invoke(IPC.ORD_PO_UNAPPROVE, id),
    send: (id: number): Promise<{ status: string; message: string }> =>
      ipcRenderer.invoke(IPC.ORD_PO_SEND, id),
    markSent: (id: number, reference?: string): Promise<void> =>
      ipcRenderer.invoke(IPC.ORD_PO_MARK_SENT, id, reference),
    resolveUnknown: (id: number, result: 'SENT' | 'NOT_SENT'): Promise<void> =>
      ipcRenderer.invoke(IPC.ORD_PO_RESOLVE_UNKNOWN, id, result),
    reopenFailed: (id: number): Promise<void> => ipcRenderer.invoke(IPC.ORD_PO_REOPEN, id),
    cancel: (id: number, reason: string): Promise<void> =>
      ipcRenderer.invoke(IPC.ORD_PO_CANCEL, id, reason),
    exportPo: (id: number): Promise<PoExportDTO> => ipcRenderer.invoke(IPC.ORD_PO_EXPORT, id),
    savePoFile: (id: number, kind: 'pdf' | 'csv'): Promise<string | null> =>
      ipcRenderer.invoke(IPC.ORD_PO_SAVE_FILE, id, kind),
    receiveManual: (
      poId: number,
      lines: ReceiveLineDTO[]
    ): Promise<{ receiptId: number; status: string }> =>
      ipcRenderer.invoke(IPC.ORD_RECEIVE_MANUAL, poId, lines),
    pickFile: (title: string): Promise<FilePeekDTO | null> =>
      ipcRenderer.invoke(IPC.ORD_FILE_PICK, title),
    getMapping: (
      kind: 'catalogue' | 'invoice',
      supplierId: number
    ): Promise<TabularMappingDTO | null> =>
      ipcRenderer.invoke(IPC.ORD_MAPPING_GET, kind, supplierId),
    previewInvoice: (i: {
      path: string
      supplierId: number
      poId: number
      mapping: TabularMappingDTO
      invoiceNumber?: string
      remember?: boolean
    }): Promise<InvoicePreviewDTO> => ipcRenderer.invoke(IPC.ORD_INVOICE_PREVIEW, i),
    applyInvoice: (i: {
      path: string
      supplierId: number
      poId: number
      mapping: TabularMappingDTO
      invoiceNumber?: string
      applyCosts: boolean
      shortAction: 'BACKORDER' | 'CLOSE'
    }): Promise<{ receiptId: number; status: string; costChanges: number }> =>
      ipcRenderer.invoke(IPC.ORD_INVOICE_APPLY, i),
    previewCatalogue: (i: {
      supplierId: number
      path: string
      mapping: TabularMappingDTO
      remember?: boolean
    }): Promise<CataloguePreviewDTO> => ipcRenderer.invoke(IPC.ORD_CAT_PREVIEW, i),
    commitCatalogue: (
      batchId: number
    ): Promise<{ costUpdated: number; discontinued: number; linked: number }> =>
      ipcRenderer.invoke(IPC.ORD_CAT_COMMIT, batchId),
    discardCatalogue: (batchId: number): Promise<void> =>
      ipcRenderer.invoke(IPC.ORD_CAT_DISCARD, batchId),
    report: (name: OrderingReportName, range?: { from: string; to: string }): Promise<unknown> =>
      ipcRenderer.invoke(IPC.ORD_REPORT, name, range),
    dashboard: (): Promise<OrderingDashboardDTO> => ipcRenderer.invoke(IPC.ORD_DASHBOARD),
    getSettings: (): Promise<OrderingSettingsDTO> => ipcRenderer.invoke(IPC.ORD_SETTINGS_GET),
    saveSettings: (s: Partial<OrderingSettingsDTO>): Promise<void> =>
      ipcRenderer.invoke(IPC.ORD_SETTINGS_SET, s),
    runSuggestionsNow: (): Promise<{ notice: string }> =>
      ipcRenderer.invoke(IPC.ORD_RUN_SUGGESTIONS),
    lastNotice: (): Promise<OrderingNoticeDTO | null> => ipcRenderer.invoke(IPC.ORD_NOTICE_GET),
    onNotice: (cb: (n: OrderingNoticeDTO) => void): (() => void) => {
      const h = (_: unknown, n: OrderingNoticeDTO): void => cb(n)
      ipcRenderer.on(IPC.ORD_NOTICE_EVENT, h)
      return () => ipcRenderer.removeListener(IPC.ORD_NOTICE_EVENT, h)
    }
  },
  blister: {
    list: (filters?: ListBlisterPacksFilters): Promise<BlisterPack[]> =>
      ipcRenderer.invoke(IPC.BLISTER_LIST, filters ?? {}),
    create: (input: CreateBlisterPackInput): Promise<BlisterPack> =>
      ipcRenderer.invoke(IPC.BLISTER_CREATE, input),
    update: (id: number, input: UpdateBlisterPackInput): Promise<BlisterPack> =>
      ipcRenderer.invoke(IPC.BLISTER_UPDATE, { id, input }),
    delete: (id: number): Promise<void> => ipcRenderer.invoke(IPC.BLISTER_DELETE, id),
    getPendingForCustomer: (customerId: number): Promise<BlisterPack | null> =>
      ipcRenderer.invoke(IPC.BLISTER_GET_PENDING_FOR_CUSTOMER, customerId),
    dispense: (id: number, preparedBy: string): Promise<DispenseBlisterPackResult> =>
      ipcRenderer.invoke(IPC.BLISTER_DISPENSE, { id, preparedBy })
  }
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (see index.d.ts)
  window.api = api
}

export type PosApi = typeof api
