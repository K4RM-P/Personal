import type { InvoiceLine } from '../../../shared/ordering'

export type AdapterStatus = 'READY' | 'NEEDS_CREDENTIALS' | 'NEEDS_SPEC'

export interface AdapterCapabilities {
  key: string
  label: string
  status: AdapterStatus
  statusDetail: string
  canSend: boolean
  canCheckStatus: boolean
  canFetchInvoices: boolean
  canFetchCatalogue: boolean
  /** True when this supplier needs the pharmacist licence number to order controlled items. */
  requiresLicenceForControlled: boolean
  warnings: string[]
}

export interface AdapterSupplier {
  id: number
  code: string
  name: string
  kind: string
  settings: Record<string, unknown>
  /** which secrets are set (never their values) */
  has: (name: 'accountNumber' | 'password' | 'apiKey' | 'licenceNumber') => boolean
  secret: (name: 'accountNumber' | 'password' | 'apiKey' | 'licenceNumber') => Promise<string>
}

export interface PoLineForAdapter {
  supplierItemNumber: string
  upc: string | null
  description: string
  qtyOrdered: number
  unitCostCents: number
  isControlled: boolean
}
export interface PoForAdapter {
  poNumber: string
  createdAt: Date
  lines: PoLineForAdapter[]
  totalCents: number
  notes: string
}

export interface BuiltOrder {
  filename: string
  contentType: string
  content: string
}

/** Outcome of a send. UNKNOWN = it may have reached the supplier: never auto-retry. */
export type SendOutcome =
  | { outcome: 'SENT'; reference?: string }
  | { outcome: 'FAILED'; reason: string }
  | { outcome: 'UNKNOWN'; reason: string }

export interface FetchedInvoice {
  invoiceNumber: string
  poNumber?: string
  lines: InvoiceLine[]
  totalCents: number
  raw: string
}
export interface CatalogueRow {
  itemNumber: string
  description: string
  upc?: string | null
  costCents: number
  retailCents?: number | null
  packSize?: number
  din?: string | null
}

export interface SupplierAdapter {
  key: string
  capabilities(s: AdapterSupplier): AdapterCapabilities
  buildOrder(po: PoForAdapter, s: AdapterSupplier): BuiltOrder
  send(po: PoForAdapter, s: AdapterSupplier): Promise<SendOutcome>
  checkStatus(
    po: PoForAdapter,
    s: AdapterSupplier
  ): Promise<{ status: 'ACKNOWLEDGED' | 'UNKNOWN' | 'NOT_FOUND'; detail?: string }>
  fetchInvoices(since: Date, s: AdapterSupplier): Promise<FetchedInvoice[]>
  fetchCatalogue(s: AdapterSupplier): Promise<CatalogueRow[]>
}
