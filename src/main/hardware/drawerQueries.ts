import type { PrismaClient } from '@prisma/client'
import type { DrawerAttempt, DrawerDiagnostics, NoSaleOpenRow } from '../../shared/drawer'
import { getDrawerConfig } from '../db/queries/settingsQueries'

export async function lastDrawerAttempts(db: PrismaClient, take = 5): Promise<DrawerAttempt[]> {
  const rows = await db.drawerEvent.findMany({ orderBy: { id: 'desc' }, take })
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt.toISOString(),
    reason: r.reason,
    transport: r.transport,
    ok: r.ok,
    message: r.message,
    userId: r.userId,
    referenceId: r.referenceId
  }))
}

/** "No sale" opens per cashier between two instants (inclusive start, exclusive end). */
export async function getNoSaleOpens(
  db: PrismaClient,
  from: Date,
  to: Date
): Promise<NoSaleOpenRow[]> {
  const events = await db.drawerEvent.findMany({
    where: { reason: 'no sale', createdAt: { gte: from, lt: to } },
    orderBy: { createdAt: 'asc' }
  })
  const ids = [...new Set(events.map((e) => e.userId).filter((n): n is number => n !== null))]
  const users = await db.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, fullName: true }
  })
  const names = new Map(users.map((u) => [u.id, u.fullName]))
  const rows = new Map<number | null, NoSaleOpenRow>()
  for (const e of events) {
    const row = rows.get(e.userId) ?? {
      userId: e.userId,
      cashierName: e.userId === null ? 'Unassigned' : (names.get(e.userId) ?? 'Unknown'),
      opens: 0,
      lastOpenAt: ''
    }
    row.opens += 1
    row.lastOpenAt = e.createdAt.toISOString()
    rows.set(e.userId, row)
  }
  return [...rows.values()].sort((a, b) => b.opens - a.opens)
}

export async function getDrawerDiagnostics(db: PrismaClient): Promise<DrawerDiagnostics> {
  const config = await getDrawerConfig(db)
  const attempts = await lastDrawerAttempts(db, 5)
  return {
    connection: config.connection,
    command: config.command,
    pin: config.pin,
    transport: attempts[0]?.transport ?? 'no attempts yet',
    lastAttempts: attempts.map((a) => ({
      at: a.createdAt,
      reason: a.reason,
      ok: a.ok,
      message: a.message
    }))
  }
}
