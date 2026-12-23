/** Practice mode: what gets refused and how practice receipts are marked. */
import { IPC } from './channels'

export const PRACTICE_RECEIPT_BANNER = 'PRACTICE - NOT A SALE'
export const PRACTICE_BLOCKED_MESSAGE =
  "This isn't available in Practice mode, because it would change real records. Turn off Practice mode first."
export const PRACTICE_CHANGED_EVENT = 'vantis:practice-changed'

/** Everything that would change stock, customer tabs, loyalty, real sales or send real orders. */
export const PRACTICE_BLOCKED_CHANNELS: ReadonlySet<string> = new Set([
  IPC.TRANSACTION_VOID,
  IPC.TRANSACTION_REFUND_TAB,
  IPC.REFUND_PROCESS,
  IPC.REFUND_MARK_SENT,
  IPC.TERMINAL_CHARGE,
  IPC.TERMINAL_REFUND,
  IPC.TERMINAL_VOID,
  IPC.CUSTOMER_CREATE,
  IPC.CUSTOMER_UPDATE,
  IPC.CUSTOMER_ADD_FUNDS,
  IPC.CUSTOMER_ADJUST_CREDIT,
  IPC.CUSTOMER_ADJUST_POINTS,
  IPC.CUSTOMER_DELETE_DATA,
  IPC.CUSTOMER_IMPORT_CSV,
  IPC.CUSTOMER_LEDGER_POST,
  IPC.IMPORT_COMMIT,
  IPC.IMPORT_UNDO,
  IPC.BLISTER_CREATE,
  IPC.BLISTER_UPDATE,
  IPC.BLISTER_DELETE,
  IPC.BLISTER_DISPENSE,
  IPC.ORD_REQUEST_CREATE,
  IPC.ORD_PO_SEND,
  IPC.ORD_PO_MARK_SENT,
  IPC.ORD_RECEIVE_MANUAL,
  IPC.ORD_INVOICE_APPLY
])
