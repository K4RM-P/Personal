import type { PrismaClient } from '@prisma/client'
import { basename } from 'node:path'
import {
  guessMapping,
  phoneDigits,
  validateImportRows,
  type ImportFileDTO,
  type ImportMapping,
  type ImportPreviewDTO,
  type ImportResultDTO,
  type ImportRow,
  type ImportUndoDTO
} from '../../shared/customerImport'
import { customerLedgerInternals } from '../db/queries/customerQueries'
import { clearReportCache } from '../db/queries/reportQueries'
import { parseSpreadsheet } from './spreadsheet'

export const OPENING_BALANCE_NOTE = 'Opening balance carried over'
const MAX_ROWS = 20_000

function read(buf: Buffer, path: string): { headers: string[]; data: string[][] } {
  const rows = parseSpreadsheet(buf, path)
  if (rows.length < 2) throw new Error('This file has no customer rows.')
  if (rows.length - 1 > MAX_ROWS) throw new Error(`Import at most ${MAX_ROWS} customers at a time.`)
  return { headers: rows[0].map((h) => h.trim()), data: rows.slice(1) }
}

export function describeImportFile(buf: Buffer, path: string): ImportFileDTO {
  const { headers, data } = read(buf, path)
  return {
    fileName: basename(path),
    headers,
    sample: data.slice(0, 5),
    rowCount: data.length,
    mapping: guessMapping(headers)
  }
}

async function validate(
  db: PrismaClient,
  buf: Buffer,
  path: string,
  mapping: ImportMapping
): Promise<ImportRow[]> {
  if (mapping.firstName === undefined && mapping.lastName === undefined)
    throw new Error('Choose which column holds the customer name.')
  const existing = await db.customer.findMany({
    where: { deletedAt: null },
    select: { phoneNormalized: true, email: true }
  })
  return validateImportRows(read(buf, path).data, mapping, existing)
}

export async function previewImport(
  db: PrismaClient,
  buf: Buffer,
  path: string,
  mapping: ImportMapping
): Promise<ImportPreviewDTO> {
  const rows = await validate(db, buf, path, mapping)
  const good = rows.filter((r) => r.errors.length === 0)
  return {
    rows: rows.slice(0, 20),
    total: rows.length,
    ready: good.length,
    problems: rows.filter((r) => r.errors.length > 0).slice(0, 200),
    owedCents: good.reduce((sum, r) => sum + r.balanceCents, 0)
  }
}

export async function commitImport(
  db: PrismaClient,
  buf: Buffer,
  path: string,
  mapping: ImportMapping,
  userId: number
): Promise<ImportResultDTO> {
  const rows = await validate(db, buf, path, mapping)
  const good = rows.filter((r) => r.errors.length === 0)
  if (good.length === 0) throw new Error('No rows are ready to import.')

  const result = await db.$transaction(
    async (tx) => {
      const batch = await tx.customerImportBatch.create({
        data: { fileName: basename(path), customerCount: good.length, createdByUserId: userId }
      })
      let balances = 0
      for (const r of good) {
        const now = new Date()
        const customer = await tx.customer.create({
          data: {
            firstName: r.firstName,
            lastName: r.lastName,
            phone: r.phone || null,
            phoneNormalized: r.phone ? phoneDigits(r.phone) : null,
            address: '',
            email: r.email || null,
            notes: r.notes || null,
            createdByUserId: userId,
            importBatchId: batch.id,
            // Equal timestamps are how undo knows the customer has not been edited since.
            createdAt: now,
            updatedAt: now
          }
        })
        if (r.balanceCents === 0) continue
        // Owing is a negative ledger amount; credit with the pharmacy is positive.
        const entry = await customerLedgerInternals.appendCreditEntry(
          tx,
          customer.id,
          'OPENING_BALANCE',
          -r.balanceCents,
          { note: OPENING_BALANCE_NOTE, createdByUserId: userId }
        )
        await tx.creditLedgerEntry.update({
          where: { id: entry.id },
          data: { importBatchId: batch.id }
        })
        balances++
      }
      return { batchId: batch.id, balances }
    },
    { timeout: 120_000, maxWait: 10_000 }
  )
  clearReportCache()
  return {
    ...result,
    customers: good.length,
    skipped: rows.length - good.length,
    owedCents: good.reduce((sum, r) => sum + r.balanceCents, 0)
  }
}

/** The most recent import that can still be undone. */
export async function lastImport(
  db: PrismaClient
): Promise<{ batchId: number; fileName: string; customers: number; createdAt: string } | null> {
  const b = await db.customerImportBatch.findFirst({
    where: { undoneAt: null },
    orderBy: { id: 'desc' }
  })
  return b
    ? {
        batchId: b.id,
        fileName: b.fileName,
        customers: b.customerCount,
        createdAt: b.createdAt.toISOString()
      }
    : null
}

/** Removes the batch's customers that nothing has touched since, with their opening entry. */
export async function undoImport(db: PrismaClient, batchId: number): Promise<ImportUndoDTO> {
  const result = await db.$transaction(
    async (tx) => {
      const batch = await tx.customerImportBatch.findUniqueOrThrow({ where: { id: batchId } })
      if (batch.undoneAt) throw new Error('This import has already been undone.')
      const customers = await tx.customer.findMany({
        where: { importBatchId: batchId },
        include: {
          ledgerEntries: true,
          _count: { select: { transactions: true, blisterPacks: true, pointEvents: true } }
        }
      })
      const untouched = customers.filter(
        (c) =>
          c.updatedAt.getTime() === c.createdAt.getTime() &&
          c._count.transactions + c._count.blisterPacks + c._count.pointEvents === 0 &&
          c.ledgerEntries.every((e) => e.importBatchId === batchId)
      )
      const ids = untouched.map((c) => c.id)
      await tx.creditLedgerEntry.deleteMany({
        where: { customerId: { in: ids }, importBatchId: batchId }
      })
      await tx.customer.deleteMany({ where: { id: { in: ids } } })
      await tx.customerImportBatch.update({
        where: { id: batchId },
        data: { undoneAt: new Date() }
      })
      return { removed: ids.length, kept: customers.length - ids.length }
    },
    { timeout: 120_000, maxWait: 10_000 }
  )
  clearReportCache()
  return result
}
