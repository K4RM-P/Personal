import { FORMATS } from './formatStatus'
import { NeedsSpecError } from '../types'

/**
 * Kohl & Frisch catalogue parser: STUB. The real format is not public and no sample is in samples/.
 * Needed: a real file downloaded from the pharmacy's own account (see docs/ordering/).
 * Until FORMATS.kfCatalogue.confirmed, this refuses to run. Use the column-mapping import instead.
 */
export function parseKfCatalogue(file: Buffer): never {
  void file
  void FORMATS.kfCatalogue
  throw new NeedsSpecError('Kohl & Frisch catalogue format')
}
