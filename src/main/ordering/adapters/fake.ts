import { OrderingError } from '../types'
import type { AdapterCapabilities, FetchedInvoice, PoForAdapter, SupplierAdapter } from './types'
import { manualAdapter } from './manual'

/**
 * Demo / test supplier. `allowed` must come from the build (false when packaged), and the
 * factory throws rather than return an adapter in a production build.
 * settings.outcome: 'SENT' (default) | 'FAILED' | 'UNKNOWN'. Records what it "sent".
 */
export const fakeSent: { po: string; at: Date }[] = []

export function createFakeAdapter(allowed: boolean): SupplierAdapter {
  if (!allowed) throw new OrderingError('The fake supplier is not available in production builds.')
  return {
    key: 'fake',
    capabilities(): AdapterCapabilities {
      return {
        key: 'fake',
        label: 'Fake supplier (demo only)',
        status: 'READY',
        statusDetail: 'Demo adapter. Not available in production builds.',
        canSend: true,
        canCheckStatus: true,
        canFetchInvoices: true,
        canFetchCatalogue: false,
        requiresLicenceForControlled: false,
        warnings: ['Nothing is sent to any real supplier.']
      }
    },
    buildOrder: (po, s) => manualAdapter.buildOrder(po, s),
    async send(po: PoForAdapter, s) {
      const outcome = String(s.settings.outcome ?? 'SENT')
      if (outcome === 'FAILED')
        return { outcome: 'FAILED', reason: 'Fake supplier rejected the order' }
      if (outcome === 'UNKNOWN') return { outcome: 'UNKNOWN', reason: 'Fake supplier timed out' }
      fakeSent.push({ po: po.poNumber, at: new Date() })
      return { outcome: 'SENT', reference: `FAKE-${po.poNumber}` }
    },
    async checkStatus(po) {
      return fakeSent.some((s) => s.po === po.poNumber)
        ? { status: 'ACKNOWLEDGED' as const }
        : { status: 'NOT_FOUND' as const }
    },
    async fetchInvoices(): Promise<FetchedInvoice[]> {
      return []
    },
    async fetchCatalogue() {
      return []
    }
  }
}
