/**
 * Which supplier file formats have been confirmed against REAL sample files.
 * Flip `confirmed` only after the parser/generator is validated against files in samples/
 * and the format is documented in docs/ordering/formats/<name>.md.
 * Nothing here is guessed: unconfirmed means the code paths refuse to run.
 */
export const FORMATS = {
  mckessonOrderUpload: { confirmed: false, doc: 'docs/ordering/formats/mckesson-order-upload.md' },
  mckessonInvoice: { confirmed: false, doc: 'docs/ordering/formats/mckesson-invoice.md' },
  kfOrderFile: { confirmed: false, doc: 'docs/ordering/formats/kf-order-file.md' },
  kfInvoice: { confirmed: false, doc: 'docs/ordering/formats/kf-invoice.md' },
  kfCatalogue: { confirmed: false, doc: 'docs/ordering/formats/kf-catalogue.md' }
} as const
