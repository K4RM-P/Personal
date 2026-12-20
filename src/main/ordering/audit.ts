import type { Actor, Db } from './types'

/** Every PO change and every cost change is written here, with user and time. */
export async function audit(
  db: Db,
  actor: Actor,
  entityType: 'PO' | 'SUPPLIER' | 'RULE' | 'INVOICE' | 'COST' | 'STOCK' | 'CATALOGUE',
  entityId: string | number,
  action: string,
  details: Record<string, unknown> = {}
): Promise<void> {
  await db.orderAuditLog.create({
    data: {
      entityType,
      entityId: String(entityId),
      action,
      userId: actor.userId,
      userName: actor.name,
      details: JSON.stringify(details)
    }
  })
}
