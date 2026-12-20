import { BrowserWindow, dialog, ipcMain } from 'electron'
import type { PrismaClient } from '@prisma/client'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { IPC } from '../../shared/channels'
import type { PoStatus } from '../../shared/ordering'
import type {
  FilePeekDTO,
  OrderingNoticeDTO,
  OrderingReportName,
  OrderingSettingsDTO,
  PoDTO,
  PoExportDTO,
  PoRowDTO,
  ReceiveLineDTO,
  RuleFilterDTO,
  StockoutRequestDTO,
  SupplierPatchDTO,
  TabularMappingDTO
} from '../../shared/orderingTypes'
import { getSession, requireManager } from '../auth/session'
import { getSetting, getStoreInfo, setSetting } from '../db/queries/settingsQueries'
import { printToPdf } from '../receipt/receiptPrinter'
import { getAdapter, listAdapterKeys } from '../ordering/adapters/registry'
import {
  commitCatalogueImport,
  discardCatalogueImport,
  loadMapping,
  parseMappedInvoice,
  previewCatalogueImport,
  saveMapping
} from '../ordering/catalogueImport'
import { formatQuickOrder, poToHtml } from '../ordering/exports'
import {
  addLine,
  approvePo,
  cancelPo,
  createDraft,
  getPo,
  listPos,
  markSentManually,
  reopenFailed,
  resolveUnknown,
  removeLine,
  runDailySuggestions,
  sendPo,
  toAdapterPo,
  unapprovePo,
  updateLineQty,
  type PoWithLines
} from '../ordering/poService'
import { applyInvoice, previewInvoice, receiveManual } from '../ordering/receiving'
import * as reports from '../ordering/reports'
import {
  bulkSetRules,
  deleteRule,
  listRules,
  suggestRulesFromSales,
  upsertRule
} from '../ordering/rules'
import { buildSuggestions } from '../ordering/suggestions'
import {
  createOtherSupplier,
  ensureDefaultSuppliers,
  linkFromWebcat,
  linkSupplierItem,
  listSupplierItems,
  listSuppliers,
  setProductOrderingFlags,
  toAdapterSupplier,
  updateSupplier,
  updateSupplierItem
} from '../ordering/suppliers'
import { readFileBuffer } from '../ordering/tabular'
import type { Actor } from '../ordering/types'

function managerActor(): Actor {
  const s = requireManager()
  return { userId: s.userId, name: s.fullName }
}
function anyActor(): Actor {
  const s = getSession()
  if (!s) throw new Error("You don't have permission to access this feature")
  return { userId: s.userId, name: s.fullName }
}

function toPoDto(po: PoWithLines): PoDTO {
  const { supplier, ...rest } = po
  return {
    ...rest,
    status: po.status as PoStatus,
    supplierName: supplier.name,
    orderingMethod: supplier.orderingMethod
  }
}

export function broadcastOrderingNotice(text: string): void {
  const payload: OrderingNoticeDTO = { at: new Date().toISOString(), text }
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send(IPC.ORD_NOTICE_EVENT, payload)
}

export function registerOrderingHandlers(db: PrismaClient): void {
  const mgr = <A extends unknown[], R>(
    channel: string,
    fn: (actor: Actor, ...a: A) => Promise<R> | R
  ): void => {
    ipcMain.handle(channel, (_e, ...args: unknown[]) => fn(managerActor(), ...(args as A)))
  }

  // ---- suppliers
  mgr(IPC.ORD_SUPPLIERS_LIST, async () => {
    await ensureDefaultSuppliers(db)
    return listSuppliers(db)
  })
  mgr(IPC.ORD_ADAPTERS_LIST, () => listAdapterKeys())
  mgr(IPC.ORD_SUPPLIER_UPDATE, (a, id: number, patch: SupplierPatchDTO) =>
    updateSupplier(db, a, id, patch)
  )
  mgr(
    IPC.ORD_SUPPLIER_CREATE,
    async (a, name: string) => (await createOtherSupplier(db, a, name)).id
  )
  mgr(IPC.ORD_LINK_WEBCAT, (a, supplierId: number) => linkFromWebcat(db, a, supplierId))
  mgr(IPC.ORD_ITEMS_LIST, (_a, f: { supplierId?: number; productId?: number; search?: string }) =>
    listSupplierItems(db, f)
  )
  mgr(IPC.ORD_ITEM_LINK, (a, input: Parameters<typeof linkSupplierItem>[2]) =>
    linkSupplierItem(db, a, input)
  )
  mgr(IPC.ORD_ITEM_UPDATE, (a, id: number, patch: Parameters<typeof updateSupplierItem>[3]) =>
    updateSupplierItem(db, a, id, patch)
  )
  mgr(
    IPC.ORD_PRODUCT_FLAGS,
    (a, productId: number, flags: { isControlled?: boolean; dinOrderingAllowed?: boolean }) =>
      setProductOrderingFlags(db, a, productId, flags)
  )
  // Any signed-in user: cashiers search items to add "we're out of this" requests. No cost shown.
  ipcMain.handle(IPC.ORD_PRODUCT_SEARCH, (_e, q: string) => {
    anyActor()
    const term = String(q ?? '').trim()
    if (!term) return []
    return db.product.findMany({
      where: {
        discontinued: false,
        OR: [
          { name: { contains: term } },
          { sku: { contains: term } },
          { barcode: { contains: term } }
        ]
      },
      select: { id: true, name: true, sku: true, barcode: true },
      take: 30
    })
  })

  // ---- rules
  mgr(IPC.ORD_RULES_LIST, (_a, f: RuleFilterDTO) => listRules(db, f))
  mgr(IPC.ORD_RULE_UPSERT, (a, r: Parameters<typeof upsertRule>[2]) => upsertRule(db, a, r))
  mgr(IPC.ORD_RULE_DELETE, (a, productId: number) => deleteRule(db, a, productId))
  mgr(IPC.ORD_RULES_BULK, (a, filter: RuleFilterDTO, rule: Parameters<typeof bulkSetRules>[3]) =>
    bulkSetRules(db, a, filter, rule)
  )
  mgr(
    IPC.ORD_RULES_SUGGEST,
    (a, opts: { days?: number; filter?: RuleFilterDTO; apply?: boolean; overwrite?: boolean }) =>
      suggestRulesFromSales(db, a, opts)
  )

  // ---- order pad and "we're out of this" requests: cashiers may view and add requests
  ipcMain.handle(IPC.ORD_PAD, () => {
    anyActor()
    return buildSuggestions(db)
  })
  ipcMain.handle(
    IPC.ORD_REQUEST_CREATE,
    async (_e, input: { productId?: number | null; note?: string; qty?: number }) => {
      const a = anyActor()
      await db.stockoutRequest.create({
        data: {
          productId: input.productId ?? null,
          note: (input.note ?? '').slice(0, 300),
          qty: Math.max(1, Math.floor(input.qty ?? 1)),
          requestedBy: a.name
        }
      })
    }
  )
  ipcMain.handle(IPC.ORD_REQUESTS_LIST, async (): Promise<StockoutRequestDTO[]> => {
    anyActor()
    const rows = await db.stockoutRequest.findMany({
      where: { status: 'OPEN' },
      orderBy: { id: 'desc' },
      take: 100
    })
    const names = new Map(
      (
        await db.product.findMany({
          where: { id: { in: rows.map((r) => r.productId).filter((x): x is number => x != null) } },
          select: { id: true, name: true }
        })
      ).map((p) => [p.id, p.name])
    )
    return rows.map((r) => ({
      ...r,
      productName: r.productId ? (names.get(r.productId) ?? '') : ''
    }))
  })
  mgr(IPC.ORD_REQUEST_UPDATE, (_a, id: number, status: 'ORDERED' | 'DISMISSED') =>
    db.stockoutRequest.update({ where: { id }, data: { status } })
  )

  // ---- purchase orders
  mgr(
    IPC.ORD_PO_LIST,
    async (_a, f: { status?: PoStatus[]; supplierId?: number }): Promise<PoRowDTO[]> =>
      (await listPos(db, f)).map((p) => ({
        id: p.id,
        poNumber: p.poNumber,
        supplierName: p.supplier.name,
        status: p.status as PoStatus,
        source: p.source,
        totalCents: p.totalCents,
        lineCount: p._count.lines,
        createdAt: p.createdAt
      }))
  )
  mgr(IPC.ORD_PO_GET, async (_a, id: number) => toPoDto(await getPo(db, id)))
  mgr(
    IPC.ORD_PO_CREATE,
    async (a, supplierId: number, lines: { supplierItemId: number; qty: number }[]) =>
      toPoDto(await createDraft(db, a, { supplierId, lines, source: 'MANUAL' }))
  )
  mgr(IPC.ORD_PO_ADD_LINE, (a, poId: number, line: { supplierItemId: number; qty: number }) =>
    addLine(db, a, poId, line)
  )
  mgr(IPC.ORD_PO_LINE_QTY, (a, lineId: number, qty: number) => updateLineQty(db, a, lineId, qty))
  mgr(IPC.ORD_PO_LINE_REMOVE, (a, lineId: number) => removeLine(db, a, lineId))
  mgr(IPC.ORD_PO_APPROVE, (a, id: number) => approvePo(db, a, id))
  mgr(IPC.ORD_PO_UNAPPROVE, (a, id: number) => unapprovePo(db, a, id))
  mgr(IPC.ORD_PO_SEND, (a, id: number) => sendPo(db, a, id))
  mgr(IPC.ORD_PO_MARK_SENT, (a, id: number, ref?: string) => markSentManually(db, a, id, ref))
  mgr(IPC.ORD_PO_RESOLVE_UNKNOWN, (a, id: number, r: 'SENT' | 'NOT_SENT') =>
    resolveUnknown(db, a, id, r)
  )
  mgr(IPC.ORD_PO_REOPEN, (a, id: number) => reopenFailed(db, a, id))
  mgr(IPC.ORD_PO_CANCEL, (a, id: number, reason: string) => cancelPo(db, a, id, reason))
  mgr(IPC.ORD_PO_EXPORT, async (_a, id: number): Promise<PoExportDTO> => {
    const po = await getPo(db, id)
    const ap = toAdapterPo(po)
    const csv = getAdapter('manual').buildOrder(ap, await toAdapterSupplier(db, po.supplier))
    return { csv: csv.content, csvFilename: csv.filename, quickOrder: formatQuickOrder(ap) }
  })
  mgr(IPC.ORD_PO_SAVE_FILE, async (_a, id: number, kind: 'pdf' | 'csv'): Promise<string | null> => {
    const po = await getPo(db, id)
    const ap = toAdapterPo(po)
    const sup = await toAdapterSupplier(db, po.supplier)
    const res = await dialog.showSaveDialog({
      title: kind === 'pdf' ? 'Save purchase order as PDF' : 'Save purchase order as CSV',
      defaultPath: `${po.poNumber}.${kind}`,
      filters: [{ name: kind.toUpperCase(), extensions: [kind] }]
    })
    if (res.canceled || !res.filePath) return null
    if (kind === 'csv')
      writeFileSync(res.filePath, getAdapter('manual').buildOrder(ap, sup).content)
    else {
      const store = await getStoreInfo(db)
      const account = sup.has('accountNumber') ? await sup.secret('accountNumber') : undefined
      const html = poToHtml(
        { ...ap, supplierName: po.supplier.name, accountNumber: account },
        store
      )
      const { pdfDataUrl } = await printToPdf(html, po.poNumber)
      writeFileSync(res.filePath, Buffer.from(pdfDataUrl.split(',')[1], 'base64'))
    }
    return res.filePath
  })

  // ---- receiving
  mgr(IPC.ORD_RECEIVE_MANUAL, (a, poId: number, lines: ReceiveLineDTO[]) =>
    receiveManual(db, a, poId, lines)
  )
  mgr(IPC.ORD_FILE_PICK, async (_a, title: string): Promise<FilePeekDTO | null> => {
    const res = await dialog.showOpenDialog({
      title,
      properties: ['openFile'],
      filters: [{ name: 'Data file', extensions: ['csv', 'txt', 'tsv', 'dat', '*'] }]
    })
    if (res.canceled || !res.filePaths[0]) return null
    const path = res.filePaths[0]
    const text = readFileSync(path).toString('utf8')
    return { path, filename: basename(path), lines: text.split(/\r?\n/).slice(0, 15) }
  })
  mgr(IPC.ORD_MAPPING_GET, (_a, kind: 'catalogue' | 'invoice', supplierId: number) =>
    loadMapping(db, kind, supplierId)
  )
  mgr(
    IPC.ORD_MAPPING_SAVE,
    (_a, kind: 'catalogue' | 'invoice', supplierId: number, m: TabularMappingDTO) =>
      saveMapping(db, kind, supplierId, m)
  )
  mgr(
    IPC.ORD_INVOICE_PREVIEW,
    async (
      _a,
      i: {
        path: string
        supplierId: number
        poId: number
        mapping: TabularMappingDTO
        invoiceNumber?: string
        remember?: boolean
      }
    ) => {
      const parsed = parseMappedInvoice(readFileBuffer(i.path), i.mapping, i.invoiceNumber)
      if (i.remember) await saveMapping(db, 'invoice', i.supplierId, i.mapping)
      const prev = await previewInvoice(db, {
        supplierId: i.supplierId,
        poId: i.poId,
        invoiceNumber: parsed.invoiceNumber,
        fileHash: parsed.fileHash,
        declaredTotalCents: parsed.declaredTotalCents,
        lines: parsed.lines
      })
      return {
        invoiceNumber: parsed.invoiceNumber,
        fileHash: parsed.fileHash,
        declaredTotalCents: parsed.declaredTotalCents,
        rejected: parsed.rejected,
        lineTotalMismatches: parsed.lineTotalMismatches,
        lines: parsed.lines,
        ...prev
      }
    }
  )
  mgr(
    IPC.ORD_INVOICE_APPLY,
    (
      a,
      i: {
        path: string
        supplierId: number
        poId: number
        mapping: TabularMappingDTO
        invoiceNumber?: string
        applyCosts: boolean
        shortAction: 'BACKORDER' | 'CLOSE'
      }
    ) => {
      const parsed = parseMappedInvoice(readFileBuffer(i.path), i.mapping, i.invoiceNumber)
      return applyInvoice(
        db,
        a,
        {
          supplierId: i.supplierId,
          poId: i.poId,
          invoiceNumber: parsed.invoiceNumber,
          fileHash: parsed.fileHash,
          declaredTotalCents: parsed.declaredTotalCents,
          lines: parsed.lines
        },
        { applyCosts: i.applyCosts, shortAction: i.shortAction }
      )
    }
  )

  // ---- supplier catalogue import
  mgr(
    IPC.ORD_CAT_PREVIEW,
    (a, i: { supplierId: number; path: string; mapping: TabularMappingDTO; remember?: boolean }) =>
      (async () => {
        if (i.remember) await saveMapping(db, 'catalogue', i.supplierId, i.mapping)
        return previewCatalogueImport(db, a, {
          supplierId: i.supplierId,
          filename: basename(i.path),
          buffer: readFileBuffer(i.path),
          mapping: i.mapping
        })
      })()
  )
  mgr(IPC.ORD_CAT_COMMIT, (a, batchId: number) => commitCatalogueImport(db, a, batchId))
  mgr(IPC.ORD_CAT_DISCARD, (_a, batchId: number) => discardCatalogueImport(db, batchId))

  // ---- reports, dashboard, settings, job
  mgr(
    IPC.ORD_REPORT,
    async (
      _a,
      name: OrderingReportName,
      range?: { from: string; to: string }
    ): Promise<unknown> => {
      const from = range ? new Date(range.from) : new Date(Date.now() - 30 * 86_400_000)
      const to = range ? new Date(range.to) : new Date(Date.now() + 86_400_000)
      switch (name) {
        case 'openPos':
          return reports.openPoReport(db)
        case 'backorders':
          return reports.backorderReport(db)
        case 'purchases':
          return reports.purchasesBySupplier(db, from, to)
        case 'costChanges':
          return reports.costChangeReport(db, from, to)
        case 'stockValue':
          return reports.stockValueAtCost(db)
        case 'overstock':
          return reports.overstockReport(db, 60)
        case 'lostSales':
          return reports.lostSalesEstimate(db)
        default:
          throw new Error('Unknown report')
      }
    }
  )
  mgr(IPC.ORD_DASHBOARD, () => reports.orderingDashboard(db))
  mgr(IPC.ORD_SETTINGS_GET, async (): Promise<OrderingSettingsDTO> => ({
    velocityWindowDays: Number(await getSetting(db, 'ordering.velocityWindowDays')),
    safetyDays: Number(await getSetting(db, 'ordering.safetyDays')),
    cycleDays: Number(await getSetting(db, 'ordering.cycleDays')),
    cheapestSupplier: (await getSetting(db, 'ordering.cheapestSupplier')) === 'true',
    suggestTime: await getSetting(db, 'ordering.suggestTime'),
    trackStockOnSale: (await getSetting(db, 'inventory.trackStockOnSale')) === 'true'
  }))
  mgr(IPC.ORD_SETTINGS_SET, async (_a, s: Partial<OrderingSettingsDTO>) => {
    const int = (n: number | undefined, lo: number, hi: number): n is number =>
      n !== undefined && Number.isInteger(n) && n >= lo && n <= hi
    if (s.velocityWindowDays !== undefined) {
      if (!int(s.velocityWindowDays, 7, 365)) throw new Error('Sales window must be 7 to 365 days')
      await setSetting(db, 'ordering.velocityWindowDays', String(s.velocityWindowDays))
    }
    if (s.safetyDays !== undefined) {
      if (!int(s.safetyDays, 0, 60)) throw new Error('Safety stock must be 0 to 60 days')
      await setSetting(db, 'ordering.safetyDays', String(s.safetyDays))
    }
    if (s.cycleDays !== undefined) {
      if (!int(s.cycleDays, 0, 90)) throw new Error('Order cycle must be 0 to 90 days')
      await setSetting(db, 'ordering.cycleDays', String(s.cycleDays))
    }
    if (s.cheapestSupplier !== undefined)
      await setSetting(db, 'ordering.cheapestSupplier', String(!!s.cheapestSupplier))
    if (s.suggestTime !== undefined) {
      if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(s.suggestTime))
        throw new Error('Use a time like 21:30')
      await setSetting(db, 'ordering.suggestTime', s.suggestTime)
    }
    if (s.trackStockOnSale !== undefined)
      await setSetting(db, 'inventory.trackStockOnSale', String(!!s.trackStockOnSale))
  })
  mgr(IPC.ORD_RUN_SUGGESTIONS, async () => {
    const r = await runDailySuggestions(db)
    if (r.notice) broadcastOrderingNotice(r.notice)
    return r
  })
  mgr(IPC.ORD_NOTICE_GET, async (): Promise<OrderingNoticeDTO | null> => {
    const raw = await getSetting(db, 'ordering.lastNotice')
    return raw ? (JSON.parse(raw) as OrderingNoticeDTO) : null
  })
}
