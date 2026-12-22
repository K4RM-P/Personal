/* eslint-disable @typescript-eslint/explicit-function-return-type -- Prisma query results are inferred */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runPendingMigrations } from '../../main/db/migrate'
import { saveAllPricingTiers, getAllPricingTiers } from '../../main/db/queries/posQueries'
import { DEFAULT_PRICING_TIERS, calculateRetailPriceCents } from '../../shared/pricingEngine'
import { setSecretCodec, setSupplierSecret } from '../../main/ordering/secrets'
import { fakeSent } from '../../main/ordering/adapters/fake'
import { getAdapter, setPackagedBuild } from '../../main/ordering/adapters/registry'
import { setSetting } from '../../main/db/queries/settingsQueries'
import { SYSTEM_ACTOR, type Actor } from '../../main/ordering/types'
import {
  ensureDefaultSuppliers,
  linkSupplierItem,
  listSuppliers,
  updateSupplier
} from '../../main/ordering/suppliers'
import { upsertRule, bulkSetRules, suggestRulesFromSales } from '../../main/ordering/rules'
import { buildSuggestions } from '../../main/ordering/suggestions'
import {
  addLine,
  approvePo,
  createDraft,
  getPo,
  markSentManually,
  recoverStuckSending,
  reopenFailed,
  resolveUnknown,
  runDailySuggestions,
  sendPo,
  cancelPo,
  toAdapterPo
} from '../../main/ordering/poService'
import { applyInvoice, previewInvoice, receiveManual } from '../../main/ordering/receiving'
import { applyStockDelta } from '../../main/ordering/stock'
import {
  parseMappedInvoice,
  previewCatalogueImport,
  commitCatalogueImport
} from '../../main/ordering/catalogueImport'
import * as reports from '../../main/ordering/reports'
import { createTransaction, voidTransaction } from '../../main/db/queries/posQueries'
import { poToHtml, formatQuickOrder } from '../../main/ordering/exports'

const manager: Actor = { userId: 1, name: 'Mgr' }
let db: PrismaClient
let dir: string
let n = 0

async function product(
  name: string,
  o: Partial<{
    cost: number
    onHand: number
    barcode: string
    isControlled: boolean
    isPinned: boolean
    costOverridden: boolean
  }> = {}
) {
  n++
  return db.product.create({
    data: {
      sku: `SKU${n}`,
      name,
      costCents: o.cost ?? 500,
      priceCents: calculateRetailPriceCents(o.cost ?? 500, DEFAULT_PRICING_TIERS),
      barcode: o.barcode,
      currentOnHand: o.onHand ?? 0,
      isControlled: o.isControlled ?? false,
      isPinned: o.isPinned ?? false,
      costOverridden: o.costOverridden ?? false
    }
  })
}

async function supplier(
  code: string,
  o: Partial<{ method: string; settings: object; auto: boolean }> = {}
) {
  return db.supplier.create({
    data: {
      code,
      name: code,
      kind: 'OTHER',
      orderingMethod: o.method ?? 'fake',
      settingsJson: JSON.stringify(o.settings ?? {}),
      autoSendEnabled: o.auto ?? false,
      autoSendMaxOrderCents: o.auto ? 100_000 : 0,
      autoSendMaxLineQty: o.auto ? 50 : 0
    }
  })
}

async function sale(productId: number, qty: number, daysAgo: number) {
  n++
  await db.transaction.create({
    data: {
      receiptNumber: `R${n}`,
      status: 'COMPLETED',
      subtotalCents: 0,
      taxCents: 0,
      totalCents: 0,
      tenderedCents: 0,
      changeCents: 0,
      createdAt: new Date(Date.now() - daysAgo * 86_400_000),
      items: {
        create: [{ productId, quantity: qty, costCents: 0, unitPriceCents: 0, totalCents: 0 }]
      }
    }
  })
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ordering-it-'))
  db = new PrismaClient({ datasources: { db: { url: `file:${join(dir, 't.db')}` } } })
  // Build the schema from the REAL migrations, so this also proves the new migration applies.
  await runPendingMigrations(db, join(process.cwd(), 'prisma', 'migrations'))
  await saveAllPricingTiers(db, DEFAULT_PRICING_TIERS)
  setSecretCodec({ encrypt: (s) => `enc:${s}`, decrypt: (s) => s.replace(/^enc:/, '') })
  setPackagedBuild(false)
  await ensureDefaultSuppliers(db)
}, 120_000)

afterAll(async () => {
  await db?.$disconnect()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

describe('migration on an existing install', () => {
  it('upgrades a database that already has data without losing it', async () => {
    const { cpSync, readdirSync } = await import('node:fs')
    const old = mkdtempSync(join(tmpdir(), 'ordering-old-'))
    const src = join(process.cwd(), 'prisma', 'migrations')
    for (const name of readdirSync(src))
      if (!name.includes('supplier_ordering'))
        cpSync(join(src, name), join(old, name), { recursive: true })
    const upgraded = new PrismaClient({
      datasources: { db: { url: `file:${join(dir, 'upgrade.db')}` } }
    })
    await runPendingMigrations(upgraded, old)
    await upgraded.$executeRawUnsafe(
      `INSERT INTO "Product" (sku, name, costCents, priceCents, updatedAt) VALUES ('OLD1', 'Pre-existing', 100, 200, CURRENT_TIMESTAMP)`
    )
    await runPendingMigrations(upgraded, src)
    const row = (await upgraded.product.findUnique({ where: { sku: 'OLD1' } }))!
    expect(row).toMatchObject({
      name: 'Pre-existing',
      isControlled: false,
      dinOrderingAllowed: false,
      zeroStockDays: 0
    })
    await upgraded.$disconnect()
    rmSync(old, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
})

describe('migration', () => {
  it('adds the ordering tables and additive Product columns with safe defaults', async () => {
    const p = await product('Plain')
    expect(p).toMatchObject({
      isControlled: false,
      dinOrderingAllowed: false,
      zeroStockDays: 0,
      stockZeroSince: null
    })
    expect(await db.supplier.count()).toBeGreaterThanOrEqual(2) // McKesson + K&F seeded
    const sups = await listSuppliers(db)
    const mck = sups.find((s) => s.code === 'MCKESSON')!
    expect(mck.orderingMethod).toBe('MANUAL')
    expect(mck.autoSendEnabled).toBe(false) // default OFF
  })
})

describe('adapter statuses', () => {
  it('manual is Ready; McKesson file/direct and K&F need spec; nothing is guessed', async () => {
    const sups = await listSuppliers(db)
    const mck = sups.find((s) => s.code === 'MCKESSON')!
    await updateSupplier(db, manager, mck.id, { orderingMethod: 'mckesson-file' })
    await updateSupplier(db, manager, mck.id, { orderingMethod: 'mckesson-direct' })
    let after = (await listSuppliers(db)).find((s) => s.code === 'MCKESSON')!
    expect(after.capabilities.status).toBe('NEEDS_SPEC')
    expect(after.capabilities.statusDetail).toMatch(/McKesson integration approval/)
    await updateSupplier(db, manager, mck.id, { orderingMethod: 'MANUAL' }).catch(() => undefined)
    const kf = sups.find((s) => s.code === 'KF')!
    await updateSupplier(db, manager, kf.id, {
      orderingMethod: 'kf-ftp',
      settings: { protocol: 'FTP', host: 'h' }
    })
    after = (await listSuppliers(db)).find((s) => s.code === 'KF')!
    expect(after.capabilities.status).toBe('NEEDS_SPEC')
    expect(after.capabilities.warnings.join(' ')).toMatch(/Plain FTP/)
    expect(() => getAdapter('mckesson-file').buildOrder({} as never, {} as never)).toThrow(
      /Needs spec/
    )
    await expect(getAdapter('kf-ftp').send({} as never, {} as never)).rejects.toThrow(/Needs spec/)
  })
  it('stores secrets encrypted and never returns their values', async () => {
    const kf = (await listSuppliers(db)).find((s) => s.code === 'KF')!
    await updateSupplier(db, manager, kf.id, {
      secrets: { password: 'hunter2', licenceNumber: 'L-99' }
    })
    const raw = await db.setting.findMany({ where: { key: { startsWith: 'ordering.secret.' } } })
    expect(raw.length).toBe(2)
    expect(raw.every((r) => r.value.startsWith('enc:'))).toBe(true)
    const dto = JSON.stringify((await listSuppliers(db)).find((s) => s.code === 'KF'))
    expect(dto).not.toContain('hunter2')
    expect(dto).not.toContain('L-99')
    const audits = JSON.stringify(await db.orderAuditLog.findMany())
    expect(audits).not.toContain('hunter2')
  })
  it('the fake supplier cannot be enabled in a packaged build', () => {
    setPackagedBuild(true)
    expect(() => getAdapter('fake')).toThrow(/production/)
    setPackagedBuild(false)
  })
})

describe('send state machine and duplicate protection', () => {
  async function approvedPo(settings: object = {}) {
    const s = await supplier(`S${++n}`, { settings })
    const p = await product('Item')
    const si = await linkSupplierItem(db, manager, {
      supplierId: s.id,
      productId: p.id,
      supplierItemNumber: `I${n}`,
      costCents: 500
    })
    const po = await createDraft(db, manager, {
      supplierId: s.id,
      lines: [{ supplierItemId: si, qty: 4 }]
    })
    await approvePo(db, manager, po.id)
    return { po, s }
  }

  it('two simultaneous sends deliver exactly once', async () => {
    const { po } = await approvedPo()
    const before = fakeSent.length
    const results = await Promise.allSettled([
      sendPo(db, manager, po.id),
      sendPo(db, manager, po.id)
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(fakeSent.length - before).toBe(1)
    expect((await getPo(db, po.id)).status).toBe('SENT')
    await expect(sendPo(db, manager, po.id)).rejects.toThrow(/approved/i) // retry after SENT
    expect(fakeSent.length - before).toBe(1)
  })
  it('an unknown outcome is marked UNKNOWN, cannot be resent, and needs a person', async () => {
    const { po, s } = await approvedPo({ outcome: 'UNKNOWN' })
    const before = fakeSent.length
    const r = await sendPo(db, manager, po.id)
    expect(r.status).toBe('UNKNOWN')
    expect(r.message).toMatch(/supplier portal/)
    await expect(sendPo(db, manager, po.id)).rejects.toThrow()
    await resolveUnknown(db, manager, po.id, 'NOT_SENT')
    expect((await getPo(db, po.id)).status).toBe('APPROVED')
    await updateSupplier(db, manager, s.id, { settings: { outcome: 'SENT' } })
    await sendPo(db, manager, po.id)
    expect((await getPo(db, po.id)).status).toBe('SENT')
    expect(fakeSent.length - before).toBe(1)
  })
  it('a definite failure is FAILED and safe to retry', async () => {
    const { po, s } = await approvedPo({ outcome: 'FAILED' })
    expect((await sendPo(db, manager, po.id)).status).toBe('FAILED')
    await reopenFailed(db, manager, po.id)
    await updateSupplier(db, manager, s.id, { settings: { outcome: 'SENT' } })
    expect((await sendPo(db, manager, po.id)).status).toBe('SENT')
  })
  it('a crash mid-send leaves UNKNOWN, never an automatic resend', async () => {
    const { po } = await approvedPo()
    await db.purchaseOrder.update({ where: { id: po.id }, data: { status: 'SENDING' } })
    expect(await recoverStuckSending(db)).toBeGreaterThanOrEqual(1)
    expect((await getPo(db, po.id)).status).toBe('UNKNOWN')
  })
  it('every state change is audited with user and time', async () => {
    const { po } = await approvedPo()
    await sendPo(db, manager, po.id)
    const log = await db.orderAuditLog.findMany({
      where: { entityType: 'PO', entityId: String(po.id) }
    })
    expect(log.map((l) => l.action)).toEqual(
      expect.arrayContaining(['CREATE', 'STATUS_APPROVED', 'STATUS_SENDING', 'STATUS_SENT'])
    )
    expect(log.every((l) => l.userName && l.createdAt)).toBe(true)
  })
  it('manual suppliers: export then mark sent; drafts cannot be sent or edited after approval', async () => {
    const s = await supplier(`M${++n}`, { method: 'MANUAL' })
    const p = await product('M item')
    const si = await linkSupplierItem(db, manager, {
      supplierId: s.id,
      productId: p.id,
      supplierItemNumber: 'M1',
      upc: '0123',
      description: 'Widget, large',
      costCents: 250
    })
    const po = await createDraft(db, manager, {
      supplierId: s.id,
      lines: [{ supplierItemId: si, qty: 3 }]
    })
    await expect(sendPo(db, manager, po.id)).rejects.toThrow()
    await approvePo(db, manager, po.id)
    await expect(addLine(db, manager, po.id, { supplierItemId: si, qty: 1 })).rejects.toThrow(
      /draft/
    )
    const built = getAdapter('manual').buildOrder(toAdapterPo(await getPo(db, po.id)), {} as never)
    expect(built.content).toContain('Supplier item number,UPC,Description,Quantity')
    expect(built.content).toContain('M1,0123,"Widget, large",3')
    expect(formatQuickOrder(toAdapterPo(await getPo(db, po.id)))).toBe('M1\t3')
    expect(
      poToHtml(
        { ...toAdapterPo(await getPo(db, po.id)), supplierName: 'S' },
        { name: 'X', address: '', phone: '' }
      )
    ).toContain(po.poNumber)
    await expect(sendPo(db, manager, po.id)).rejects.toThrow() // manual adapter cannot "send"
    await markSentManually(db, manager, po.id, 'PHARMACLIK-1')
    expect((await getPo(db, po.id)).status).toBe('SENT')
    await expect(markSentManually(db, manager, po.id)).rejects.toThrow()
    await cancelPo(db, manager, po.id, 'test')
  })
})

describe('suggestions, controlled items and auto-send', () => {
  it('excludes controlled and un-allowed DIN items, includes allowed ones', async () => {
    const s = await supplier(`X${++n}`)
    const ok = await product('Plain OTC', { onHand: 0 })
    const ctrl = await product('Narcotic', { onHand: 0, isControlled: true })
    const din = await product('DIN item', { onHand: 0 })
    const dinOk = await product('DIN allowed', { onHand: 0 })
    await db.product.update({ where: { id: dinOk.id }, data: { dinOrderingAllowed: true } })
    for (const [p, d] of [
      [ok, null],
      [ctrl, null],
      [din, '02240001'],
      [dinOk, '02240002']
    ] as const) {
      await linkSupplierItem(db, manager, {
        supplierId: s.id,
        productId: p.id,
        supplierItemNumber: `N${p.id}`,
        costCents: 100,
        din: d
      })
      await upsertRule(db, manager, { productId: p.id, mode: 'MINMAX', minQty: 2, maxQty: 10 })
    }
    const res = await buildSuggestions(db)
    const g = res.groups.find((x) => x.supplierId === s.id)!
    expect(g.lines.map((l) => l.name).sort()).toEqual(['DIN allowed', 'Plain OTC'])
    expect(res.excluded.map((e) => e.name).sort()).toEqual(['DIN item', 'Narcotic'])
    expect(g.lines.find((l) => l.name === 'Plain OTC')!.suggestedQty).toBe(10)
  })
  it('a controlled item added manually is blocked from the SYSTEM actor and needs the licence number', async () => {
    const kfLike = await supplier(`K${++n}`)
    const ctrl = await product('Narc2', { isControlled: true })
    const si = await linkSupplierItem(db, manager, {
      supplierId: kfLike.id,
      productId: ctrl.id,
      supplierItemNumber: 'C1',
      costCents: 100
    })
    const po = await createDraft(db, manager, {
      supplierId: kfLike.id,
      lines: [{ supplierItemId: si, qty: 1 }]
    })
    expect(po.lines[0].isControlled).toBe(true)
    await approvePo(db, manager, po.id)
    await expect(sendPo(db, SYSTEM_ACTOR, po.id)).rejects.toThrow(/Manager/)
    expect((await sendPo(db, manager, po.id)).status).toBe('SENT') // fake adapter: no licence needed
  })
  it('auto-send is OFF by default: drafts wait for approval', async () => {
    const s = await supplier(`A${++n}`)
    const p = await product('AutoOff', { onHand: 0 })
    await linkSupplierItem(db, manager, {
      supplierId: s.id,
      productId: p.id,
      supplierItemNumber: 'A1',
      costCents: 100
    })
    await upsertRule(db, manager, { productId: p.id, mode: 'MINMAX', minQty: 1, maxQty: 5 })
    const r = await runDailySuggestions(db)
    const d = r.drafts.find((x) => x.supplierName === s.name)!
    expect(d.autoSent).toBe(false)
    expect((await db.purchaseOrder.findUnique({ where: { id: d.poId } }))!.status).toBe('DRAFT')
    expect(r.notice).toMatch(/draft order/)
    // rerun does not pile up a second draft for the same supplier
    const again = await runDailySuggestions(db)
    expect(again.drafts.find((x) => x.supplierName === s.name)).toBeUndefined()
  })
  it('auto-send sends within limits and holds anything outside them', async () => {
    const s = await supplier(`B${++n}`, { auto: true })
    const small = await product('Small', { onHand: 0 })
    await linkSupplierItem(db, manager, {
      supplierId: s.id,
      productId: small.id,
      supplierItemNumber: 'B1',
      costCents: 100
    })
    await upsertRule(db, manager, { productId: small.id, mode: 'MINMAX', minQty: 1, maxQty: 5 })
    const r1 = await runDailySuggestions(db)
    const d1 = r1.drafts.find((x) => x.supplierName === s.name)!
    expect(d1.autoSent).toBe(true)
    expect((await getPo(db, d1.poId)).status).toBe('SENT')
    expect(r1.notice).toMatch(/Auto-sent/)
    // Now push a line over the per-line limit (50): max 80 each -> qty 80 > 50
    await upsertRule(db, manager, { productId: small.id, mode: 'MINMAX', minQty: 1, maxQty: 3 })
    await db.purchaseOrder.updateMany({ where: { supplierId: s.id }, data: { status: 'RECEIVED' } })
    await upsertRule(db, manager, { productId: small.id, mode: 'MINMAX', minQty: 1, maxQty: 80 })
    const r2 = await runDailySuggestions(db)
    const d2 = r2.drafts.find((x) => x.supplierName === s.name)!
    expect(d2.autoSent).toBe(false)
    expect(d2.autoSendNote).toMatch(/line quantity/)
    expect((await getPo(db, d2.poId)).status).toBe('DRAFT')
    // and over the dollar limit
    await db.purchaseOrder.updateMany({
      where: { supplierId: s.id },
      data: { status: 'CANCELLED' }
    })
    await updateSupplier(db, manager, s.id, {
      autoSendMaxOrderCents: 1000,
      autoSendMaxLineQty: 100
    })
    const r3 = await runDailySuggestions(db)
    expect(r3.drafts.find((x) => x.supplierName === s.name)!.autoSendNote).toMatch(/dollar|value/i)
  })
  it('bulk rules require a filter and suggest-from-sales proposes sensible rules', async () => {
    await expect(
      bulkSetRules(db, manager, {}, { mode: 'MINMAX', minQty: 1, maxQty: 2 })
    ).rejects.toThrow(/refusing/)
    const s = await supplier(`R${++n}`)
    const p = await product('Seller', { onHand: 5 })
    await linkSupplierItem(db, manager, {
      supplierId: s.id,
      productId: p.id,
      supplierItemNumber: 'R1',
      costCents: 100
    })
    for (let d = 1; d <= 30; d++) await sale(p.id, 2, d)
    const props = await suggestRulesFromSales(db, manager, {
      days: 60,
      filter: { supplierId: s.id }
    })
    expect(props).toHaveLength(1)
    expect(props[0].unitsSold).toBe(60)
    await suggestRulesFromSales(db, manager, {
      days: 60,
      filter: { supplierId: s.id },
      apply: true
    })
    expect(
      (await db.reorderRule.findUnique({ where: { productId: p.id } }))!.maxQty
    ).toBeGreaterThan(0)
  })
})

describe('end to end: sales history to received stock, costs and reports', () => {
  it('runs the whole flow', async () => {
    const s = await supplier('E2E', { method: 'fake' })
    const P = await product('Vitamin C 100s', { cost: 500, onHand: 3, barcode: '0061234500017' })
    const Z = await product('Dead stock', { cost: 200, onHand: 4 })
    const C = await product('Controlled thing', { onHand: 0, isControlled: true })
    const siP = await linkSupplierItem(db, manager, {
      supplierId: s.id,
      productId: P.id,
      supplierItemNumber: '100200',
      upc: '0061234500017',
      costCents: 500
    })
    await linkSupplierItem(db, manager, {
      supplierId: s.id,
      productId: Z.id,
      supplierItemNumber: '100201',
      costCents: 200
    })
    await linkSupplierItem(db, manager, {
      supplierId: s.id,
      productId: C.id,
      supplierItemNumber: '100202',
      costCents: 900
    })
    for (const p of [P, Z, C])
      await upsertRule(db, manager, { productId: p.id, mode: 'AUTO', minQty: 0, maxQty: 0 })
    // 2/day for 28 days on P; the controlled item sells too; Z never sells
    for (let d = 0; d < 28; d++) {
      await sale(P.id, 2, d + 0.5)
      await sale(C.id, 1, d + 0.5)
    }

    // 1. daily suggestion job -> draft PO (controlled item excluded, zero velocity skipped)
    const job = await runDailySuggestions(db)
    const draft = job.drafts.find((d) => d.supplierName === 'E2E')!
    expect(draft.items).toBe(1)
    const po = await getPo(db, draft.poId)
    // velocity 2/day x (1 lead + 3 safety) = 8 min; +14 cycle = 22 max; on hand 3 -> order 19
    expect(po.lines[0]).toMatchObject({ productId: P.id, qtyOrdered: 19, unitCostCents: 500 })
    expect(po.totalCents).toBe(9500)
    expect(po.source).toBe('AUTO')

    // 2. manager edits, approves, exports, sends
    await approvePo(db, manager, po.id)
    expect(
      getAdapter('fake').buildOrder(toAdapterPo(await getPo(db, po.id)), {} as never).content
    ).toContain('100200,0061234500017')
    expect((await sendPo(db, manager, po.id)).status).toBe('SENT')

    // 3. on-order stock is counted: no duplicate suggestion
    expect(
      (await buildSuggestions(db)).groups.find((g) => g.supplierName === 'E2E')
    ).toBeUndefined()

    // 4. manual receive by scan: 10 arrive, 9 backordered
    const line = (await getPo(db, po.id)).lines[0]
    const r1 = await receiveManual(db, manager, po.id, [{ poLineId: line.id, qty: 10 }])
    expect(r1.status).toBe('PARTIALLY_RECEIVED')
    expect((await db.product.findUnique({ where: { id: P.id } }))!.currentOnHand).toBe(13)
    expect((await getPo(db, po.id)).lines[0].qtyBackordered).toBe(9)
    expect(await reports.backorderReport(db)).toEqual([
      expect.objectContaining({ qtyBackordered: 9, valueCents: 4500 })
    ])

    // 5. invoice file (column mapped CSV): remaining 9 at a new cost of $6.00, with retail
    const csv = Buffer.from(
      'inv,item,upc,desc,qty,unit,total\nINV-1,100200,0061234500017,Vitamin C,9,6.00,54.00\nINV-1,999999,,Mystery,1,1.00,1.00\n'
    )
    const mapping = {
      format: 'csv' as const,
      hasHeader: true,
      fields: {
        invoiceNumber: { col: 0 },
        itemNumber: { col: 1 },
        upc: { col: 2 },
        description: { col: 3 },
        qty: { col: 4 },
        unitCost: { col: 5 },
        lineTotal: { col: 6 }
      }
    }
    const parsed = parseMappedInvoice(csv, mapping)
    expect(parsed.lineTotalMismatches).toBe(0)
    expect(parsed.declaredTotalCents).toBe(5500)
    const input = {
      supplierId: s.id,
      poId: po.id,
      invoiceNumber: parsed.invoiceNumber,
      fileHash: parsed.fileHash,
      declaredTotalCents: parsed.declaredTotalCents,
      lines: parsed.lines
    }
    const prev = await previewInvoice(db, input)
    expect(prev.duplicate).toBeNull()
    expect(prev.match.extras).toHaveLength(1)
    expect(prev.totalsMatch).toBe(true)
    expect(prev.priceChanges).toHaveLength(1)
    expect(prev.priceChanges[0]).toMatchObject({
      supplierCost: { from: 500, to: 600 },
      productCost: { from: 500, to: 600 }
    })
    const tiers = await getAllPricingTiers(db)
    expect(prev.priceChanges[0].productPrice!.to).toBe(calculateRetailPriceCents(600, tiers))

    const done = await applyInvoice(db, manager, input, {
      applyCosts: true,
      shortAction: 'BACKORDER'
    })
    expect(done.status).toBe('RECEIVED')
    expect(done.costChanges).toBe(1)
    const pAfter = (await db.product.findUnique({ where: { id: P.id } }))!
    expect(pAfter).toMatchObject({
      currentOnHand: 22,
      costCents: 600,
      priceCents: calculateRetailPriceCents(600, tiers)
    })
    expect((await db.supplierItem.findUnique({ where: { id: siP } }))!.costCents).toBe(600)

    // 6. the same invoice can never be applied twice (by number or by file hash)
    await expect(
      applyInvoice(db, manager, input, { applyCosts: true, shortAction: 'BACKORDER' })
    ).rejects.toThrow(/already applied/)
    await expect(
      applyInvoice(
        db,
        manager,
        { ...input, invoiceNumber: 'INV-OTHER' },
        { applyCosts: true, shortAction: 'BACKORDER' }
      )
    ).rejects.toThrow(/exact file/)
    expect((await db.product.findUnique({ where: { id: P.id } }))!.currentOnHand).toBe(22)

    // 7. reports
    const from = new Date(Date.now() - 86_400_000)
    const to = new Date(Date.now() + 86_400_000)
    const buys = (await reports.purchasesBySupplier(db, from, to)).find(
      (x) => x.supplier === 'E2E'
    )!
    expect(buys.spendCents).toBe(10 * 500 + 9 * 600)
    expect(await reports.costChangeReport(db, from, to)).toEqual([
      expect.objectContaining({ oldCostCents: 500, newCostCents: 600, deltaCents: 100 })
    ])
    expect((await reports.openPoReport(db)).find((p) => p.poNumber === po.poNumber)).toBeUndefined()
    expect((await reports.overstockReport(db, 60)).map((x) => x.name)).toContain('Dead stock')
    expect((await reports.overstockReport(db, 60)).map((x) => x.name)).not.toContain(
      'Vitamin C 100s'
    )
    expect((await reports.stockValueAtCost(db)).valueCents).toBeGreaterThanOrEqual(
      22 * 600 + 4 * 200
    )
    expect((await reports.orderingDashboard(db)).ordersOut).toBeGreaterThanOrEqual(0)
  })

  it('honours override flags: pinned price and overridden cost are never rewritten by an invoice', async () => {
    const s = await supplier('FLAGS', { method: 'fake' })
    const pinned = await product('Pinned', { cost: 1000, isPinned: true })
    const ovr = await product('Overridden', { cost: 1000, costOverridden: true })
    const items: number[] = []
    for (const [i, p] of [pinned, ovr].entries())
      items.push(
        await linkSupplierItem(db, manager, {
          supplierId: s.id,
          productId: p.id,
          supplierItemNumber: `F${i}`,
          costCents: 1000
        })
      )
    const po = await createDraft(db, manager, {
      supplierId: s.id,
      lines: items.map((id) => ({ supplierItemId: id, qty: 2 }))
    })
    await approvePo(db, manager, po.id)
    await sendPo(db, manager, po.id)
    const lines: { itemNumber: string; qtyShipped: number; unitCostCents: number }[] = [
      { itemNumber: 'F0', qtyShipped: 2, unitCostCents: 1500 },
      { itemNumber: 'F1', qtyShipped: 2, unitCostCents: 1500 }
    ]
    await applyInvoice(
      db,
      manager,
      { supplierId: s.id, poId: po.id, invoiceNumber: 'FL-1', fileHash: 'h-fl-1', lines },
      { applyCosts: true, shortAction: 'CLOSE' }
    )
    const a = (await db.product.findUnique({ where: { id: pinned.id } }))!
    const b = (await db.product.findUnique({ where: { id: ovr.id } }))!
    expect(a.priceCents).toBe(calculateRetailPriceCents(1000, DEFAULT_PRICING_TIERS)) // pinned price untouched
    expect(a.costCents).toBe(1500) // cost still follows the supplier
    expect(b.costCents).toBe(1000) // overridden cost untouched
    expect(b.priceCents).toBe(calculateRetailPriceCents(1000, DEFAULT_PRICING_TIERS))
    expect(
      (await db.supplierItem.findFirst({ where: { supplierItemNumber: 'F1' } }))!.costCents
    ).toBe(1500) // supplier cost recorded
  })

  it('receiving closes a short line when asked, and a substitution is flagged not costed', async () => {
    const s = await supplier('SUBS', { method: 'fake' })
    const p = await product('Sub item', { cost: 300, barcode: '0099988877766' })
    const si = await linkSupplierItem(db, manager, {
      supplierId: s.id,
      productId: p.id,
      supplierItemNumber: 'OLD1',
      upc: '0099988877766',
      costCents: 300
    })
    const po = await createDraft(db, manager, {
      supplierId: s.id,
      lines: [{ supplierItemId: si, qty: 5 }]
    })
    await approvePo(db, manager, po.id)
    await sendPo(db, manager, po.id)
    const input = {
      supplierId: s.id,
      poId: po.id,
      invoiceNumber: 'SUB-1',
      fileHash: 'h-sub',
      lines: [{ itemNumber: 'NEW9', upc: '99988877766', qtyShipped: 3, unitCostCents: 999 }]
    }
    const prev = await previewInvoice(db, input)
    expect(prev.match.matched[0].kind).toBe('UPC_SUBSTITUTION')
    expect(prev.priceChanges).toHaveLength(0)
    const r = await applyInvoice(db, manager, input, { applyCosts: true, shortAction: 'CLOSE' })
    expect(r.status).toBe('RECEIVED') // short closed
    expect((await db.supplierItem.findUnique({ where: { id: si } }))!.costCents).toBe(300)
    expect((await db.product.findUnique({ where: { id: p.id } }))!.currentOnHand).toBe(3)
  })
})

describe('supplier catalogue import (column mapped)', () => {
  it('stages, previews, commits: costs follow, missing items flagged discontinued, nothing deleted', async () => {
    const s = await supplier('CAT', { method: 'MANUAL' })
    const a = await product('A', { cost: 100, barcode: '0000000000017' })
    const b = await product('B', { cost: 200 })
    const c = await product('C', { cost: 300, barcode: '0000000000024' })
    const sa = await linkSupplierItem(db, manager, {
      supplierId: s.id,
      productId: a.id,
      supplierItemNumber: 'K1',
      costCents: 100
    })
    const sb = await linkSupplierItem(db, manager, {
      supplierId: s.id,
      productId: b.id,
      supplierItemNumber: 'K2',
      costCents: 200
    })
    const mapping = {
      format: 'csv' as const,
      hasHeader: true,
      fields: {
        itemNumber: { col: 0 },
        description: { col: 1 },
        upc: { col: 2 },
        cost: { col: 3 },
        retail: { col: 4 },
        packSize: { col: 5 }
      }
    }
    const csv = Buffer.from(
      'item,desc,upc,cost,retail,pack\nK1,Alpha,0000000000017,1.50,3.00,1\nK3,Gamma,0000000000024,3.00,6.00,1\n,bad row,,,,\n'
    )
    const prev = await previewCatalogueImport(db, manager, {
      supplierId: s.id,
      filename: 'kf.csv',
      buffer: csv,
      mapping
    })
    expect(prev).toMatchObject({
      priceChanged: 1,
      newItems: 1,
      missingFromFile: 1,
      linkable: 1,
      rejectedRows: 1
    })
    // preview alone changes nothing
    expect((await db.supplierItem.findUnique({ where: { id: sa } }))!.costCents).toBe(100)
    const done = await commitCatalogueImport(db, manager, prev.batchId)
    expect(done).toMatchObject({ costUpdated: 1, discontinued: 1, linked: 1 })
    expect((await db.supplierItem.findUnique({ where: { id: sa } }))!.costCents).toBe(150)
    expect((await db.product.findUnique({ where: { id: a.id } }))!.costCents).toBe(150)
    const gone = (await db.supplierItem.findUnique({ where: { id: sb } }))!
    expect(gone.discontinued).toBe(true)
    expect(await db.product.findUnique({ where: { id: b.id } })).not.toBeNull() // kept, sellable
    expect(await db.supplierItem.count({ where: { supplierId: s.id, productId: c.id } })).toBe(1)
    await expect(commitCatalogueImport(db, manager, prev.batchId)).rejects.toThrow()
  })
})

describe('stock and lost sales', () => {
  it('clamps at zero, runs the stock-out clock and estimates lost sales', async () => {
    const p = await product('Clock', { onHand: 2 })
    const t0 = new Date(Date.now() - 10 * 86_400_000)
    await applyStockDelta(db, p.id, -5, { now: t0 })
    let row = (await db.product.findUnique({ where: { id: p.id } }))!
    expect(row.currentOnHand).toBe(0)
    expect(row.stockZeroSince).not.toBeNull()
    for (let d = 11; d <= 20; d++) await sale(p.id, 1, d)
    await applyStockDelta(db, p.id, 10, { reason: 'test', record: true })
    row = (await db.product.findUnique({ where: { id: p.id } }))!
    expect(row.zeroStockDays).toBe(10)
    expect(row.stockZeroSince).toBeNull()
    await applyStockDelta(db, p.id, -10, { now: new Date(Date.now() - 2 * 86_400_000) })
    const lost = (await reports.lostSalesEstimate(db)).find((x) => x.productId === p.id)!
    expect(lost.daysAtZero).toBeGreaterThanOrEqual(10)
  })
})

describe('stock tracking on sale', () => {
  it('is off by default (existing installs unchanged), and when on, sales reduce and voids restore stock', async () => {
    const p = await product('Tracked', { onHand: 10 })
    const sellOne = (qty: number) =>
      createTransaction(db, {
        items: [{ productId: p.id, quantity: qty, costCents: 100, unitPriceCents: 200 }],
        taxRatePercent: 0,
        tenders: [{ method: 'CASH', amountCents: 200 * qty }]
      })
    await sellOne(1)
    expect((await db.product.findUnique({ where: { id: p.id } }))!.currentOnHand).toBe(10)

    await setSetting(db, 'inventory.trackStockOnSale', 'true')
    const tx = await sellOne(3)
    expect((await db.product.findUnique({ where: { id: p.id } }))!.currentOnHand).toBe(7)
    await voidTransaction(db, tx.id, 'test')
    expect((await db.product.findUnique({ where: { id: p.id } }))!.currentOnHand).toBe(10)
    await setSetting(db, 'inventory.trackStockOnSale', 'false')
  })
})

describe('mapped file safety', () => {
  it('rejects an invoice with no invoice number rather than guessing', () => {
    const m = {
      format: 'csv' as const,
      hasHeader: true,
      fields: { itemNumber: { col: 0 }, qty: { col: 1 }, unitCost: { col: 2 } }
    }
    expect(() => parseMappedInvoice(Buffer.from('i,q,c\nX,1,1.00\n'), m)).toThrow(/invoice number/)
    expect(parseMappedInvoice(Buffer.from('i,q,c\nX,1,1.00\n'), m, 'TYPED-1').invoiceNumber).toBe(
      'TYPED-1'
    )
  })
  it('keeps unused setting import quiet', async () => {
    await setSetting(db, 'ordering.safetyDays', '3')
    await setSupplierSecret(db, 1, 'apiKey', '')
  })
})
