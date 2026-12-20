import * as React from 'react'
import type { FilePeekDTO, TabularMappingDTO } from '@shared/orderingTypes'

export interface WizardField {
  key: string
  label: string
  required?: boolean
}

function splitLine(line: string, delimiter: string): string[] {
  const out: string[] = []
  let cur = ''
  let q = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (q) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"'
        i++
      } else if (c === '"') q = false
      else cur += c
    } else if (c === '"') q = true
    else if (c === delimiter) {
      out.push(cur)
      cur = ''
    } else cur += c
  }
  out.push(cur)
  return out
}

/**
 * Column-mapping wizard: the user says which column is which. Nothing about the supplier's
 * layout is assumed. The mapping is saved per supplier by the caller.
 */
export function ImportMappingWizard({
  peek,
  fields,
  initial,
  onChange
}: {
  peek: FilePeekDTO
  fields: WizardField[]
  initial: TabularMappingDTO | null
  onChange: (m: TabularMappingDTO) => void
}): React.JSX.Element {
  const [format, setFormat] = React.useState<'csv' | 'fixed'>(initial?.format ?? 'csv')
  const [delimiter, setDelimiter] = React.useState(initial?.delimiter ?? ',')
  const [hasHeader, setHasHeader] = React.useState(initial?.hasHeader ?? true)
  const [encoding, setEncoding] = React.useState<'utf8' | 'latin1'>(initial?.encoding ?? 'utf8')
  const [cols, setCols] = React.useState<Record<string, string>>(() => {
    const o: Record<string, string> = {}
    for (const [k, v] of Object.entries(initial?.fields ?? {}))
      if (v && 'col' in v) o[k] = String(v.col)
    return o
  })
  const [ranges, setRanges] = React.useState<Record<string, { start: string; len: string }>>(() => {
    const o: Record<string, { start: string; len: string }> = {}
    for (const [k, v] of Object.entries(initial?.fields ?? {}))
      if (v && 'start' in v) o[k] = { start: String(v.start), len: String(v.len) }
    return o
  })

  const rows = peek.lines.filter((l) => l.trim()).slice(0, 6)
  const parsed =
    format === 'csv' ? rows.map((l) => splitLine(l, delimiter === '\\t' ? '\t' : delimiter)) : []
  const width = Math.max(0, ...parsed.map((r) => r.length))

  React.useEffect(() => {
    const f: TabularMappingDTO['fields'] = {}
    for (const fld of fields) {
      if (format === 'csv') {
        const c = cols[fld.key]
        if (c !== undefined && c !== '') f[fld.key] = { col: Number(c) }
      } else {
        const r = ranges[fld.key]
        if (r && r.start !== '' && Number(r.len) > 0)
          f[fld.key] = { start: Number(r.start), len: Number(r.len) }
      }
    }
    onChange({
      format,
      delimiter: delimiter === '\\t' ? '\t' : delimiter,
      hasHeader,
      encoding,
      fields: f
    })
  }, [format, delimiter, hasHeader, encoding, cols, ranges, fields, onChange])

  return (
    <div className="space-y-3">
      <p className="text-xs text-[var(--muted-foreground)]">
        File: <b>{peek.filename}</b>. Tell Vantis which column is which. Your choices are saved for
        next time.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs">
          <span className="mb-1 block text-[var(--muted-foreground)]">File type</span>
          <select
            className="input"
            value={format}
            onChange={(e) => setFormat(e.target.value as 'csv' | 'fixed')}
          >
            <option value="csv">CSV / delimited text</option>
            <option value="fixed">Fixed width text</option>
          </select>
        </label>
        {format === 'csv' && (
          <label className="text-xs">
            <span className="mb-1 block text-[var(--muted-foreground)]">Separator</span>
            <select
              className="input"
              value={delimiter}
              onChange={(e) => setDelimiter(e.target.value)}
            >
              <option value=",">Comma</option>
              <option value=";">Semicolon</option>
              <option value="|">Pipe</option>
              <option value="\t">Tab</option>
            </select>
          </label>
        )}
        <label className="text-xs">
          <span className="mb-1 block text-[var(--muted-foreground)]">Text encoding</span>
          <select
            className="input"
            value={encoding}
            onChange={(e) => setEncoding(e.target.value as 'utf8' | 'latin1')}
          >
            <option value="utf8">UTF-8</option>
            <option value="latin1">Latin-1</option>
          </select>
        </label>
        <label className="flex min-h-11 items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={hasHeader}
            onChange={(e) => setHasHeader(e.target.checked)}
          />
          First row is a header
        </label>
      </div>

      <div className="overflow-x-auto rounded-[var(--radius)] border border-[var(--border)]">
        {format === 'csv' ? (
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-[var(--muted)]">
                {Array.from({ length: width }, (_, i) => (
                  <th key={i} className="px-2 py-1 text-left font-semibold tabular-nums">
                    Column {i + 1}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {parsed.map((r, i) => (
                <tr key={i} className="border-t border-[var(--border)]">
                  {Array.from({ length: width }, (_, c) => (
                    <td key={c} className="whitespace-nowrap px-2 py-1">
                      {r[c] ?? ''}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <pre className="overflow-x-auto p-2 text-xs">{rows.join('\n')}</pre>
        )}
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        {fields.map((f) => (
          <div key={f.key} className="flex items-center gap-2 text-xs">
            <span className="w-32 shrink-0 font-medium">
              {f.label}
              {f.required ? ' *' : ''}
            </span>
            {format === 'csv' ? (
              <select
                className="input"
                aria-label={f.label}
                value={cols[f.key] ?? ''}
                onChange={(e) => setCols({ ...cols, [f.key]: e.target.value })}
              >
                <option value="">Not in this file</option>
                {Array.from({ length: width }, (_, i) => (
                  <option key={i} value={i}>
                    Column {i + 1}
                  </option>
                ))}
              </select>
            ) : (
              <div className="flex gap-1">
                <input
                  className="input"
                  inputMode="numeric"
                  placeholder="Start (0 = first)"
                  aria-label={`${f.label} start`}
                  value={ranges[f.key]?.start ?? ''}
                  onChange={(e) =>
                    setRanges({
                      ...ranges,
                      [f.key]: { start: e.target.value, len: ranges[f.key]?.len ?? '' }
                    })
                  }
                />
                <input
                  className="input"
                  inputMode="numeric"
                  placeholder="Length"
                  aria-label={`${f.label} length`}
                  value={ranges[f.key]?.len ?? ''}
                  onChange={(e) =>
                    setRanges({
                      ...ranges,
                      [f.key]: { start: ranges[f.key]?.start ?? '', len: e.target.value }
                    })
                  }
                />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
