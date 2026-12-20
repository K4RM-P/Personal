import { NeedsSpecError } from '../types'
import { FORMATS } from '../parsers/formatStatus'
import type { AdapterCapabilities, SupplierAdapter } from './types'

/**
 * McKesson PharmaClik order-upload file. The exact Canadian upload format is NOT public and
 * no sample is in samples/mckesson/. Until FORMATS.mckessonOrderUpload.confirmed is true
 * (after reverse-engineering a real file, see docs/ordering/formats/), this adapter refuses.
 */
export const mckessonFileAdapter: SupplierAdapter = {
  key: 'mckesson-file',
  capabilities(): AdapterCapabilities {
    const ok = FORMATS.mckessonOrderUpload.confirmed
    return {
      key: 'mckesson-file',
      label: 'McKesson order file (PharmaClik upload)',
      status: ok ? 'READY' : 'NEEDS_SPEC',
      statusDetail: ok
        ? 'Generates the PharmaClik upload file.'
        : 'Needs spec from supplier: PharmaClik order upload template or a sample file (samples/mckesson/).',
      canSend: false,
      canCheckStatus: false,
      canFetchInvoices: false,
      canFetchCatalogue: false,
      requiresLicenceForControlled: false,
      warnings: ['You still upload the generated file on the PharmaClik site yourself.']
    }
  },
  buildOrder() {
    throw new NeedsSpecError('McKesson PharmaClik order upload format')
  },
  async send() {
    throw new NeedsSpecError('McKesson PharmaClik order upload format')
  },
  async checkStatus() {
    return { status: 'UNKNOWN', detail: 'No status feed for file uploads.' }
  },
  async fetchInvoices() {
    throw new NeedsSpecError('McKesson invoice file format')
  },
  async fetchCatalogue() {
    throw new NeedsSpecError('McKesson price file format (WEBCAT import already exists)')
  }
}
