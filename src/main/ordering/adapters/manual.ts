import { csvEscape, formatQuickOrder } from '../exports'
import type { AdapterCapabilities, PoForAdapter, SupplierAdapter } from './types'
import { OrderingError } from '../types'

/** Works today for every supplier: CSV / PDF / quick-order list, then the user marks it sent. */
export const manualAdapter: SupplierAdapter = {
  key: 'manual',
  capabilities(): AdapterCapabilities {
    return {
      key: 'manual',
      label: 'Manual / export',
      status: 'READY',
      statusDetail:
        'Export the order (PDF, CSV or quick-order list), place it with the supplier, then mark it sent.',
      canSend: false,
      canCheckStatus: false,
      canFetchInvoices: false,
      canFetchCatalogue: false,
      requiresLicenceForControlled: false,
      warnings: []
    }
  },
  buildOrder(po: PoForAdapter) {
    const rows = [
      ['Supplier item number', 'UPC', 'Description', 'Quantity'].join(','),
      ...po.lines.map((l) =>
        [l.supplierItemNumber, l.upc ?? '', l.description, l.qtyOrdered].map(csvEscape).join(',')
      )
    ]
    return {
      filename: `${po.poNumber}.csv`,
      contentType: 'text/csv',
      content: rows.join('\r\n') + '\r\n'
    }
  },
  async send() {
    throw new OrderingError(
      'This supplier is ordered manually: export the order, then mark it sent.'
    )
  },
  async checkStatus() {
    return { status: 'UNKNOWN' as const, detail: 'Manual suppliers have no status feed.' }
  },
  async fetchInvoices() {
    return []
  },
  async fetchCatalogue() {
    return []
  }
}
export { formatQuickOrder }
