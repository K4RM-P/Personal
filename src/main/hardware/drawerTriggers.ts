/**
 * Decides when finishing a sale, refund or tab payment opens the drawer, then does it in the
 * background. Everything here returns immediately and swallows its own errors: a drawer problem
 * must never fail, roll back or delay a sale.
 */
import type { PrismaClient } from '@prisma/client'
import {
  shouldOpenForRefund,
  shouldOpenForSale,
  shouldOpenForTabPayment
} from '../../shared/drawer'
import { getDrawerConfig } from '../db/queries/settingsQueries'
import { getSession } from '../auth/session'
import { isPracticeMode } from '../practice/practice'
import { openDrawer } from './cashDrawer'

async function hasUnresolvedTerminalPayment(
  db: PrismaClient,
  tenders: Array<{ paymentAttemptId?: number }>
): Promise<boolean> {
  const ids = tenders
    .map((t) => t.paymentAttemptId)
    .filter((n): n is number => typeof n === 'number')
  if (ids.length === 0) return false
  const open = await db.paymentAttempt.count({
    where: { id: { in: ids }, state: { in: ['PENDING', 'UNKNOWN'] } }
  })
  return open > 0
}

function inBackground(work: () => Promise<unknown>): void {
  void Promise.resolve()
    .then(work)
    .catch(() => undefined)
}

export function drawerAfterSale(
  db: PrismaClient,
  sale: {
    id: string
    tenders: Array<{ method: string; amountCents?: number; paymentAttemptId?: number }>
  }
): void {
  inBackground(async () => {
    const { openOn } = await getDrawerConfig(db)
    const open = shouldOpenForSale({
      openOn,
      practice: isPracticeMode(),
      tenders: sale.tenders,
      unresolvedTerminal: await hasUnresolvedTerminalPayment(db, sale.tenders)
    })
    if (open)
      await openDrawer('cash sale', { db, userId: getSession()?.userId, referenceId: sale.id })
  })
}

export function drawerAfterRefund(
  db: PrismaClient,
  refund: { id: string | number; type: string }
): void {
  inBackground(async () => {
    const { openOn } = await getDrawerConfig(db)
    if (shouldOpenForRefund({ openOn, practice: isPracticeMode(), refundType: refund.type }))
      await openDrawer('cash refund', {
        db,
        userId: getSession()?.userId,
        referenceId: String(refund.id)
      })
  })
}

export function drawerAfterTabPayment(
  db: PrismaClient,
  payment: { customerId: number; method?: string }
): void {
  inBackground(async () => {
    const { openOn } = await getDrawerConfig(db)
    if (shouldOpenForTabPayment({ openOn, practice: isPracticeMode(), method: payment.method }))
      await openDrawer('tab payment', {
        db,
        userId: getSession()?.userId,
        referenceId: `customer:${payment.customerId}`
      })
  })
}
