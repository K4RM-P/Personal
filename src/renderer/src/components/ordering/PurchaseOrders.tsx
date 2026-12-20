import * as React from 'react'
import {
  Ban,
  ClipboardCopy,
  Download,
  FileText,
  PackageOpen,
  Send,
  ShieldAlert
} from 'lucide-react'
import { formatCurrency } from '@shared/formatCurrency'
import type { PoStatus } from '@shared/ordering'
import type { PoDTO, PoRowDTO, SupplierDTO } from '@shared/orderingTypes'
import { Card, CardDescription, CardHeader, CardTitle } from '../ui/Card'
import { Alert } from '../ui/Alert'
import { EmptyState } from '../ui/EmptyState'
import { Btn, NUM, PoStatusBadge, TD, TH, errText } from './ui'

const FILTERS: { label: string; statuses?: PoStatus[] }[] = [
  {
    label: 'Open',
    statuses: [
      'DRAFT',
      'APPROVED',
      'SENDING',
      'SENT',
      'ACKNOWLEDGED',
      'PARTIALLY_RECEIVED',
      'UNKNOWN',
      'FAILED'
    ]
  },
  { label: 'Drafts', statuses: ['DRAFT'] },
  { label: 'Received', statuses: ['RECEIVED'] },
  { label: 'Cancelled', statuses: ['CANCELLED'] },
  { label: 'All' }
]

export function PurchaseOrders({
  selectedId,
  onSelect,
  onReceive
}: {
  selectedId: number | null
  onSelect: (id: number | null) => void
  onReceive: (id: number) => void
}): React.JSX.Element {
  const [filter, setFilter] = React.useState(0)
  const [rows, setRows] = React.useState<PoRowDTO[]>([])
  const [po, setPo] = React.useState<PoDTO | null>(null)
  const [suppliers, setSuppliers] = React.useState<SupplierDTO[]>([])
  const [msg, setMsg] = React.useState<{
    kind: 'success' | 'error' | 'info' | 'warning'
    text: string
  } | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [quick, setQuick] = React.useState<string | null>(null)
  const [ref, setRef] = React.useState('')

  const loadList = React.useCallback(async () => {
    try {
      setRows(await window.api.ordering.listPos({ status: FILTERS[filter].statuses }))
    } catch (e) {
      setMsg({ kind: 'error', text: errText(e) })
    }
  }, [filter])
  const loadOne = React.useCallback(async () => {
    if (selectedId == null) return setPo(null)
    try {
      setPo(await window.api.ordering.getPo(selectedId))
    } catch (e) {
      setMsg({ kind: 'error', text: errText(e) })
    }
  }, [selectedId])
  React.useEffect(() => {
    void loadList()
  }, [loadList])
  React.useEffect(() => {
    void loadOne()
    setQuick(null)
  }, [loadOne])
  React.useEffect(() => {
    void window.api.ordering.suppliers().then(setSuppliers)
  }, [])

  const act = async (fn: () => Promise<unknown>, ok?: string): Promise<void> => {
    setBusy(true)
    setMsg(null)
    try {
      await fn()
      if (ok) setMsg({ kind: 'success', text: ok })
    } catch (e) {
      setMsg({ kind: 'error', text: errText(e) })
    } finally {
      setBusy(false)
      await Promise.all([loadList(), loadOne()])
    }
  }

  const supplier = suppliers.find((s) => s.id === po?.supplierId)
  const canAutoSend = !!supplier?.capabilities.canSend && supplier.capabilities.status === 'READY'
  const hasControlled = po?.lines.some((l) => l.isControlled) ?? false

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      <Card>
        <CardHeader>
          <CardTitle>Orders</CardTitle>
          <div className="flex flex-wrap gap-1">
            {FILTERS.map((f, i) => (
              <button
                key={f.label}
                onClick={() => setFilter(i)}
                className={`min-h-11 rounded-[var(--radius)] px-3 text-xs font-semibold ${i === filter ? 'bg-[var(--primary)] text-[var(--primary-foreground)]' : 'border border-[var(--border)]'}`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </CardHeader>
        {rows.length === 0 ? (
          <EmptyState
            icon={FileText}
            title="No orders here"
            description="Create one from the Order pad."
          />
        ) : (
          <table className="w-full">
            <thead>
              <tr>
                <th className={TH}>Order</th>
                <th className={TH}>Supplier</th>
                <th className={TH}>Status</th>
                <th className={`${TH} text-right`}>Total</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.id}
                  className={`cursor-pointer border-t border-[var(--border)] hover:bg-[var(--muted)] ${r.id === selectedId ? 'bg-[var(--muted)]' : ''}`}
                  onClick={() => onSelect(r.id)}
                >
                  <td className={TD}>
                    <button
                      className="font-medium underline-offset-2 hover:underline"
                      onClick={() => onSelect(r.id)}
                    >
                      {r.poNumber}
                    </button>
                    <div className="text-xs text-[var(--muted-foreground)]">
                      {r.lineCount} items, {new Date(r.createdAt).toLocaleDateString()}
                      {r.source === 'AUTO' ? ', suggested' : ''}
                    </div>
                  </td>
                  <td className={TD}>{r.supplierName}</td>
                  <td className={TD}>
                    <PoStatusBadge status={r.status} />
                  </td>
                  <td className={`${TD} ${NUM}`}>{formatCurrency(r.totalCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <div className="space-y-3">
        {msg && <Alert variant={msg.kind}>{msg.text}</Alert>}
        {!po ? (
          <Card>
            <EmptyState
              icon={FileText}
              title="Select an order"
              description="Pick an order on the left to review it."
            />
          </Card>
        ) : (
          <Card>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center justify-between gap-2">
                <span>{po.poNumber}</span>
                <PoStatusBadge status={po.status} />
              </CardTitle>
              <CardDescription>
                {po.supplierName},{' '}
                <span className="tabular-nums">{formatCurrency(po.totalCents)}</span>
                {po.supplierReference ? `, ref ${po.supplierReference}` : ''}
              </CardDescription>
            </CardHeader>

            {hasControlled && (
              <Alert variant="warning" className="mb-3">
                <span className="inline-flex items-center gap-1">
                  <ShieldAlert className="icon-4" aria-hidden="true" />
                  This order has controlled items. They are ordered by a Manager only and never
                  automatically.
                </span>
              </Alert>
            )}
            {po.status === 'UNKNOWN' && (
              <Alert variant="warning" className="mb-3">
                Vantis could not confirm this order was received by the supplier
                {po.failureReason ? ` (${po.failureReason})` : ''}. Check the supplier portal before
                doing anything else, so the order is not sent twice.
                <div className="mt-2 flex flex-wrap gap-2">
                  <Btn
                    busy={busy}
                    onClick={() =>
                      void act(
                        () => window.api.ordering.resolveUnknown(po.id, 'SENT'),
                        'Marked as sent.'
                      )
                    }
                  >
                    The supplier has it
                  </Btn>
                  <Btn
                    busy={busy}
                    onClick={() =>
                      void act(
                        () => window.api.ordering.resolveUnknown(po.id, 'NOT_SENT'),
                        'Back to approved. You can send it again.'
                      )
                    }
                  >
                    The supplier does not have it
                  </Btn>
                </div>
              </Alert>
            )}
            {po.status === 'FAILED' && (
              <Alert variant="error" className="mb-3">
                Not sent: {po.failureReason ?? 'unknown reason'}. The supplier did not receive it,
                so it is safe to try again.
                <div className="mt-2">
                  <Btn
                    busy={busy}
                    onClick={() =>
                      void act(
                        () => window.api.ordering.reopenFailed(po.id),
                        'Reopened as approved.'
                      )
                    }
                  >
                    Reopen to retry
                  </Btn>
                </div>
              </Alert>
            )}

            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    <th className={TH}>Item</th>
                    <th className={`${TH} text-right`}>Ordered</th>
                    <th className={`${TH} text-right`}>Received</th>
                    <th className={`${TH} text-right`}>Backorder</th>
                    <th className={`${TH} text-right`}>Unit cost</th>
                    <th className={`${TH} text-right`}>Total</th>
                    {po.status === 'DRAFT' && <th className={TH} aria-label="Remove" />}
                  </tr>
                </thead>
                <tbody>
                  {po.lines.map((l) => (
                    <tr key={l.id} className="border-t border-[var(--border)]">
                      <td className={TD}>
                        {l.description}
                        <div className="text-xs text-[var(--muted-foreground)]">
                          #{l.supplierItemNumber}
                          {l.packSize > 1 ? `, pack of ${l.packSize}` : ''}
                          {l.isControlled ? ', controlled' : ''}
                        </div>
                      </td>
                      <td className={`${TD} ${NUM}`}>
                        {po.status === 'DRAFT' ? (
                          <input
                            className="input w-20 text-right tabular-nums"
                            inputMode="numeric"
                            aria-label={`Quantity for ${l.description}`}
                            defaultValue={l.qtyOrdered}
                            onBlur={(e) => {
                              const v = Number(e.target.value)
                              if (v !== l.qtyOrdered)
                                void act(() => window.api.ordering.setLineQty(l.id, v))
                            }}
                          />
                        ) : (
                          l.qtyOrdered
                        )}
                      </td>
                      <td className={`${TD} ${NUM}`}>{l.qtyReceived}</td>
                      <td className={`${TD} ${NUM}`}>
                        {l.closedShort ? 'closed' : l.qtyBackordered}
                      </td>
                      <td className={`${TD} ${NUM}`}>{formatCurrency(l.unitCostCents)}</td>
                      <td className={`${TD} ${NUM}`}>{formatCurrency(l.lineTotalCents)}</td>
                      {po.status === 'DRAFT' && (
                        <td className={TD}>
                          <Btn onClick={() => void act(() => window.api.ordering.removeLine(l.id))}>
                            Remove
                          </Btn>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              {po.status === 'DRAFT' && (
                <Btn
                  variant="primary"
                  busy={busy}
                  disabled={po.lines.length === 0}
                  onClick={() => void act(() => window.api.ordering.approve(po.id), 'Approved.')}
                >
                  Approve
                </Btn>
              )}
              {po.status === 'APPROVED' && canAutoSend && (
                <Btn
                  variant="primary"
                  busy={busy}
                  onClick={() =>
                    void act(async () => {
                      const r = await window.api.ordering.send(po.id)
                      setMsg({ kind: r.status === 'SENT' ? 'success' : 'warning', text: r.message })
                    })
                  }
                >
                  <Send className="icon-4" aria-hidden="true" />
                  Send to {po.supplierName}
                </Btn>
              )}
              {po.status === 'APPROVED' && (
                <Btn
                  busy={busy}
                  onClick={() =>
                    void act(() => window.api.ordering.unapprove(po.id), 'Moved back to draft.')
                  }
                >
                  Back to draft
                </Btn>
              )}
              {['SENT', 'ACKNOWLEDGED', 'PARTIALLY_RECEIVED', 'APPROVED', 'UNKNOWN'].includes(
                po.status
              ) && (
                <Btn onClick={() => onReceive(po.id)}>
                  <PackageOpen className="icon-4" aria-hidden="true" />
                  Receive
                </Btn>
              )}
              {!['RECEIVED', 'CANCELLED'].includes(po.status) && (
                <Btn
                  variant="danger"
                  busy={busy}
                  onClick={() => {
                    if (
                      window.confirm(
                        `Cancel ${po.poNumber}?${po.status === 'SENT' ? ' It was already sent: also cancel it with the supplier.' : ''}`
                      )
                    )
                      void act(
                        () => window.api.ordering.cancel(po.id, 'Cancelled by user'),
                        'Cancelled.'
                      )
                  }}
                >
                  <Ban className="icon-4" aria-hidden="true" />
                  Cancel order
                </Btn>
              )}
            </div>

            {po.status !== 'DRAFT' && (
              <div className="mt-4 space-y-3 border-t border-[var(--border)] pt-3">
                <p className="text-xs font-semibold">Place it with {po.supplierName}</p>
                <div className="flex flex-wrap gap-2">
                  <Btn
                    onClick={() =>
                      void act(async () => {
                        const p = await window.api.ordering.savePoFile(po.id, 'pdf')
                        if (p) setMsg({ kind: 'success', text: `Saved ${p}` })
                      })
                    }
                  >
                    <Download className="icon-4" aria-hidden="true" />
                    Printable PDF
                  </Btn>
                  <Btn
                    onClick={() =>
                      void act(async () => {
                        const p = await window.api.ordering.savePoFile(po.id, 'csv')
                        if (p) setMsg({ kind: 'success', text: `Saved ${p}` })
                      })
                    }
                  >
                    <Download className="icon-4" aria-hidden="true" />
                    CSV file
                  </Btn>
                  <Btn
                    onClick={() =>
                      void act(async () =>
                        setQuick((await window.api.ordering.exportPo(po.id)).quickOrder)
                      )
                    }
                  >
                    <ClipboardCopy className="icon-4" aria-hidden="true" />
                    Quick order list
                  </Btn>
                </div>
                {quick !== null && (
                  <div className="space-y-2">
                    <textarea
                      readOnly
                      className="input h-32 font-mono text-xs"
                      aria-label="Quick order list"
                      value={quick}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                    <Btn
                      onClick={() =>
                        void navigator.clipboard.writeText(quick).then(() =>
                          setMsg({
                            kind: 'success',
                            text: 'Copied. Paste it into the supplier ordering page.'
                          })
                        )
                      }
                    >
                      Copy to clipboard
                    </Btn>
                  </div>
                )}
                {po.status === 'APPROVED' && !canAutoSend && (
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="text-xs">
                      <span className="mb-1 block text-[var(--muted-foreground)]">
                        Supplier order reference (optional)
                      </span>
                      <input
                        className="input"
                        value={ref}
                        onChange={(e) => setRef(e.target.value)}
                      />
                    </label>
                    <Btn
                      variant="primary"
                      busy={busy}
                      onClick={() =>
                        void act(() => window.api.ordering.markSent(po.id, ref), 'Marked as sent.')
                      }
                    >
                      I placed this order
                    </Btn>
                  </div>
                )}
              </div>
            )}
          </Card>
        )}
      </div>
    </div>
  )
}
