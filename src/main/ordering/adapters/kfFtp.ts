import { NeedsSpecError } from '../types'
import { FORMATS } from '../parsers/formatStatus'
import type { AdapterCapabilities, AdapterSupplier, SupplierAdapter } from './types'

/**
 * Kohl & Frisch purchase-order files over FTP/SFTP/FTPS. K&F supplies host, credentials and
 * directories per pharmacy; file naming and layout are NOT public. Until the K&F spec or a
 * sample confirms them (FORMATS.kfOrderFile.confirmed) this adapter refuses to send, and no
 * network connection is ever opened.
 */
export const kfFtpAdapter: SupplierAdapter = {
  key: 'kf-ftp',
  capabilities(s: AdapterSupplier): AdapterCapabilities {
    const st = s.settings
    const protocol = String(st.protocol ?? 'SFTP')
    const missing: string[] = []
    if (!st.host) missing.push('host')
    if (!st.username) missing.push('username')
    if (!s.has('password')) missing.push('password')
    if (!st.ordersDir) missing.push('orders directory')
    if (!s.has('licenceNumber')) missing.push('pharmacist licence number')
    const warnings: string[] = []
    if (protocol === 'FTP')
      warnings.push('Plain FTP sends credentials and orders unencrypted. Ask K&F for SFTP or FTPS.')
    if (!FORMATS.kfOrderFile.confirmed)
      return {
        key: 'kf-ftp',
        label: 'Kohl & Frisch FTP',
        status: 'NEEDS_SPEC',
        statusDetail:
          'Needs spec from supplier: K&F purchase-order file layout and naming (samples/kf/).' +
          (missing.length ? ` Also missing: ${missing.join(', ')}.` : ''),
        canSend: false,
        canCheckStatus: false,
        canFetchInvoices: false,
        canFetchCatalogue: false,
        requiresLicenceForControlled: true,
        warnings
      }
    return {
      key: 'kf-ftp',
      label: 'Kohl & Frisch FTP',
      status: missing.length ? 'NEEDS_CREDENTIALS' : 'READY',
      statusDetail: missing.length ? `Needs credentials: ${missing.join(', ')}.` : 'Ready.',
      canSend: missing.length === 0,
      canCheckStatus: false,
      canFetchInvoices: false,
      canFetchCatalogue: false,
      requiresLicenceForControlled: true,
      warnings
    }
  },
  buildOrder() {
    throw new NeedsSpecError('Kohl & Frisch purchase-order file layout')
  },
  async send() {
    throw new NeedsSpecError('Kohl & Frisch purchase-order file layout and FTP paths')
  },
  async checkStatus() {
    return { status: 'UNKNOWN', detail: 'K&F acknowledgement format not confirmed.' }
  },
  async fetchInvoices() {
    throw new NeedsSpecError('Kohl & Frisch electronic invoice format')
  },
  async fetchCatalogue() {
    throw new NeedsSpecError('Kohl & Frisch catalogue delivery')
  }
}
