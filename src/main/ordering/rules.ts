/* eslint-disable @typescript-eslint/explicit-function-return-type -- Prisma query results are inferred */
import type { PrismaClient } from '@prisma/client'
import { computeAutoRule } from '../../shared/ordering'
import { getSetting } from '../db/queries/settingsQueries'
import { audit } from './audit'
import { OrderingError, type Actor } from './types'

export interface RuleInput {
  productId: number
  mode: 'MINMAX' | 'AUTO'
  minQty: number
  maxQty: number
  enabled?: boolean
}

function validate(r: Pick<RuleInput, 'mode' | 'minQty' | 'maxQty'>): void {
  if (r.mode !== 'MINMAX' && r.mode !== 'AUTO') throw new OrderingError('Unknown rule mode')
  if (!Number.isInteger(r.minQty) || !Number.isInteger(r.maxQty) || r.minQty < 0 || r.maxQty < 0)
    throw new OrderingError('Min and max must be whole numbers, 0 or more')
  if (r.mode === 'MINMAX' && r.maxQty < r.minQty)
    throw new OrderingError('Max must be at least min')
}

export async function upsertRule(db: PrismaClient, actor: Actor, r: RuleInput): Promise<void> {
  validate(r)
  await db.reorderRule.upsert({
    where: { productId: r.productId },
    update: { mode: r.mode, minQty: r.minQty, maxQty: r.maxQty, enabled: r.enabled ?? true },
    create: {
      productId: r.productId,
      mode: r.mode,
      minQty: r.minQty,
      maxQty: r.maxQty,
      enabled: r.enabled ?? true
    }
  })
  await audit(db, actor, 'RULE', r.productId, 'UPSERT', { ...r })
}

export async function deleteRule(db: PrismaClient, actor: Actor, productId: number): Promise<void> {
  await db.reorderRule.deleteMany({ where: { productId } })
  await audit(db, actor, 'RULE', productId, 'DELETE')
}

export interface RuleFilter {
  search?: string
  categoryCode?: string
  supplierId?: number
  productIds?: number[]
}

function productWhere(f: RuleFilter) {
  const s = f.search?.trim()
  return {
    discontinued: false,
    supplierItems: { some: f.supplierId ? { supplierId: f.supplierId } : {} },
    categoryCode: f.categoryCode || undefined,
    id: f.productIds ? { in: f.productIds } : undefined,
    ...(s
      ? { OR: [{ name: { contains: s } }, { sku: { contains: s } }, { barcode: { contains: s } }] }
      : {})
  }
}

export async function listRules(db: PrismaClient, f: RuleFilter & { limit?: number }) {
  const products = await db.product.findMany({
    where: productWhere(f),
    select: {
      id: true,
      name: true,
      sku: true,
      categoryCode: true,
      currentOnHand: true,
      isControlled: true,
      dinOrderingAllowed: true,
      reorderRule: true,
      supplierItems: { select: { supplierId: true, isPreferred: true, supplierItemNumber: true } }
    },
    orderBy: { name: 'asc' },
    take: f.limit ?? 300
  })
  return products
}

/** Bulk tool: apply one rule to every product matching a category / supplier / search filter. */
export async function bulkSetRules(
  db: PrismaClient,
  actor: Actor,
  filter: RuleFilter,
  rule: Pick<RuleInput, 'mode' | 'minQty' | 'maxQty'>
): Promise<{ updated: number }> {
  validate(rule)
  if (
    !filter.search?.trim() &&
    !filter.categoryCode &&
    !filter.supplierId &&
    !filter.productIds?.length
  )
    throw new OrderingError(
      'Pick a category, supplier or search first (refusing to change every item)'
    )
  const ids = (
    await db.product.findMany({ where: productWhere(filter), select: { id: true } })
  ).map((p) => p.id)
  await db.$transaction(
    ids.map((productId) =>
      db.reorderRule.upsert({
        where: { productId },
        update: { ...rule, enabled: true },
        create: { productId, ...rule }
      })
    )
  )
  await audit(db, actor, 'RULE', 'BULK', 'BULK_SET', { filter, rule, count: ids.length })
  return { updated: ids.length }
}

export interface RuleProposal {
  productId: number
  name: string
  unitsSold: number
  minQty: number
  maxQty: number
  hasRule: boolean
}

/** "Suggest rules from my last N days of sales." Preview unless apply is true. */
export async function suggestRulesFromSales(
  db: PrismaClient,
  actor: Actor,
  opts: { days?: number; filter?: RuleFilter; apply?: boolean; overwrite?: boolean; now?: Date }
): Promise<RuleProposal[]> {
  const days = opts.days ?? 60
  const now = opts.now ?? new Date()
  const since = new Date(now.getTime() - days * 86_400_000)
  const safetyDays = Number(await getSetting(db, 'ordering.safetyDays')) || 0
  const cycleDays = Number(await getSetting(db, 'ordering.cycleDays')) || 0
  const sold = await db.transactionItem.groupBy({
    by: ['productId'],
    where: {
      isVoided: false,
      productId: { not: null },
      transaction: { status: 'COMPLETED', createdAt: { gte: since } }
    },
    _sum: { quantity: true }
  })
  const products = await db.product.findMany({
    where: {
      ...productWhere(opts.filter ?? {}),
      id: { in: sold.map((s) => s.productId!).filter((x) => x != null) }
    },
    select: {
      id: true,
      name: true,
      reorderRule: { select: { id: true } },
      supplierItems: { select: { supplier: { select: { leadTimeDays: true } }, isPreferred: true } }
    }
  })
  const soldBy = new Map(sold.map((s) => [s.productId!, s._sum.quantity ?? 0]))
  const out: RuleProposal[] = []
  for (const p of products) {
    const units = soldBy.get(p.id) ?? 0
    const lead =
      (p.supplierItems.find((s) => s.isPreferred) ?? p.supplierItems[0])?.supplier.leadTimeDays ?? 1
    const { minQty, maxQty } = computeAutoRule({
      avgDaily: units / days,
      leadTimeDays: lead,
      safetyDays,
      cycleDays
    })
    if (maxQty <= 0) continue
    out.push({
      productId: p.id,
      name: p.name,
      unitsSold: units,
      minQty,
      maxQty,
      hasRule: !!p.reorderRule
    })
  }
  if (opts.apply) {
    const todo = out.filter((o) => opts.overwrite || !o.hasRule)
    await db.$transaction(
      todo.map((o) =>
        db.reorderRule.upsert({
          where: { productId: o.productId },
          update: { mode: 'MINMAX', minQty: o.minQty, maxQty: o.maxQty, enabled: true },
          create: { productId: o.productId, mode: 'MINMAX', minQty: o.minQty, maxQty: o.maxQty }
        })
      )
    )
    await audit(db, actor, 'RULE', 'BULK', 'SUGGEST_FROM_SALES', { days, applied: todo.length })
  }
  return out
}
