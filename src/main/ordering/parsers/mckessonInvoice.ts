import { FORMATS } from './formatStatus'
import { NeedsSpecError } from '../types'

/**
 * McKesson PharmaClik invoice file parser: STUB. The real format is not public and no sample is in samples/.
 * Needed: a real file downloaded from the pharmacy's own account (see docs/ordering/).
 * Until FORMATS.mckessonInvoice.confirmed, this refuses to run. Use the column-mapping import instead.
 */
export function parseMckessonInvoice(file: Buffer): never {
  void file
  void FORMATS.mckessonInvoice
  throw new NeedsSpecError('McKesson PharmaClik invoice file format')
}
