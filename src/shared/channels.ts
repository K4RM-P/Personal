export const IPC = {
  FEATURE_FLAG_GET_ALL: 'featureFlag:getAll',
  FEATURE_FLAG_UPSERT: 'featureFlag:upsert',

  // Product & Inventory Channels (Stage 2)
  PRODUCT_GET_ALL: 'product:getAll',
  PRODUCT_SEARCH: 'product:search',
  PRODUCT_CREATE: 'product:create',
  PRODUCT_UPDATE: 'product:update',
  PRODUCT_DELETE: 'product:delete',
  PRODUCT_BULK_IMPORT: 'product:bulkImport',
  PRODUCT_GET_BY_BARCODE: 'product:getByBarcode',

  // Blister Pack Channels
  BLISTER_LIST: 'blister:list',
  BLISTER_CREATE: 'blister:create',
  BLISTER_UPDATE: 'blister:update',
  BLISTER_DELETE: 'blister:delete',
  BLISTER_GET_PENDING_FOR_CUSTOMER: 'blister:getPendingForCustomer',
  BLISTER_DISPENSE: 'blister:dispense',

  // Barcode Scanner Channels (Stage 3)
  BARCODE_SCAN: 'barcode:scan',

  // Pricing Tiers Channels (Stage 2)
  PRICING_TIER_GET_ALL: 'pricingTier:getAll',
  PRICING_TIER_SAVE_ALL: 'pricingTier:saveAll',
  PRICING_TIER_PREVIEW_IMPACT: 'pricingTier:previewImpact',

  // Transaction & Checkout Channels (Stage 1)
  TRANSACTION_CREATE: 'transaction:create',
  TRANSACTION_PARK: 'transaction:park',
  TRANSACTION_VOID: 'transaction:void',
  TRANSACTION_REFUND_TAB: 'transaction:refundTab',
  TRANSACTION_GET_DETAIL: 'transaction:getDetail',

  // Customer profiles, credit ledger, and loyalty points
  CUSTOMER_SEARCH: 'customer:search',
  CUSTOMER_GET: 'customer:get',
  CUSTOMER_CREATE: 'customer:create',
  CUSTOMER_UPDATE: 'customer:update',
  CUSTOMER_DUPLICATE_PHONE: 'customer:duplicatePhone',
  CUSTOMER_ADD_FUNDS: 'customer:addFunds',
  CUSTOMER_ADJUST_CREDIT: 'customer:adjustCredit',
  CUSTOMER_ADJUST_POINTS: 'customer:adjustPoints',
  CUSTOMER_GET_CREDIT_SETTINGS: 'customer:getCreditSettings',
  CUSTOMER_SAVE_CREDIT_SETTINGS: 'customer:saveCreditSettings',
  CUSTOMER_EXPORT_DATA: 'customer:exportData',
  CUSTOMER_DELETE_DATA: 'customer:deleteData',
  CUSTOMER_GET_DEBT_BREAKDOWN: 'customer:getDebtBreakdown',
  CUSTOMER_IMPORT_CSV: 'customer:importCsv',

  // Receipt Printing Channels (Stage 4)
  RECEIPT_PRINT: 'receipt:print',
  RECEIPT_TEST_NETWORK: 'receipt:testNetwork',
  RECEIPT_LIST_PRINTERS: 'receipt:listPrinters',
  RECEIPT_PREVIEW: 'receipt:preview',
  RECEIPT_EXPORT: 'receipt:export',
  RECEIPT_SAVE_PDF: 'receipt:savePdf',

  // Payment Channels (Stage 5)
  PAYMENT_CHARGE: 'payment:charge',
  PAYMENT_REFUND: 'payment:refund',
  PAYMENT_VOID: 'payment:void',
  PAYMENT_GET_READER_STATUS: 'payment:getReaderStatus',
  TERMINAL_CHARGE: 'terminal:charge',
  TERMINAL_CANCEL: 'terminal:cancel',
  TERMINAL_RESOLVE: 'terminal:resolve',
  TERMINAL_MANUAL_RESOLVE: 'terminal:manualResolve',
  TERMINAL_UNRESOLVED: 'terminal:unresolved',
  TERMINAL_REFUND: 'terminal:refund',
  TERMINAL_VOID: 'terminal:void',
  TERMINAL_REVERSE: 'terminal:reverse',
  TERMINAL_PAIR: 'terminal:pair',
  TERMINAL_TEST: 'terminal:test',
  TERMINAL_GET_CONFIG: 'terminal:getConfig',
  TERMINAL_SAVE_CONFIG: 'terminal:saveConfig',
  TERMINAL_OAUTH_CONNECT: 'terminal:oauthConnect',
  TERMINAL_OAUTH_CHECK: 'terminal:oauthCheck',
  TERMINAL_STATUS_EVENT: 'terminal:status',

  // McKesson Catalogue Channels
  CATALOG_PICK_FILE: 'catalog:pickFile',
  CATALOG_START_IMPORT: 'catalog:startImport',
  CATALOG_COMMIT_IMPORT: 'catalog:commitImport',
  CATALOG_DISCARD_IMPORT: 'catalog:discardImport',
  CATALOG_ROLLBACK: 'catalog:rollback',
  CATALOG_GET_STATUS: 'catalog:getStatus',
  CATALOG_SEARCH: 'catalog:search',
  CATALOG_SCAN_LOOKUP: 'catalog:scanLookup',
  CATALOG_GET_DEALS: 'catalog:getDeals',
  CATALOG_PROMOTE: 'catalog:promote',
  CATALOG_PROMOTE_ALL: 'catalog:promoteAll',
  CATALOG_GET_PROVINCE: 'catalog:getProvince',
  CATALOG_SET_PROVINCE: 'catalog:setProvince',
  /** main -> renderer stream */
  CATALOG_IMPORT_PROGRESS: 'catalog:importProgress',
  /** Upload a WEBCAT file, commit it, and auto-promote all items to inventory. */
  CATALOG_AUTO_IMPORT: 'catalog:autoImport',

  // Settings Channels
  SETTINGS_GET_PRINTER: 'settings:getPrinter',
  SETTINGS_SAVE_PRINTER: 'settings:savePrinter',
  SETTINGS_GET_STORE: 'settings:getStore',
  SETTINGS_SAVE_STORE: 'settings:saveStore',
  SETTINGS_UPLOAD_LOGO: 'settings:uploadLogo',
  SETTINGS_REMOVE_LOGO: 'settings:removeLogo',
  SETTINGS_UPLOAD_RECEIPT_TEMPLATE: 'settings:uploadReceiptTemplate',
  SETTINGS_CLEAR_RECEIPT_TEMPLATE: 'settings:clearReceiptTemplate',
  SETTINGS_SET_USE_CUSTOM_RECEIPT_TEMPLATE: 'settings:setUseCustomReceiptTemplate',
  SETTINGS_GET_PAYMENT: 'settings:getPayment',
  SETTINGS_SAVE_PAYMENT: 'settings:savePayment',
  SETTINGS_GET_CHECKOUT: 'settings:getCheckout',
  SETTINGS_SAVE_CHECKOUT: 'settings:saveCheckout',
  SETTINGS_GET_IDLE_TIMEOUT: 'settings:getIdleTimeout',
  SETTINGS_SAVE_IDLE_TIMEOUT: 'settings:saveIdleTimeout',
  SETTINGS_GET_DISPLAY_DENSITY: 'settings:getDisplayDensity',
  SETTINGS_SAVE_DISPLAY_DENSITY: 'settings:saveDisplayDensity',

  // Auth & user management channels
  AUTH_LOGIN: 'auth:login',
  AUTH_LOGOUT: 'auth:logout',
  AUTH_GET_CURRENT_USER: 'auth:getCurrentUser',
  AUTH_CHECK_FIRST_BOOT: 'auth:checkFirstBoot',
  AUTH_SETUP_FIRST_MANAGER: 'auth:setupFirstManager',
  USER_LIST: 'user:list',
  USER_CREATE: 'user:create',
  USER_UPDATE: 'user:update',
  USER_DELETE: 'user:delete',
  /** Manager re-authentication for privileged in-checkout actions (refunds). Does not change the active session. */
  AUTH_VERIFY_MANAGER: 'auth:verifyManager',

  // Refund system (manager-only, authenticated)
  REFUND_SEARCH_SALES: 'refund:searchSales',
  REFUND_GET_SALE_DETAILS: 'refund:getSaleDetails',
  REFUND_PROCESS: 'refund:process',

  // Compliance & ledger channels (Stage 6/8)
  COMPLIANCE_SEARCH_RX: 'compliance:searchRx',
  COMPLIANCE_GET_AGING_RX: 'compliance:getAgingRx',
  COMPLIANCE_LOG_EVENT: 'compliance:logEvent',
  COMPLIANCE_GET_AUDIT_LOG: 'compliance:getAuditLog',
  COMPLIANCE_EXPORT_AUDIT_LOG: 'compliance:exportAuditLog',
  COMPLIANCE_CAPTURE_SIGNATURE: 'compliance:captureSignature',
  COMPLIANCE_PSE_VALIDATE: 'compliance:pseValidate',
  COMPLIANCE_DSCSA_SCAN: 'compliance:dscsaScan',
  COMPLIANCE_FSA_HSA_CHECK: 'compliance:fsaHsaCheck',

  // Customer ledger / reports
  CUSTOMER_LEDGER_GET: 'customerLedger:get',
  CUSTOMER_LEDGER_POST: 'customerLedger:post',
  REPORTS_GET_DASHBOARD: 'reports:getDashboard',
  REPORTS_GET_SALES_SUMMARY: 'reports:getSalesSummary',
  REPORTS_GET_TOP_ITEMS: 'reports:getTopItems',
  REPORTS_GET_SLOW_ITEMS: 'reports:getSlowItems',
  REPORTS_GET_DAILY_SALES: 'reports:getDailySales',
  REPORTS_GET_SALES_BY_TENDER: 'reports:getSalesByTender',
  REPORTS_GET_CASHIER_TOTALS: 'reports:getCashierTotals',
  REPORTS_GET_INVENTORY_VALUATION: 'reports:getInventoryValuation',
  REPORTS_GET_CREDIT_HEALTH: 'reports:getCreditHealth',
  REPORTS_GET_ALERTS: 'reports:getAlerts',
  REPORTS_GET_CUSTOMER_ACTIVITY: 'reports:getCustomerActivity',
  REPORTS_GET_CUSTOMER_DEBT: 'reports:getCustomerDebt',
  REPORTS_GET_COMPLETE_PRODUCT_SALES: 'reports:getCompleteProductSales',
  REPORTS_EXPORT_CSV: 'reports:exportCsv',
  REPORTS_EXPORT_XLSX: 'reports:exportXlsx',

  // Scheduled report-digest emails
  REPORT_EMAIL_GET_SETTINGS: 'reportEmail:getSettings',
  REPORT_EMAIL_SAVE_SETTINGS: 'reportEmail:saveSettings',
  REPORT_EMAIL_SEND_TEST: 'reportEmail:sendTest',

  // Scheduled Complete Products Sales Report CSV auto-export
  REPORT_CSV_EXPORT_GET_SETTINGS: 'reportCsvExport:getSettings',
  REPORT_CSV_EXPORT_SAVE_SETTINGS: 'reportCsvExport:saveSettings',
  REPORT_CSV_EXPORT_PICK_FOLDER: 'reportCsvExport:pickFolder',
  REPORT_CSV_EXPORT_RUN_NOW: 'reportCsvExport:runNow',

  // Data Backup System (docs/data-backup-system-spec.md)
  BACKUP_GET_EXTERNAL_DRIVES: 'backup:getExternalDrives',
  BACKUP_PICK_FOLDER: 'backup:pickFolder',
  BACKUP_RUN: 'backup:run',
  BACKUP_GET_LAST: 'backup:getLast',
  BACKUP_OPEN_FOLDER: 'backup:openFolder',
  BACKUP_GET_PROMPT_ON_LOGOUT: 'backup:getPromptOnLogout',
  BACKUP_SAVE_PROMPT_ON_LOGOUT: 'backup:savePromptOnLogout',
  BACKUP_GET_DRIVE_PATH: 'backup:getDrivePath',
  BACKUP_SAVE_DRIVE_PATH: 'backup:saveDrivePath',
  BACKUP_LIST_RESTORABLE: 'backup:listRestorable',
  BACKUP_RESTORE: 'backup:restore',
  BACKUP_RELAUNCH: 'backup:relaunch',
  BACKUP_DRIVE_CONNECT: 'backup:drive:connect',
  BACKUP_DRIVE_DISCONNECT: 'backup:drive:disconnect',
  BACKUP_DRIVE_GET_STATUS: 'backup:drive:getStatus',
  BACKUP_DRIVE_SAVE_SETTINGS: 'backup:drive:saveSettings',
  BACKUP_DRIVE_RUN_NOW: 'backup:drive:runNow',

  // Danger zone — irreversible full-store reset (Settings, very bottom of page)
  DANGER_ZONE_DELETE_ALL_DATA: 'dangerZone:deleteAllData',

  // Auto-update (B4/B5)
  UPDATE_CHECK_NOW: 'update:checkNow',
  UPDATE_INSTALL_NOW: 'update:installNow',
  UPDATE_GET_STATUS: 'update:getStatus',
  UPDATE_STATUS_CHANGED: 'update:statusChanged',
  UPDATE_GET_OVERVIEW: 'update:getOverview',
  UPDATE_SET_SETTINGS: 'update:setSettings',
  UPDATE_TAKE_TOAST: 'update:takeToast',
  APP_GET_VERSION: 'app:getVersion',

  // Customer-facing display (second screen)
  CUSTOMER_DISPLAY_PUSH: 'customer-display:push',
  CUSTOMER_DISPLAY_UPDATE: 'customer-display:update',
  CUSTOMER_DISPLAY_SLIDES: 'customer-display:slides',
  CUSTOMER_DISPLAY_SETTINGS: 'customer-display:settings',
  CUSTOMER_DISPLAY_GET_SLIDES: 'customerDisplay:getSlides',
  CUSTOMER_DISPLAY_SAVE_SLIDES: 'customerDisplay:saveSlides',
  CUSTOMER_DISPLAY_DELETE_SLIDE: 'customerDisplay:deleteSlide',
  CUSTOMER_DISPLAY_GET_SETTINGS: 'customerDisplay:getSettings',
  CUSTOMER_DISPLAY_SAVE_SETTINGS: 'customerDisplay:saveSettings',
  CUSTOMER_DISPLAY_UPLOAD_SLIDE_IMAGE: 'customerDisplay:uploadSlideImage',
  CUSTOMER_DISPLAY_UPLOAD_SLIDE_VIDEO: 'customerDisplay:uploadSlideVideo',

  // Licensing (see docs/license-and-support.md)
  LICENSE_GET_STATUS: 'license:getStatus',
  LICENSE_ACTIVATE: 'license:activate',
  LICENSE_CHECK_NOW: 'license:checkNow',
  LICENSE_SET_PORTAL_URL: 'license:setPortalUrl',
  LICENSE_STATUS_CHANGED: 'license:statusChanged',
  // Renderer tells main a sale is being built / has finished, so license checks defer
  // and an in-progress sale is allowed to finish even if the license flips to restricted.
  SALE_SET_IN_PROGRESS: 'sale:setInProgress',

  // Report a problem
  SUPPORT_COLLECT_DIAGNOSTICS: 'support:collectDiagnostics',
  SUPPORT_SUBMIT: 'support:submit',
  SUPPORT_QUEUE_STATUS: 'support:queueStatus',
  SUPPORT_OPEN_REQUESTED: 'support:openRequested'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]
