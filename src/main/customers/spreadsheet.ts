/** Reads the first sheet of a .csv or .xlsx file into rows of strings. */
import { inflateRawSync } from 'node:zlib'
import { parseCsv } from '../ordering/tabular'

const MAX_ENTRY_BYTES = 50 * 1024 * 1024

/** Minimal ZIP reader (an .xlsx file is a zip of XML). Returns name -> inflated contents. */
function unzip(buf: Buffer): Map<string, () => string> {
  let eocd = buf.length - 22
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--
  if (eocd < 0) throw new Error('This file is not a valid Excel workbook.')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const files = new Map<string, () => string>()
  for (let i = 0; i < count && buf.readUInt32LE(p) === 0x02014b50; i++) {
    const method = buf.readUInt16LE(p + 10)
    const compressed = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const skip = nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    files.set(name, () => {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
      const data = buf.subarray(start, start + compressed)
      return (
        method === 0 ? data : inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES })
      ).toString('utf8')
    })
    p += 46 + skip
  }
  return files
}

const decodeXml = (s: string): string =>
  s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] !== '#') return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()]!
    return String.fromCodePoint(
      e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))
    )
  })

/** All <t> runs inside a fragment, joined (rich text splits a cell into several). */
const textRuns = (xml: string): string =>
  [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decodeXml(m[1])).join('')

/** 1234.5600000000001 -> "1234.56": Excel stores money as binary fractions. */
function tidyNumber(raw: string): string {
  if (!/^-?\d+(\.\d+)?([eE]-?\d+)?$/.test(raw)) return raw
  const n = Number(raw)
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(6)))
}

function columnIndex(ref: string): number {
  let n = 0
  for (const c of ref.replace(/\d+$/, '')) n = n * 26 + (c.charCodeAt(0) - 64)
  return n - 1
}

export function parseXlsx(buf: Buffer): string[][] {
  const files = unzip(buf)
  const shared = [
    ...(files.get('xl/sharedStrings.xml')?.() ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)
  ].map((m) => textRuns(m[1]))
  const sheetName = [...files.keys()]
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]))[0]
  if (!sheetName) throw new Error('No worksheet found in this Excel file.')

  const rows: string[][] = []
  for (const row of files.get(sheetName)!().matchAll(/<row[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const cells: string[] = []
    for (const c of (row[1] ?? '').matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1]
      const inner = c[2] ?? ''
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1]
      const type = /\bt="(\w+)"/.exec(attrs)?.[1]
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? ''
      const value =
        type === 's'
          ? (shared[Number(v)] ?? '')
          : type === 'inlineStr'
            ? textRuns(inner)
            : type === 'str'
              ? decodeXml(v)
              : tidyNumber(v)
      const i = ref ? columnIndex(ref) : cells.length
      while (cells.length < i) cells.push('')
      cells[i] = value
    }
    if (cells.some((x) => x.trim() !== '')) rows.push(cells)
  }
  return rows
}

export function parseSpreadsheet(buf: Buffer, fileName: string): string[][] {
  if (/\.xlsx$/i.test(fileName)) return parseXlsx(buf)
  // NULs show up in some pharmacy exports; Excel on Windows often saves Windows-1252.
  const clean = Buffer.from(buf.filter((b) => b !== 0))
  let text = clean.toString('utf8')
  if (text.includes('\uFFFD')) text = clean.toString('latin1')
  return parseCsv(text.replace(/^\uFEFF/, ''))
}
