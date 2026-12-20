import * as React from 'react'
import { AlertTriangle, FileUp, PackageCheck, ScanBarcode } from 'lucide-react'
import { formatCurrency } from '@shared/formatCurrency'
import type {
  FilePeekDTO,
  InvoicePreviewDTO,
  PoDTO,
  PoRowDTO,
  TabularMappingDTO
} from '@shared/orderingTypes'
import { Card, CardDescription, CardHeader, CardTitle } from '../ui/Card'
import { Alert } from '../ui/Alert'
import { EmptyState } from '../ui/EmptyState'
import { ImportMappingWizard, type WizardField } from './ImportMappingWizard'
import { Btn, NUM, PoStatusBadge, TD, TH, errText } from './ui'

const INVOICE_WIZARD_FIELDS: WizardField[] = [
  { key: 'invoiceNumber', label: 'Invoice number' },
  { key: 'itemNumber', label: 'Item number', required: true },
  { key: 'upc', label: 'UPC / barcode' },
  { key: 'description', label: 'Description' },
  { key: 'qty', label: 'Quantity shipped', required: true },
  { key: 'unitCost', label: 'Unit cost', required: true },
  { key: 'lineTotal', label: 'Line total' },
  { key: 'retail', label: 'Supplier retail' }
]

const norm = (s: string | null | undefined): string =>
  (s ?? '').replace(/\D/g, '').replace(/^0+/, '')
const normItem = (s: string): string =>
  s
    .trim()
    .replace(/^0+(?=\d)/, '')
    .toUpperCase()

export function Receiving({ initialPoId }: { initialPoId: number | null }): React.JSX.Element {
  const [pos, setPos] = React.useState<PoRowDTO[]>([])
  const [poId, setPoId] = React.useState<number | null>(initialPoId)
  const [po, setPo] = React.useState<PoDTO | null>(null)
  const [mode, setMode] = React.useState<'scan' | 'invoice'>('scan')
  const [msg, setMsg] = React.useState<{
    kind: 'success' | 'error' | 'warning' | 'info'
    text: string
  } | null>(null)
  const [busy, setBusy] = React.useState(false)

  // scanning
  const [got, setGot] = React.useState<Record<number, number>>({})
  const [shortAction, setShortAction] = React.useState<Record<number, 'BACKORDER' | 'CLOSE'>>({})
  const [scan, setScan] = React.useState('')
  const scanRef = React.useRef<HTMLInputElement>(null)

  // invoice
  const [peek, setPeek] = React.useState<FilePeekDTO | null>(null)
  const [mapping, setMapping] = React.useState<TabularMappingDTO | null>(null)
  const [initialMap, setInitialMap] = React.useState<TabularMappingDTO | null>(null)
  const [invNumber, setInvNumber] = React.useState('')
  const [preview, setPreview] = React.useState<InvoicePreviewDTO | null>(null)
  const [applyCosts, setApplyCosts] = React.useState(true)
  const [invShort, setInvShort] = React.useState<'BACKORDER' | 'CLOSE'>('BACKORDER')

  React.useEffect(() => {
    void window.api.ordering
      .listPos({ status: ['APPROVED', 'SENT', 'ACKNOWLEDGED', 'PARTIALLY_RECEIVED', 'UNKNOWN'] })
      .then(setPos)
  }, [msg])
  const reload = React.useCallback(async () => {
    if (poId == null) return setPo(null)
    try {
      setPo(await window.api.ordering.getPo(poId))
    } catch (e) {
      setMsg({ kind: 'error', text: errText(e) })
    }
  }, [poId])
  React.useEffect(() => {
    setGot({})
    setPreview(null)
    setPeek(null)
    void reload()
  }, [reload])

  const doScan = (): void => {
    const code = scan.trim()
    setScan('')
    if (!code || !po) return
    const line = po.lines.find(
      (l) =>
        (l.upc && norm(l.upc) === norm(code)) || normItem(l.supplierItemNumber) === normItem(code)
    )
    if (!line) {
      setMsg({
        kind: 'error',
        text: `${code} is not on this order. Set it aside and check the invoice.`
      })
      return
    }
    setMsg(null)
    setGot((g) => ({ ...g, [line.id]: (g[line.id] ?? 0) + 1 }))
    scanRef.current?.focus()
  }

  const completeScan = async (): Promise<void> => {
    if (!po) return
    const lines = po.lines
      .filter((l) => (got[l.id] ?? 0) > 0 || shortAction[l.id] === 'CLOSE')
      .map((l) => ({
        poLineId: l.id,
        qty: got[l.id] ?? 0,
        shortAction: shortAction[l.id] ?? 'BACKORDER'
      }))
    if (lines.length === 0) return
    setBusy(true)
    try {
      const r = await window.api.ordering.receiveManual(po.id, lines)
      setMsg({
        kind: 'success',
        text:
          r.status === 'RECEIVED'
            ? 'Order fully received. Stock updated.'
            : 'Partial receipt saved. Stock updated, remaining items are on backorder.'
      })
      setGot({})
      await reload()
    } catch (e) {
      setMsg({ kind: 'error', text: errText(e) })
    } finally {
      setBusy(false)
    }
  }

  const pickInvoice = async (): Promise<void> => {
    if (!po) return
    try {
      const f = await window.api.ordering.pickFile('Select the invoice file')
      if (!f) return
      const saved = await window.api.ordering.getMapping('invoice', po.supplierId)
      setInitialMap(saved)
      setPeek(f)
      setPreview(null)
    } catch (e) {
      setMsg({ kind: 'error', text: errText(e) })
    }
  }
  const runPreview = async (): Promise<void> => {
    if (!po || !peek || !mapping) return
    setBusy(true)
    try {
      setPreview(
        await window.api.ordering.previewInvoice({
          path: peek.path,
          supplierId: po.supplierId,
          poId: po.id,
          mapping,
          invoiceNumber: invNumber || undefined,
          remember: true
        })
      )
      setMsg(null)
    } catch (e) {
      setPreview(null)
      setMsg({ kind: 'error', text: errText(e) })
    } finally {
      setBusy(false)
    }
  }
  const applyInv = async (): Promise<void> => {
    if (!po || !peek || !mapping || !preview) return
    setBusy(true)
    try {
      const r = await window.api.ordering.applyInvoice({
        path: peek.path,
        supplierId: po.supplierId,
        poId: po.id,
        mapping,
        invoiceNumber: invNumber || undefined,
        applyCosts,
        shortAction: invShort
      })
      setMsg({
        kind: 'success',
        text: `Invoice applied. Order is ${r.status === 'RECEIVED' ? 'fully received' : 'partly received'}${r.costChanges ? `, ${r.costChanges} cost change${r.costChanges === 1 ? '' : 's'} applied` : ''}.`
      })
      setPreview(null)
      setPeek(null)
      await reload()
    } catch (e) {
      setMsg({ kind: 'error', text: errText(e) })
    } finally {
      setBusy(false)
    }
  }

  const lineName = (id: number): string => po?.lines.find((l) => l.id === id)?.description ?? ''

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Receive an order</CardTitle>
          <CardDescription>
            Choose the order that arrived, then scan the items or import the supplier invoice.
          </CardDescription>
        </CardHeader>
        <select
          className="input max-w-md"
          aria-label="Order to receive"
          value={poId ?? ''}
          onChange={(e) => setPoId(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">Choose an order</option>
          {pos.map((p) => (
            <option key={p.id} value={p.id}>
              {p.poNumber}, {p.supplierName}, {formatCurrency(p.totalCents)}
            </option>
          ))}
        </select>
      </Card>

      {msg && <Alert variant={msg.kind}>{msg.text}</Alert>}

      {!po ? (
        <EmptyState
          icon={PackageCheck}
          title="No order selected"
          description="Orders that were sent, or approved and placed by phone or portal, can be received."
        />
      ) : (
        <>
          <div className="flex items-center gap-3">
            <PoStatusBadge status={po.status} />
            <div className="flex gap-1">
              {(['scan', 'invoice'] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setMode(m)}
                  className={`min-h-11 rounded-[var(--radius)] px-4 text-xs font-semibold ${mode === m ? 'bg-[var(--primary)] text-[var(--primary-foreground)]' : 'border border-[var(--border)]'}`}
                >
                  {m === 'scan' ? 'Scan items' : 'Invoice file'}
                </button>
              ))}
            </div>
          </div>

          {mode === 'scan' && (
            <Card>
              <div className="relative mb-3 max-w-md">
                <ScanBarcode
                  className="icon-4 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted-foreground)]"
                  aria-hidden="true"
                />
                <input
                  ref={scanRef}
                  className="input pl-9"
                  autoFocus
                  placeholder="Scan each item as you unpack"
                  aria-label="Scan item"
                  value={scan}
                  onChange={(e) => setScan(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && doScan()}
                />
              </div>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr>
                      <th className={TH}>Item</th>
                      <th className={`${TH} text-right`}>Ordered</th>
                      <th className={`${TH} text-right`}>Already in</th>
                      <th className={`${TH} text-right`}>This delivery</th>
                      <th className={TH}>If short</th>
                    </tr>
                  </thead>
                  <tbody>
                    {po.lines.map((l) => {
                      const out = Math.max(0, l.qtyOrdered - l.qtyReceived)
                      const now = got[l.id] ?? 0
                      const short = now < out && !l.closedShort
                      return (
                        <tr key={l.id} className="border-t border-[var(--border)]">
                          <td className={TD}>
                            {l.description}
                            <div className="text-xs text-[var(--muted-foreground)]">
                              #{l.supplierItemNumber}
                            </div>
                          </td>
                          <td className={`${TD} ${NUM}`}>{l.qtyOrdered}</td>
                          <td className={`${TD} ${NUM}`}>{l.qtyReceived}</td>
                          <td className={`${TD} ${NUM}`}>
                            <input
                              className="input w-20 text-right tabular-nums"
                              inputMode="numeric"
                              aria-label={`Received now for ${l.description}`}
                              value={now}
                              onChange={(e) =>
                                setGot({
                                  ...got,
                                  [l.id]: Number(e.target.value.replace(/\D/g, ''))
                                })
                              }
                            />
                          </td>
                          <td className={TD}>
                            {short && out > 0 ? (
                              <select
                                className="input"
                                aria-label={`If ${l.description} is short`}
                                value={shortAction[l.id] ?? 'BACKORDER'}
                                onChange={(e) =>
                                  setShortAction({
                                    ...shortAction,
                                    [l.id]: e.target.value as 'BACKORDER' | 'CLOSE'
                                  })
                                }
                              >
                                <option value="BACKORDER">Keep as backorder</option>
                                <option value="CLOSE">Close short</option>
                              </select>
                            ) : (
                              <span className="text-xs text-[var(--muted-foreground)]">
                                {l.closedShort ? 'closed short' : ''}
                              </span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              <div className="mt-3 flex justify-end">
                <Btn
                  variant="primary"
                  busy={busy}
                  disabled={Object.values(got).every((v) => !v)}
                  onClick={() => void completeScan()}
                >
                  <PackageCheck className="icon-4" aria-hidden="true" />
                  Complete receiving
                </Btn>
              </div>
            </Card>
          )}

          {mode === 'invoice' && (
            <Card className="space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <Btn onClick={() => void pickInvoice()}>
                  <FileUp className="icon-4" aria-hidden="true" />
                  Choose invoice file
                </Btn>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Download the invoice from PharmaClik or K&amp;F first. Each invoice, and each
                  file, can only be applied once.
                </p>
              </div>
              {peek && (
                <>
                  <ImportMappingWizard
                    peek={peek}
                    fields={INVOICE_WIZARD_FIELDS}
                    initial={initialMap}
                    onChange={setMapping}
                  />
                  <label className="block max-w-xs text-xs">
                    <span className="mb-1 block text-[var(--muted-foreground)]">
                      Invoice number (only if the file has no invoice number column)
                    </span>
                    <input
                      className="input"
                      value={invNumber}
                      onChange={(e) => setInvNumber(e.target.value)}
                    />
                  </label>
                  <Btn variant="primary" busy={busy} onClick={() => void runPreview()}>
                    Review invoice
                  </Btn>
                </>
              )}
              {preview && (
                <div className="space-y-4">
                  {preview.duplicate && (
                    <Alert variant="error">{preview.duplicate}. It cannot be applied again.</Alert>
                  )}
                  {preview.totalsMatch === false && (
                    <Alert variant="warning">
                      Line totals add up to {formatCurrency(preview.computedTotalCents)} but the
                      file says {formatCurrency(preview.declaredTotalCents)}. Check the column
                      mapping.
                    </Alert>
                  )}
                  {preview.lineTotalMismatches > 0 && (
                    <Alert variant="warning">
                      {preview.lineTotalMismatches} line(s) where quantity times unit cost does not
                      equal the line total.
                    </Alert>
                  )}
                  {preview.rejected > 0 && (
                    <Alert variant="warning">
                      {preview.rejected} row(s) in the file could not be read and were skipped.
                    </Alert>
                  )}

                  <div>
                    <h4 className="mb-1 text-sm font-semibold">
                      Invoice {preview.invoiceNumber}: matched lines
                    </h4>
                    <table className="w-full">
                      <thead>
                        <tr>
                          <th className={TH}>Item</th>
                          <th className={`${TH} text-right`}>Outstanding</th>
                          <th className={`${TH} text-right`}>Shipped</th>
                          <th className={TH}>Result</th>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.match.matched.map((m) => (
                          <tr key={m.poLineId} className="border-t border-[var(--border)]">
                            <td className={TD}>
                              {lineName(m.poLineId)}
                              <div className="text-xs text-[var(--muted-foreground)]">
                                #{m.invoiceLine.itemNumber}
                              </div>
                            </td>
                            <td className={`${TD} ${NUM}`}>{m.outstanding}</td>
                            <td className={`${TD} ${NUM}`}>{m.qty}</td>
                            <td className={TD}>
                              {m.kind === 'UPC_SUBSTITUTION' ? (
                                <span className="inline-flex items-center gap-1 text-[var(--warning)]">
                                  <AlertTriangle className="icon-4" aria-hidden="true" />
                                  Substitution (different item number)
                                </span>
                              ) : m.status === 'OK' ? (
                                'Complete'
                              ) : m.status === 'SHORT' ? (
                                <span className="text-[var(--warning)]">
                                  Short by {m.outstanding - m.qty}
                                </span>
                              ) : (
                                <span className="text-[var(--warning)]">
                                  Over by {m.qty - m.outstanding}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {preview.match.shorts.filter((s) => s.shipped === 0).length > 0 && (
                      <p className="mt-2 text-xs text-[var(--warning)]">
                        Not on the invoice at all:{' '}
                        {preview.match.shorts
                          .filter((s) => s.shipped === 0)
                          .map((s) => lineName(s.poLineId))
                          .join(', ')}
                      </p>
                    )}
                    {preview.match.extras.length > 0 && (
                      <p className="mt-2 text-xs text-[var(--warning)]">
                        On the invoice but not on this order (not received by Vantis):{' '}
                        {preview.match.extras.map((x) => `#${x.itemNumber}`).join(', ')}
                      </p>
                    )}
                  </div>

                  <div>
                    <h4 className="mb-1 text-sm font-semibold">Price changes from this invoice</h4>
                    {preview.priceChanges.length === 0 ? (
                      <p className="text-xs text-[var(--muted-foreground)]">No cost changes.</p>
                    ) : (
                      <table className="w-full">
                        <thead>
                          <tr>
                            <th className={TH}>Item</th>
                            <th className={`${TH} text-right`}>Supplier cost</th>
                            <th className={`${TH} text-right`}>Your cost</th>
                            <th className={`${TH} text-right`}>Retail price</th>
                          </tr>
                        </thead>
                        <tbody>
                          {preview.priceChanges.map((c) => (
                            <tr key={c.supplierItemId} className="border-t border-[var(--border)]">
                              <td className={TD}>{c.name}</td>
                              <td className={`${TD} ${NUM}`}>
                                {c.supplierCost
                                  ? `${formatCurrency(c.supplierCost.from)} to ${formatCurrency(c.supplierCost.to)}`
                                  : 'same'}
                              </td>
                              <td className={`${TD} ${NUM}`}>
                                {c.productCost
                                  ? `${formatCurrency(c.productCost.from)} to ${formatCurrency(c.productCost.to)}`
                                  : 'kept'}
                              </td>
                              <td className={`${TD} ${NUM}`}>
                                {c.productPrice
                                  ? `${formatCurrency(c.productPrice.from)} to ${formatCurrency(c.productPrice.to)}`
                                  : 'kept'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    <p className="mt-1 text-xs text-[var(--muted-foreground)]">
                      Hand-set costs and pinned prices are never changed.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    <label className="flex min-h-11 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={applyCosts}
                        onChange={(e) => setApplyCosts(e.target.checked)}
                      />
                      Apply these cost and price changes
                    </label>
                    <label className="flex items-center gap-2">
                      If lines are short:
                      <select
                        className="input"
                        value={invShort}
                        onChange={(e) => setInvShort(e.target.value as 'BACKORDER' | 'CLOSE')}
                      >
                        <option value="BACKORDER">Keep as backorder</option>
                        <option value="CLOSE">Close short</option>
                      </select>
                    </label>
                  </div>
                  <Btn
                    variant="primary"
                    busy={busy}
                    disabled={!!preview.duplicate || preview.match.matched.length === 0}
                    onClick={() => void applyInv()}
                  >
                    <PackageCheck className="icon-4" aria-hidden="true" />
                    Receive and apply invoice
                  </Btn>
                </div>
              )}
            </Card>
          )}
        </>
      )}
    </div>
  )
}
