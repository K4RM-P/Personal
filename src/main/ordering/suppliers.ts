/* eslint-disable @typescript-eslint/explicit-function-return-type -- Prisma query results are inferred */
import type { PrismaClient, Supplier } from '@prisma/client'
import { audit } from './audit'
import { getAdapter, listAdapterKeys } from './adapters/registry'
import type { AdapterCapabilities, AdapterSupplier } from './adapters/types'
import { getSupplierSecret, hasSupplierSecret, setSupplierSecret, SECRET_NAMES } from './secrets'
import { OrderingError, type Actor, type Db } from './types'

type SecretName = (typeof SECRET_NAMES)[number]

export async function ensureDefaultSuppliers(db: Db): Promise<void> {
  const defaults = [
    { code: 'MCKESSON', name: 'McKesson Canada', kind: 'MCKESSON' },
    { code: 'KF', name: 'Kohl & Frisch', kind: 'KF' }
  ]
  for (const d of defaults) {
    const exists = await db.supplier.findUnique({ where: { code: d.code } })
    if (!exists) await db.supplier.create({ data: { ...d, orderingMethod: 'MANUAL' } })
  }
}

function parseSettings(s: Supplier): Record<string, unknown> {
  try {
    return JSON.parse(s.settingsJson) as Record<string, unknown>
  } catch {
    return {}
  }
}

export async function toAdapterSupplier(db: PrismaClient, s: Supplier): Promise<AdapterSupplier> {
  const flags: Record<string, boolean> = {}
  for (const n of SECRET_NAMES) flags[n] = await hasSupplierSecret(db, s.id, n)
  return {
    id: s.id,
    code: s.code,
    name: s.name,
    kind: s.kind,
    settings: parseSettings(s),
    has: (n) => flags[n] ?? false,
    secret: (n) => getSupplierSecret(db, s.id, n)
  }
}

export interface SupplierDTO {
  id: number
  code: string
  name: string
  kind: string
  orderingMethod: string
  active: boolean
  autoSendEnabled: boolean
  autoSendMaxOrderCents: number
  autoSendMaxLineQty: number
  leadTimeDays: number
  settings: Record<string, unknown>
  secretsSet: Record<string, boolean>
  capabilities: AdapterCapabilities
}

export async function listSuppliers(db: PrismaClient): Promise<SupplierDTO[]> {
  const rows = await db.supplier.findMany({ orderBy: { id: 'asc' } })
  const out: SupplierDTO[] = []
  for (const s of rows) {
    const a = await toAdapterSupplier(db, s)
    let capabilities: AdapterCapabilities
    try {
      capabilities = getAdapter(s.orderingMethod).capabilities(a)
    } catch {
      capabilities = getAdapter('manual').capabilities(a)
    }
    out.push({
      id: s.id,
      code: s.code,
      name: s.name,
      kind: s.kind,
      orderingMethod: s.orderingMethod,
      active: s.active,
      autoSendEnabled: s.autoSendEnabled,
      autoSendMaxOrderCents: s.autoSendMaxOrderCents,
      autoSendMaxLineQty: s.autoSendMaxLineQty,
      leadTimeDays: s.leadTimeDays,
      settings: a.settings,
      secretsSet: Object.fromEntries(SECRET_NAMES.map((n) => [n, a.has(n)])),
      capabilities
    })
  }
  return out
}

export interface SupplierPatch {
  name?: string
  orderingMethod?: string
  active?: boolean
  autoSendEnabled?: boolean
  autoSendMaxOrderCents?: number
  autoSendMaxLineQty?: number
  leadTimeDays?: number
  settings?: Record<string, unknown>
  /** undefined = leave, '' = clear, other = set (encrypted). Values are never audited or logged. */
  secrets?: Partial<Record<SecretName, string>>
}

export async function updateSupplier(
  db: PrismaClient,
  actor: Actor,
  id: number,
  patch: SupplierPatch
): Promise<void> {
  const cur = await db.supplier.findUnique({ where: { id } })
  if (!cur) throw new OrderingError('Supplier not found')
  if (patch.orderingMethod && !listAdapterKeys().some((k) => k.key === patch.orderingMethod))
    throw new OrderingError('That ordering method is not available')
  const nonNegInt = (n: number | undefined): boolean =>
    n === undefined || (Number.isInteger(n) && n >= 0)
  if (
    !nonNegInt(patch.autoSendMaxOrderCents) ||
    !nonNegInt(patch.autoSendMaxLineQty) ||
    !nonNegInt(patch.leadTimeDays)
  )
    throw new OrderingError('Limits and lead time must be whole numbers, 0 or more')

  const settings = patch.settings ? { ...parseSettings(cur), ...patch.settings } : undefined
  await db.supplier.update({
    where: { id },
    data: {
      name: patch.name?.trim() || undefined,
      orderingMethod: patch.orderingMethod,
      active: patch.active,
      autoSendEnabled: patch.autoSendEnabled,
      autoSendMaxOrderCents: patch.autoSendMaxOrderCents,
      autoSendMaxLineQty: patch.autoSendMaxLineQty,
      leadTimeDays: patch.leadTimeDays,
      settingsJson: settings ? JSON.stringify(settings) : undefined
    }
  })
  const changedSecrets: string[] = []
  for (const [name, value] of Object.entries(patch.secrets ?? {})) {
    if (value === undefined) continue
    await setSupplierSecret(db, id, name as SecretName, value)
    changedSecrets.push(name)
  }
  const { secrets: _s, settings: _st, ...plain } = patch
  void _s
  void _st
  await audit(db, actor, 'SUPPLIER', id, 'UPDATE', {
    ...plain,
    settingsKeys: patch.settings ? Object.keys(patch.settings) : [],
    secretsChanged: changedSecrets
  })
}

export async function createOtherSupplier(
  db: PrismaClient,
  actor: Actor,
  name: string
): Promise<Supplier> {
  const clean = name.trim()
  if (!clean) throw new OrderingError('Enter a supplier name')
  const code = `OTHER-${Date.now().toString(36).toUpperCase()}`
  const s = await db.supplier.create({ data: { code, name: clean, kind: 'OTHER' } })
  await audit(db, actor, 'SUPPLIER', s.id, 'CREATE', { name: clean })
  return s
}

// ------------------------------------------------------------------ item links

export interface LinkInput {
  supplierId: number
  productId: number
  supplierItemNumber: string
  upc?: string | null
  description?: string
  packSize?: number
  costCents: number
  supplierRetailCents?: number | null
  isPreferred?: boolean
  isControlled?: boolean
  din?: string | null
  useSupplierRetail?: boolean
}

export async function linkSupplierItem(db: Db, actor: Actor, i: LinkInput): Promise<number> {
  if (!i.supplierItemNumber.trim()) throw new OrderingError('Supplier item number is required')
  if (!Number.isInteger(i.costCents) || i.costCents < 0)
    throw new OrderingError('Cost must be in whole cents')
  const pack = i.packSize ?? 1
  if (!Number.isInteger(pack) || pack < 1) throw new OrderingError('Pack size must be 1 or more')
  const existing = await db.supplierItem.findUnique({
    where: { supplierId_productId: { supplierId: i.supplierId, productId: i.productId } }
  })
  const others = await db.supplierItem.count({
    where: { productId: i.productId, supplierId: { not: i.supplierId } }
  })
  const preferred = i.isPreferred ?? (existing ? existing.isPreferred : others === 0)
  const data = {
    supplierItemNumber: i.supplierItemNumber.trim(),
    upc: i.upc ?? null,
    description: i.description ?? '',
    packSize: pack,
    costCents: i.costCents,
    supplierRetailCents: i.supplierRetailCents ?? null,
    isPreferred: preferred,
    isControlled: i.isControlled ?? false,
    din: i.din ?? null,
    useSupplierRetail: i.useSupplierRetail ?? false
  }
  const row = existing
    ? await db.supplierItem.update({ where: { id: existing.id }, data })
    : await db.supplierItem.create({
        data: { ...data, supplierId: i.supplierId, productId: i.productId }
      })
  if (preferred)
    await db.supplierItem.updateMany({
      where: { productId: i.productId, id: { not: row.id } },
      data: { isPreferred: false }
    })
  await audit(db, actor, 'SUPPLIER', i.supplierId, existing ? 'ITEM_UPDATE' : 'ITEM_LINK', {
    productId: i.productId,
    supplierItemNumber: data.supplierItemNumber
  })
  return row.id
}

/** McKesson links come from WEBCAT item numbers already on Product.sourceItemNumber. */
export async function linkFromWebcat(
  db: PrismaClient,
  actor: Actor,
  supplierId: number
): Promise<{ linked: number }> {
  const products = await db.product.findMany({
    where: { sourceItemNumber: { not: null }, origin: 'CATALOG' },
    select: { id: true, sourceItemNumber: true, barcode: true, name: true, costCents: true }
  })
  const have = new Set(
    (await db.supplierItem.findMany({ where: { supplierId }, select: { productId: true } })).map(
      (r) => r.productId
    )
  )
  const todo = products.filter((p) => !have.has(p.id))
  const dins = new Map<string, string | null>()
  for (let i = 0; i < todo.length; i += 500) {
    const nums = todo.slice(i, i + 500).map((p) => p.sourceItemNumber!)
    const cps = await db.catalogProduct.findMany({
      where: { itemNumber: { in: nums }, importBatch: { isActive: true } },
      select: { itemNumber: true, din: true }
    })
    for (const c of cps) dins.set(c.itemNumber, c.din)
  }
  let linked = 0
  for (const p of todo) {
    const others = await db.supplierItem.count({ where: { productId: p.id } })
    await db.supplierItem.create({
      data: {
        supplierId,
        productId: p.id,
        supplierItemNumber: p.sourceItemNumber!,
        upc: p.barcode,
        description: p.name,
        packSize: 1, // WEBCAT cost is per selling unit; no case conversion assumed
        costCents: p.costCents,
        isPreferred: others === 0,
        din: dins.get(p.sourceItemNumber!) ?? null
      }
    })
    linked++
  }
  await audit(db, actor, 'SUPPLIER', supplierId, 'LINK_FROM_WEBCAT', { linked })
  return { linked }
}

export async function listSupplierItems(
  db: PrismaClient,
  f: { supplierId?: number; productId?: number; search?: string; limit?: number }
) {
  const search = f.search?.trim()
  return db.supplierItem.findMany({
    where: {
      supplierId: f.supplierId,
      productId: f.productId,
      ...(search
        ? {
            OR: [
              { supplierItemNumber: { contains: search } },
              { description: { contains: search } },
              { upc: { contains: search } },
              { product: { name: { contains: search } } }
            ]
          }
        : {})
    },
    include: { product: { select: { id: true, name: true, sku: true, barcode: true } } },
    orderBy: { id: 'desc' },
    take: f.limit ?? 200
  })
}

export async function updateSupplierItem(
  db: PrismaClient,
  actor: Actor,
  id: number,
  patch: {
    packSize?: number
    isPreferred?: boolean
    useSupplierRetail?: boolean
    isControlled?: boolean
    supplierRetailCents?: number | null
  }
): Promise<void> {
  if (patch.packSize !== undefined && (!Number.isInteger(patch.packSize) || patch.packSize < 1))
    throw new OrderingError('Pack size must be 1 or more')
  const row = await db.supplierItem.update({ where: { id }, data: patch })
  if (patch.isPreferred)
    await db.supplierItem.updateMany({
      where: { productId: row.productId, id: { not: id } },
      data: { isPreferred: false }
    })
  await audit(db, actor, 'SUPPLIER', row.supplierId, 'ITEM_UPDATE', { id, ...patch })
}

export async function setProductOrderingFlags(
  db: PrismaClient,
  actor: Actor,
  productId: number,
  flags: { isControlled?: boolean; dinOrderingAllowed?: boolean }
): Promise<void> {
  await db.product.update({ where: { id: productId }, data: flags })
  await audit(db, actor, 'SUPPLIER', productId, 'PRODUCT_FLAGS', flags)
}
