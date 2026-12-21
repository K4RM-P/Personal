/** Cash drawer settings, command bytes and the "when to open" rules. Pure, so it is easy to test. */
import type { PrinterConfig } from './types'

export type DrawerConnection = 'printer' | 'serial' | 'none'
export type DrawerCommand = 'escpos' | 'star' | 'custom'
export type DrawerOpenOn = 'cash' | 'every' | 'never'
export type DrawerReason = 'cash sale' | 'cash refund' | 'tab payment' | 'no sale' | 'test'

export interface DrawerConfig {
  connection: DrawerConnection
  command: DrawerCommand
  /** ESC/POS only: 2 = connector pin 2 (default), 5 = pin 5. */
  pin: 2 | 5
  /** ESC/POS pulse times, in units of 2 ms (0 to 255). Defaults 25 (50 ms) and 250 (500 ms). */
  onTime: number
  offTime: number
  /** Hex bytes for the Custom command, for example "1B 70 00 19 FA". */
  customHex: string
  openOn: DrawerOpenOn
  serialPort: string
  baudRate: number
}

export const DEFAULT_DRAWER_CONFIG: DrawerConfig = {
  connection: 'none',
  command: 'escpos',
  pin: 2,
  onTime: 0x19,
  offTime: 0xfa,
  customHex: '',
  openOn: 'cash',
  serialPort: 'COM1',
  baudRate: 9600
}

/** What the default connection is when the owner never touched the drawer settings. */
export function defaultConnectionFor(printer: Pick<PrinterConfig, 'type'>): DrawerConnection {
  return printer.type === 'NETWORK' || printer.type === 'SYSTEM' ? 'printer' : 'none'
}

export const DRAWER_HELP_TIP =
  "Most drawers plug into the back of the receipt printer. If the test doesn't open it, try pin 5, then check your printer driver's own cash drawer option."
export const DRAWER_DRIVER_TIP =
  'Some Windows drivers (Star TSP100 and TSP143 especially) ignore raw commands. Open the printer in Windows, go to Printing Preferences, and turn on its "Open cash drawer" option.'

/** Parses "1B 70 00 19 FA", "1b7000", or "0x1B,0x70" into bytes. Throws a plain message when invalid. */
export function parseHexBytes(text: string): number[] {
  const cleaned = text
    .trim()
    .replace(/0x/gi, '')
    .replace(/[\s,:-]+/g, '')
  if (!cleaned) throw new Error('Enter the hex bytes to send, for example 1B 70 00 19 FA.')
  if (!/^[0-9a-fA-F]+$/.test(cleaned)) throw new Error('Hex bytes can only use 0 to 9 and A to F.')
  if (cleaned.length % 2 !== 0) throw new Error('Hex bytes come in pairs. One digit is missing.')
  if (cleaned.length > 64)
    throw new Error('That is too long for a drawer command (32 bytes at most).')
  const out: number[] = []
  for (let i = 0; i < cleaned.length; i += 2) out.push(parseInt(cleaned.slice(i, i + 2), 16))
  return out
}

const byte = (n: number, fallback: number): number =>
  Number.isInteger(n) && n >= 0 && n <= 255 ? n : fallback

/** The exact bytes that kick the drawer. */
export function buildDrawerBytes(config: DrawerConfig): Uint8Array {
  switch (config.command) {
    case 'star':
      return Uint8Array.from([0x07]) // BEL
    case 'custom':
      return Uint8Array.from(parseHexBytes(config.customHex))
    default:
      // ESC p m t1 t2
      return Uint8Array.from([
        0x1b,
        0x70,
        config.pin === 5 ? 0x01 : 0x00,
        byte(config.onTime, DEFAULT_DRAWER_CONFIG.onTime),
        byte(config.offTime, DEFAULT_DRAWER_CONFIG.offTime)
      ])
  }
}

export function isTenderCash(t: { method: string; amountCents?: number }): boolean {
  return t.method === 'CASH' && (t.amountCents ?? 1) > 0
}

export interface OpenDecisionInput {
  openOn: DrawerOpenOn
  practice: boolean
  /** A card terminal payment whose outcome is still unknown or pending. */
  unresolvedTerminal?: boolean
}

/** Should finishing this sale open the drawer? */
export function shouldOpenForSale(
  input: OpenDecisionInput & { tenders: Array<{ method: string; amountCents?: number }> }
): boolean {
  if (input.practice || input.unresolvedTerminal || input.openOn === 'never') return false
  if (input.openOn === 'every') return true
  return input.tenders.some(isTenderCash)
}

/** Cash refunds (including paying out store credit in cash) open it unless set to Never. */
export function shouldOpenForRefund(input: OpenDecisionInput & { refundType: string }): boolean {
  if (input.practice || input.openOn === 'never') return false
  return input.refundType === 'CASH'
}

/** Money handed over for a customer's tab. */
export function shouldOpenForTabPayment(input: OpenDecisionInput & { method?: string }): boolean {
  if (input.practice || input.openOn === 'never') return false
  return (input.method ?? 'CASH') === 'CASH'
}

export interface DrawerResult {
  ok: boolean
  message: string
}

export interface DrawerAttempt {
  id: number
  createdAt: string
  reason: string
  transport: string
  ok: boolean
  message: string
  userId: number | null
  referenceId: string | null
}

export interface NoSaleOpenRow {
  userId: number | null
  cashierName: string
  opens: number
  lastOpenAt: string
}

export interface DrawerDiagnostics {
  connection: DrawerConnection
  command: DrawerCommand
  pin: number
  transport: string
  lastAttempts: Array<{ at: string; reason: string; ok: boolean; message: string }>
}
