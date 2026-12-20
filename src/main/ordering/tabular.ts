import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { OrderingError } from './types'

/**
 * Generic column-mapped file reader: the fallback for any supplier whose real format we do
 * not have a spec for. The USER defines the mapping (saved per supplier); nothing about a
 * supplier's layout is assumed. Supports CSV/TSV and fixed-width text. (Excel: save as CSV.)
 */
export type FieldRef = { col: number } | { start: number; len: number }

export interface TabularMapping {
  format: 'csv' | 'fixed'
  delimiter?: string // csv only; default ','
  hasHeader?: boolean
  encoding?: 'utf8' | 'latin1'
  fields: Partial<Record<string, FieldRef>>
}

export function sha256(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex')
}

export function parseCsv(text: string, delimiter = ','): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cur = ''
  let inQ = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inQ) {
      if (c === '"' && text[i + 1] === '"') {
        cur += '"'
        i++
      } else if (c === '"') inQ = false
      else cur += c
    } else if (c === '"') inQ = true
    else if (c === delimiter) {
      row.push(cur)
      cur = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cur)
      cur = ''
      if (row.some((x) => x.trim() !== '')) rows.push(row)
      row = []
    } else cur += c
  }
  row.push(cur)
  if (row.some((x) => x.trim() !== '')) rows.push(row)
  return rows
}

export function decode(buf: Buffer, encoding: 'utf8' | 'latin1' = 'utf8'): string {
  return buf.toString(encoding).replace(/^﻿/, '')
}

/** Rows of mapped string fields. Throws if a mapped column is out of range on every row. */
export function readMapped(
  buf: Buffer,
  mapping: TabularMapping
): { rows: Record<string, string>[]; rejected: number } {
  const text = decode(buf, mapping.encoding ?? 'utf8')
  let lines: string[][]
  if (mapping.format === 'csv') lines = parseCsv(text, mapping.delimiter ?? ',')
  else
    lines = text
      .split(/\r?\n/)
      .filter((l) => l.trim() !== '')
      .map((l) => [l])
  if (mapping.hasHeader) lines = lines.slice(1)
  const rows: Record<string, string>[] = []
  let rejected = 0
  for (const cells of lines) {
    const out: Record<string, string> = {}
    let bad = false
    for (const [name, ref] of Object.entries(mapping.fields)) {
      if (!ref) continue
      if ('col' in ref) {
        if (ref.col >= cells.length) bad = true
        out[name] = (cells[ref.col] ?? '').trim()
      } else {
        const line = cells[0]
        if (line.length < ref.start) bad = true
        out[name] = line.substr(ref.start, ref.len).trim()
      }
    }
    if (bad) rejected++
    else rows.push(out)
  }
  return { rows, rejected }
}

/** "12.99", "$1,299.00", "(5.00)" -> integer cents. null if not a number. */
export function parseMoneyToCents(raw: string | undefined): number | null {
  if (raw == null) return null
  let s = raw.trim()
  if (!s) return null
  let neg = false
  if (/^\(.*\)$/.test(s)) {
    neg = true
    s = s.slice(1, -1)
  }
  s = s.replace(/[$,\s]/g, '')
  if (s.startsWith('-')) {
    neg = !neg
    s = s.slice(1)
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return null
  const [d, f = ''] = s.split('.')
  const cents = Number(d) * 100 + Number((f + '00').slice(0, 2)) + (Number(f[2] ?? 0) >= 5 ? 1 : 0)
  return neg ? -cents : cents
}

export function parseIntStrict(raw: string | undefined): number | null {
  if (raw == null || !/^-?\d+(\.0+)?$/.test(raw.trim())) return null
  return Math.trunc(Number(raw.trim()))
}

export function readFileBuffer(path: string): Buffer {
  try {
    return readFileSync(path)
  } catch {
    throw new OrderingError('Could not read that file.')
  }
}
