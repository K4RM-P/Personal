import { randomBytes } from 'node:crypto'

export interface MultipartFile {
  name: string
  filename: string
  contentType: string
  data: Buffer
}

export const MAX_DIAGNOSTICS_BYTES = 256 * 1024
export const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024

function escapeQuotes(s: string): string {
  return s.replace(/[\r\n]/g, ' ').replace(/"/g, '%22')
}

/** Builds a multipart/form-data body (RFC 7578). Boundary is injectable for tests. */
export function buildMultipart(
  fields: Record<string, string>,
  files: MultipartFile[] = [],
  boundary = `----VantisPOS${randomBytes(12).toString('hex')}`
): { body: Buffer; contentType: string; boundary: string } {
  const chunks: Buffer[] = []
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${escapeQuotes(name)}"\r\n\r\n`,
        'utf8'
      ),
      Buffer.from(value, 'utf8'),
      Buffer.from('\r\n')
    )
  }
  for (const f of files) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${escapeQuotes(f.name)}"; filename="${escapeQuotes(f.filename)}"\r\nContent-Type: ${f.contentType}\r\n\r\n`,
        'utf8'
      ),
      f.data,
      Buffer.from('\r\n')
    )
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
    boundary
  }
}

/** Subject = first line of the report, max 80 chars. */
export function deriveSubject(whatHappened: string): string {
  const first = whatHappened.trim().split(/\r?\n/)[0]?.trim() ?? ''
  const base = first || 'Problem report'
  return base.length > 80 ? `${base.slice(0, 79).trimEnd()}…` : base
}

/**
 * Serialises diagnostics to JSON within `maxBytes` by truncating the OLDEST log lines first.
 * If it still doesn't fit with no logs, falls back to a minimal object.
 */
export function fitDiagnosticsJson(
  diagnostics: { logs: string[] } & Record<string, unknown>,
  maxBytes = MAX_DIAGNOSTICS_BYTES
): { json: string; truncatedLogLines: number } {
  const size = (obj: unknown): number => Buffer.byteLength(JSON.stringify(obj), 'utf8')
  let logs = diagnostics.logs
  let current: Record<string, unknown> = { ...diagnostics, logs }
  if (size(current) <= maxBytes) return { json: JSON.stringify(current), truncatedLogLines: 0 }
  // Binary search for the largest suffix of logs that fits.
  let lo = 0
  let hi = logs.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (size({ ...diagnostics, logs: logs.slice(logs.length - mid) }) <= maxBytes) lo = mid
    else hi = mid - 1
  }
  const dropped = logs.length - lo
  logs = logs.slice(logs.length - lo)
  current = { ...diagnostics, logs }
  if (size(current) > maxBytes) {
    current = { ...current, logs: [], truncatedNote: 'diagnostics reduced to fit size limit' }
  }
  return { json: JSON.stringify(current), truncatedLogLines: dropped }
}
