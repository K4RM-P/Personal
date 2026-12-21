import * as React from 'react'
import { formatCurrency } from '@shared/formatCurrency'
import {
  IMPORT_FIELDS,
  type ImportFileDTO,
  type ImportMapping,
  type ImportPreviewDTO,
  type ImportResultDTO
} from '@shared/customerImport'
import { Alert } from './ui/Alert'

const button =
  'min-h-11 rounded-[var(--radius)] border border-[var(--border)] px-4 text-sm font-semibold text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-50'
const primary =
  'min-h-11 rounded-[var(--radius)] bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:opacity-50'

const message = (err: unknown): string =>
  (err instanceof Error ? err.message : 'Something went wrong.').replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  )

export function CustomerImport({ onImported }: { onImported?: () => void }): React.JSX.Element {
  const [file, setFile] = React.useState<ImportFileDTO | null>(null)
  const [mapping, setMapping] = React.useState<ImportMapping>({})
  const [preview, setPreview] = React.useState<ImportPreviewDTO | null>(null)
  const [result, setResult] = React.useState<ImportResultDTO | null>(null)
  const [notice, setNotice] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [last, setLast] = React.useState<{ batchId: number; fileName: string } | null>(null)

  const loadLast = React.useCallback((): void => {
    window.api.customerImport
      .last()
      .then(setLast)
      .catch(() => undefined)
  }, [])
  React.useEffect(loadLast, [loadLast])

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(false)
    }
  }

  const choose = (): Promise<void> =>
    run(async () => {
      const picked = await window.api.customerImport.pick()
      if (!picked) return
      setFile(picked)
      setMapping(picked.mapping)
      setPreview(null)
      setResult(null)
      setNotice(null)
    })

  const commit = (): Promise<void> =>
    run(async () => {
      setResult(await window.api.customerImport.commit(mapping))
      setFile(null)
      setPreview(null)
      loadLast()
      onImported?.()
    })

  const undo = (batchId: number): Promise<void> =>
    run(async () => {
      const r = await window.api.customerImport.undo(batchId)
      setResult(null)
      setNotice(
        `Removed ${r.removed} imported customers.` +
          (r.kept ? ` Kept ${r.kept} that have been used or edited since.` : '')
      )
      loadLast()
      onImported?.()
    })

  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} disabled={busy} onClick={() => void choose()}>
          Choose a file (CSV or Excel)
        </button>
        <button
          type="button"
          className={button}
          onClick={() =>
            void run(async () => {
              const saved = await window.api.customerImport.saveTemplate()
              if (saved) setNotice(`Template saved to ${saved.path}`)
            })
          }
        >
          Download the template
        </button>
      </div>
      {error && <Alert variant="error">{error}</Alert>}
      {notice && <Alert variant="success">{notice}</Alert>}

      {file && (
        <>
          <p>
            <strong>{file.fileName}</strong>: {file.rowCount} rows. Match your columns. A tab balance
            is what the customer owes you; use a minus sign for credit they hold with you.
          </p>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            {IMPORT_FIELDS.map((f) => (
              <label key={f.id} className="block">
                <span className="mb-1 block font-medium">{f.label}</span>
                <select
                  className="input"
                  value={mapping[f.id] ?? ''}
                  onChange={(e) => {
                    setPreview(null)
                    setMapping((m) => ({
                      ...m,
                      [f.id]: e.target.value === '' ? undefined : Number(e.target.value)
                    }))
                  }}
                >
                  <option value="">Not in my file</option>
                  {file.headers.map((h, i) => (
                    <option key={i} value={i}>
                      {h || `Column ${i + 1}`}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() =>
              void run(async () => setPreview(await window.api.customerImport.preview(mapping)))
            }
          >
            Preview
          </button>
        </>
      )}

      {preview && (
        <>
          <p>
            {preview.ready} of {preview.total} rows are ready. Net amount owed to you:{' '}
            <strong>{formatCurrency(preview.owedCents)}</strong>. First {preview.rows.length} rows:
          </p>
          <div className="max-h-72 overflow-auto rounded-[var(--radius)] border border-[var(--border)]">
            <table className="w-full text-left">
              <thead className="bg-[var(--muted)]">
                <tr>
                  {['Row', 'Name', 'Phone', 'Email', 'Balance', 'Check'].map((h) => (
                    <th key={h} className="px-2 py-1">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.rowNumber} className="border-t border-[var(--border)]">
                    <td className="px-2 py-1">{r.rowNumber}</td>
                    <td className="px-2 py-1">
                      {r.firstName} {r.lastName}
                    </td>
                    <td className="px-2 py-1">{r.phone}</td>
                    <td className="px-2 py-1">{r.email}</td>
                    <td className="px-2 py-1 tabular-nums">{formatCurrency(r.balanceCents)}</td>
                    <td className={`px-2 py-1 ${r.errors.length ? 'text-[var(--error)]' : ''}`}>
                      {r.errors.join(' ') || 'OK'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.problems.length > 0 && (
            <div className="max-h-40 overflow-auto rounded-[var(--radius)] border border-[var(--warning)]/40 p-3">
              <p className="font-semibold">
                These rows will be left out. Fix them in your file and choose it again if you want
                them.
              </p>
              {preview.problems.map((r) => (
                <p key={r.rowNumber}>
                  Row {r.rowNumber}: {r.errors.join(' ')}
                </p>
              ))}
            </div>
          )}
          <button
            type="button"
            className={primary}
            disabled={busy || preview.ready === 0}
            onClick={() => void commit()}
          >
            Import {preview.ready} customers
          </button>
        </>
      )}

      {result && (
        <Alert variant="success">
          Imported {result.customers} customers, {result.balances} with a balance (net{' '}
          {formatCurrency(result.owedCents)} owed). {result.skipped} rows left out.{' '}
          <button
            type="button"
            className="min-h-9 font-semibold underline"
            disabled={busy}
            onClick={() => void undo(result.batchId)}
          >
            Undo this import
          </button>
        </Alert>
      )}
      {!result && !file && last && (
        <p>
          Last import: {last.fileName}.{' '}
          <button
            type="button"
            className="min-h-9 font-semibold underline"
            disabled={busy}
            onClick={() => void undo(last.batchId)}
          >
            Undo this import
          </button>
        </p>
      )}
    </div>
  )
}
