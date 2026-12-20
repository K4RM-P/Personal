import { FORMATS } from './formatStatus'
import { NeedsSpecError } from '../types'

/**
 * Kohl & Frisch electronic invoice parser: STUB. The real format is not public and no sample is in samples/.
 * Needed: a real file downloaded from the pharmacy's own account (see docs/ordering/).
 * Until FORMATS.kfInvoice.confirmed, this refuses to run. Use the column-mapping import instead.
 */
export function parseKfInvoice(file: Buffer): never {
  void file
  void FORMATS.kfInvoice
  throw new NeedsSpecError('Kohl & Frisch electronic invoice format')
}
