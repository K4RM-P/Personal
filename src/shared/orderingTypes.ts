/** DTOs shared by the ordering IPC handlers (main) and the ordering screens (renderer). */
import type { InvoiceLine, InvoiceMatchResult, PoStatus } from './ordering'

export type AdapterStatus = 'READY' | 'NEEDS_CREDENTIALS' | 'NEEDS_SPEC'

export interface AdapterCapabilitiesDTO {
  key: string
  label: string
  status: AdapterStatus
  statusDetail: string
  canSend: boolean
  canCheckStatus: boolean
  canFetchInvoices: boolean
  canFetchCatalogue: boolean
  requiresLicenceForControlled: boolean
  warnings: string[]
}

export interface SupplierDTO {
  id: number
  code: string
  name: string
  kind: string
  orderingMethod: string
  active: boolean
  autoSendEnabled: boolean
  autoSendMaxOrderCents: number
  autoSendMaxLineQty: number
  leadTimeDays: number
  settings: Record<string, unknown>
  secretsSet: Record<string, boolean>
  capabilities: AdapterCapabilitiesDTO
}

export interface SupplierPatchDTO {
  name?: string
  orderingMethod?: string
  active?: boolean
  autoSendEnabled?: boolean
  autoSendMaxOrderCents?: number
  autoSendMaxLineQty?: number
  leadTimeDays?: number
  settings?: Record<string, unknown>
  secrets?: Partial<Record<'accountNumber' | 'password' | 'apiKey' | 'licenceNumber', string>>
}

export interface SupplierItemDTO {
  id: number
  supplierId: number
  productId: number
  supplierItemNumber: string
  upc: string | null
  description: string
  packSize: number
  costCents: number
  supplierRetailCents: number | null
  useSupplierRetail: boolean
  isPreferred: boolean
  isControlled: boolean
  discontinued: boolean
  product: { id: number; name: string; sku: string; barcode: string | null }
}

export interface SuggestionLineDTO {
  productId: number
  name: string
  sku: string
  barcode: string | null
  supplierId: number
  supplierItemId: number
  supplierItemNumber: string
  upc: string | null
  onHand: number
  onOrder: number
  sold7: number
  sold28: number
  mode: string
  minQty: number
  maxQty: number
  packSize: number
  suggestedQty: number
  unitCostCents: number
  lineTotalCents: number
}
export interface SuggestionGroupDTO {
  supplierId: number
  supplierName: string
  lines: SuggestionLineDTO[]
  totalCents: number
}
export interface SuggestionResultDTO {
  groups: SuggestionGroupDTO[]
  excluded: { productId: number; name: string; reason: string }[]
  unlinked: { productId: number; name: string }[]
}

export interface StockoutRequestDTO {
  id: number
  productId: number | null
  productName: string
  note: string
  qty: number
  status: string
  requestedBy: string
  createdAt: Date
}

export interface RuleRowDTO {
  id: number
  name: string
  sku: string
  categoryCode: string | null
  currentOnHand: number
  isControlled: boolean
  dinOrderingAllowed: boolean
  reorderRule: { mode: string; minQty: number; maxQty: number; enabled: boolean } | null
  supplierItems: { supplierId: number; isPreferred: boolean; supplierItemNumber: string }[]
}
export interface RuleFilterDTO {
  search?: string
  categoryCode?: string
  supplierId?: number
}
export interface RuleProposalDTO {
  productId: number
  name: string
  unitsSold: number
  minQty: number
  maxQty: number
  hasRule: boolean
}

export interface PoLineDTO {
  id: number
  productId: number
  supplierItemId: number
  supplierItemNumber: string
  upc: string | null
  description: string
  qtyOrdered: number
  packSize: number
  unitCostCents: number
  lineTotalCents: number
  qtyReceived: number
  qtyBackordered: number
  isControlled: boolean
  closedShort: boolean
}
export interface PoDTO {
  id: number
  poNumber: string
  supplierId: number
  supplierName: string
  orderingMethod: string
  status: PoStatus
  source: string
  totalCents: number
  notes: string
  sendMethod: string | null
  supplierReference: string | null
  failureReason: string | null
  createdAt: Date
  sentAt: Date | null
  lines: PoLineDTO[]
}
export interface PoRowDTO {
  id: number
  poNumber: string
  supplierName: string
  status: PoStatus
  source: string
  totalCents: number
  lineCount: number
  createdAt: Date
}

export interface PoExportDTO {
  csv: string
  csvFilename: string
  quickOrder: string
}

export interface ReceiveLineDTO {
  poLineId: number
  qty: number
  shortAction?: 'BACKORDER' | 'CLOSE'
}

export type FieldRefDTO = { col: number } | { start: number; len: number }
export interface TabularMappingDTO {
  format: 'csv' | 'fixed'
  delimiter?: string
  hasHeader?: boolean
  encoding?: 'utf8' | 'latin1'
  fields: Partial<Record<string, FieldRefDTO>>
}

export interface FilePeekDTO {
  path: string
  filename: string
  lines: string[]
}

export interface InvoicePreviewDTO {
  invoiceNumber: string
  fileHash: string
  declaredTotalCents: number
  rejected: number
  lineTotalMismatches: number
  lines: InvoiceLine[]
  duplicate: string | null
  match: InvoiceMatchResult
  priceChanges: {
    supplierItemId: number
    productId: number
    name: string
    itemNumber: string
    supplierCost: { from: number; to: number } | null
    productCost: { from: number; to: number } | null
    productPrice: { from: number; to: number; reason: 'MARKUP' | 'SUPPLIER_RETAIL' } | null
    retailFromInvoice: number | null
  }[]
  computedTotalCents: number
  totalsMatch: boolean | null
}

export interface CataloguePreviewDTO {
  batchId: number
  totalRows: number
  rejectedRows: number
  newItems: number
  priceChanged: number
  unchanged: number
  missingFromFile: number
  linkable: number
  sample: { itemNumber: string; description: string; costCents: number }[]
}

export interface OrderingSettingsDTO {
  velocityWindowDays: number
  safetyDays: number
  cycleDays: number
  cheapestSupplier: boolean
  suggestTime: string
  trackStockOnSale: boolean
}

export interface OrderingDashboardDTO {
  drafts: number
  ordersOut: number
  backorders: number
}

export interface OrderingNoticeDTO {
  at: string
  text: string
}

export type OrderingReportName =
  'openPos' | 'backorders' | 'purchases' | 'costChanges' | 'stockValue' | 'overstock' | 'lostSales'
