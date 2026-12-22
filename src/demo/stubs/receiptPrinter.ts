/** Demo printer: the receipt the app would print is shown on screen instead. */
import type { PrintReceiptResult, SystemPrinterInfo } from '../../shared/types'
import { buildReceiptHtml } from '../../main/receipt/receiptTemplate'
import { demoUi } from '../ui/demoUi'

type ReceiptOptions = Parameters<typeof buildReceiptHtml>[0]

export async function printReceipt(options: ReceiptOptions): Promise<PrintReceiptResult> {
  demoUi.showDocument(`Receipt ${options.transaction.receiptNumber}`, buildReceiptHtml(options))
  return { success: true, message: 'Demo: receipt shown on screen instead of printing.' }
}

export async function printToPdf(
  html: string,
  name: string
): Promise<{ pdfPath: string; pdfDataUrl: string }> {
  demoUi.showDocument(name, html)
  demoUi.toast('Demo: PDFs show on screen instead of being saved.')
  return { pdfPath: '', pdfDataUrl: 'data:application/pdf;base64,' }
}

export async function listSystemPrinters(): Promise<SystemPrinterInfo[]> {
  return [{ name: 'Demo receipt printer', displayName: 'Demo receipt printer' }]
}

export async function testNetworkPrinter(): Promise<{ ok: boolean; message: string }> {
  return { ok: true, message: 'Demo: a test page would print now.' }
}
