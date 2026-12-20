import type { PrismaClient } from '@prisma/client'
import type { PaymentProvider } from './PaymentProvider'
import { createPaymentProvider } from './registry'
import { ManualTerminalAdapter } from './providers/ManualTerminalAdapter'

/**
 * Legacy single-provider accessor, kept so existing callers (manual mode) do not change.
 * Terminal-driven providers are handled by terminalService.ts and the PaymentEngine.
 */
export async function getActiveProvider(db: PrismaClient): Promise<PaymentProvider> {
  void db
  return createPaymentProvider('manual')
}

export function resetActiveProvider(): void {
  /* nothing cached any more */
}

export { ManualTerminalAdapter }
