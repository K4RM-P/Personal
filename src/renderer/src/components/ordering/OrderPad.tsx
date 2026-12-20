import * as React from 'react'
import { AlertTriangle, ClipboardList, Plus, ScanBarcode, ShieldAlert } from 'lucide-react'
import { formatCurrency } from '@shared/formatCurrency'
import type {
  StockoutRequestDTO,
  SuggestionGroupDTO,
  SuggestionResultDTO,
  SupplierItemDTO
} from '@shared/orderingTypes'
import { Card, CardDescription, CardHeader, CardTitle } from '../ui/Card'
import { Alert } from '../ui/Alert'
import { EmptyState } from '../ui/EmptyState'
import { Btn, NUM, TD, TH, errText } from './ui'

interface PadLine {
  key: string
  supplierItemId: number
  supplierId: number
  productId: number
  name: string
  itemNumber: string
  onHand: number | null
  sold7: number | null
  sold28: number | null
  qty: number
  unitCostCents: number
  manual: boolean
}

function ProductPicker({
  onPick,
  placeholder
}: {
  onPick: (p: { id: number; name: string }) => void
  placeholder: string
}): React.JSX.Element {
  const [q, setQ] = React.useState('')
  const [results, setResults] = React.useState<
    { id: number; name: string; barcode: string | null }[]
  >([])
  const [msg, setMsg] = React.useState<string | null>(null)

  const run = async (): Promise<void> => {
    setMsg(null)
    const term = q.trim()
    if (!term) return
    try {
      const r = await window.api.ordering.searchProducts(term)
      const exact = r.filter((p) => p.barcode === term)
      if (exact.length === 1) {
        onPick(exact[0])
        setQ('')
        setResults([])
      } else {
        setResults(r)
        if (r.length === 0) setMsg('No matching product.')
      }
    } catch (e) {
      setMsg(errText(e))
    }
  }
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <div className="relative flex-1">
          <ScanBarcode
            className="icon-4 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted-foreground)]"
            aria-hidden="true"
          />
          <input
            className="input pl-9"
            value={q}
            placeholder={placeholder}
            aria-label={placeholder}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void run()}
          />
        </div>
        <Btn onClick={() => void run()}>Search</Btn>
      </div>
      {msg && <p className="text-xs text-[var(--muted-foreground)]">{msg}</p>}
      {results.length > 0 && (
        <ul className="max-h-48 divide-y divide-[var(--border)] overflow-y-auto rounded-[var(--radius)] border border-[var(--border)]">
          {results.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="flex min-h-11 w-full items-center justify-between px-3 text-left text-sm hover:bg-[var(--muted)]"
                onClick={() => {
                  onPick(p)
                  setResults([])
                  setQ('')
                }}
              >
                <span>{p.name}</span>
                <span className="text-xs text-[var(--muted-foreground)]">{p.barcode ?? ''}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function OrderPad({
  isManager,
  onOpenPo
}: {
  isManager: boolean
  onOpenPo: (id: number) => void
}): React.JSX.Element {
  const [data, setData] = React.useState<SuggestionResultDTO | null>(null)
  const [requests, setRequests] = React.useState<StockoutRequestDTO[]>([])
  const [qty, setQty] = React.useState<Record<string, number>>({})
  const [off, setOff] = React.useState<Set<string>>(new Set())
  const [manual, setManual] = React.useState<PadLine[]>([])
  const [choose, setChoose] = React.useState<{ name: string; items: SupplierItemDTO[] } | null>(
    null
  )
  const [busy, setBusy] = React.useState<number | null>(null)
  const [msg, setMsg] = React.useState<{ kind: 'success' | 'error' | 'info'; text: string } | null>(
    null
  )
  const [reqNote, setReqNote] = React.useState('')
  const [reqProduct, setReqProduct] = React.useState<{ id: number; name: string } | null>(null)

  const load = React.useCallback(async () => {
    try {
      const [pad, reqs] = await Promise.all([
        window.api.ordering.pad(),
        window.api.ordering.listRequests()
      ])
      setData(pad)
      setRequests(reqs)
    } catch (e) {
      setMsg({ kind: 'error', text: errText(e) })
    }
  }, [])
  React.useEffect(() => {
    void load()
  }, [load])

  const suggested: PadLine[] = (data?.groups ?? []).flatMap((g) =>
    g.lines.map((l) => ({
      key: `s${l.supplierItemId}`,
      supplierItemId: l.supplierItemId,
      supplierId: g.supplierId,
      productId: l.productId,
      name: l.name,
      itemNumber: l.supplierItemNumber,
      onHand: l.onHand,
      sold7: l.sold7,
      sold28: l.sold28,
      qty: l.suggestedQty,
      unitCostCents: l.unitCostCents,
      manual: false
    }))
  )
  const all = [
    ...suggested,
    ...manual.filter((m) => !suggested.some((s) => s.supplierItemId === m.supplierItemId))
  ]
  const suppliersInPad = new Map<number, string>()
  for (const g of data?.groups ?? []) suppliersInPad.set(g.supplierId, g.supplierName)

  const addManual = async (productId: number, name: string): Promise<void> => {
    if (!isManager) return
    const items = (await window.api.ordering.listItems({ productId })).filter(
      (i) => !i.discontinued
    )
    if (items.length === 0) {
      setMsg({
        kind: 'error',
        text: `${name} is not linked to a supplier yet (Settings, Suppliers).`
      })
      return
    }
    if (items.length > 1) setChoose({ name, items })
    else pushManual(items[0], name)
  }
  const pushManual = (it: SupplierItemDTO, name: string): void => {
    setChoose(null)
    setManual((m) =>
      m.some((x) => x.supplierItemId === it.id)
        ? m
        : [
            ...m,
            {
              key: `m${it.id}`,
              supplierItemId: it.id,
              supplierId: it.supplierId,
              productId: it.productId,
              name,
              itemNumber: it.supplierItemNumber,
              onHand: null,
              sold7: null,
              sold28: null,
              qty: 1,
              unitCostCents: it.costCents,
              manual: true
            }
          ]
    )
    void window.api.ordering.suppliers().then((s) => {
      const sup = s.find((x) => x.id === it.supplierId)
      if (sup) suppliersInPad.set(sup.id, sup.name)
      setData((d) => (d ? { ...d } : d))
    })
  }

  const groupsToShow: { supplierId: number; name: string; lines: PadLine[] }[] = []
  for (const l of all) {
    let g = groupsToShow.find((x) => x.supplierId === l.supplierId)
    if (!g) {
      g = {
        supplierId: l.supplierId,
        name: suppliersInPad.get(l.supplierId) ?? `Supplier ${l.supplierId}`,
        lines: []
      }
      groupsToShow.push(g)
    }
    g.lines.push(l)
  }

  const createDraft = async (g: { supplierId: number; lines: PadLine[] }): Promise<void> => {
    const lines = g.lines
      .filter((l) => !off.has(l.key))
      .map((l) => ({ supplierItemId: l.supplierItemId, qty: qty[l.key] ?? l.qty }))
      .filter((l) => l.qty > 0)
    if (lines.length === 0) return
    setBusy(g.supplierId)
    try {
      const po = await window.api.ordering.createPo(g.supplierId, lines)
      setManual((m) => m.filter((x) => x.supplierId !== g.supplierId))
      setMsg({
        kind: 'success',
        text: `Draft order ${po.poNumber} created. Review and approve it under Orders.`
      })
      await load()
      onOpenPo(po.id)
    } catch (e) {
      setMsg({ kind: 'error', text: errText(e) })
    } finally {
      setBusy(null)
    }
  }

  const addRequestToPad = async (r: StockoutRequestDTO): Promise<void> => {
    if (r.productId == null) return
    await addManual(r.productId, r.productName)
    await window.api.ordering.updateRequest(r.id, 'ORDERED')
    await load()
  }

  return (
    <div className="space-y-4">
      {msg && <Alert variant={msg.kind}>{msg.text}</Alert>}

      {!data ? (
        <Alert variant="pending">Loading order pad...</Alert>
      ) : (
        <>
          {groupsToShow.length === 0 && (
            <EmptyState
              icon={ClipboardList}
              title="Nothing needs ordering right now"
              description="Items appear here when stock falls to their reorder point. Set rules under Settings, Reorder rules."
            />
          )}
          {groupsToShow.map((g) => {
            const chosen = g.lines.filter((l) => !off.has(l.key))
            const total = chosen.reduce((s, l) => s + (qty[l.key] ?? l.qty) * l.unitCostCents, 0)
            return (
              <Card key={g.supplierId}>
                <CardHeader>
                  <CardTitle>{g.name}</CardTitle>
                  <CardDescription>
                    {chosen.length} of {g.lines.length} items selected,{' '}
                    <span className="tabular-nums">{formatCurrency(total)}</span>
                  </CardDescription>
                </CardHeader>
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr>
                        {isManager && <th className={TH} aria-label="Include" />}
                        <th className={TH}>Item</th>
                        <th className={`${TH} text-right`}>On hand</th>
                        <th className={`${TH} text-right`}>Sold 7d</th>
                        <th className={`${TH} text-right`}>Sold 28d</th>
                        <th className={`${TH} text-right`}>Order qty</th>
                        <th className={`${TH} text-right`}>Unit cost</th>
                        <th className={`${TH} text-right`}>Line total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {g.lines.map((l) => {
                        const q = qty[l.key] ?? l.qty
                        return (
                          <tr key={l.key} className="border-t border-[var(--border)]">
                            {isManager && (
                              <td className={TD}>
                                <input
                                  type="checkbox"
                                  aria-label={`Include ${l.name}`}
                                  className="h-5 w-5"
                                  checked={!off.has(l.key)}
                                  onChange={(e) => {
                                    const n = new Set(off)
                                    if (e.target.checked) n.delete(l.key)
                                    else n.add(l.key)
                                    setOff(n)
                                  }}
                                />
                              </td>
                            )}
                            <td className={TD}>
                              {l.name}
                              <div className="text-xs text-[var(--muted-foreground)]">
                                #{l.itemNumber}
                                {l.manual ? ' (added by hand)' : ''}
                              </div>
                            </td>
                            <td className={`${TD} ${NUM}`}>{l.onHand ?? ''}</td>
                            <td className={`${TD} ${NUM}`}>{l.sold7 ?? ''}</td>
                            <td className={`${TD} ${NUM}`}>{l.sold28 ?? ''}</td>
                            <td className={`${TD} ${NUM}`}>
                              {isManager ? (
                                <input
                                  className="input w-20 text-right tabular-nums"
                                  inputMode="numeric"
                                  aria-label={`Quantity for ${l.name}`}
                                  value={q}
                                  onChange={(e) => {
                                    const v = Number(e.target.value.replace(/\D/g, ''))
                                    setQty({ ...qty, [l.key]: v })
                                  }}
                                />
                              ) : (
                                q
                              )}
                            </td>
                            <td className={`${TD} ${NUM}`}>{formatCurrency(l.unitCostCents)}</td>
                            <td className={`${TD} ${NUM}`}>
                              {formatCurrency(q * l.unitCostCents)}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                {isManager && (
                  <div className="mt-3 flex justify-end">
                    <Btn
                      variant="primary"
                      busy={busy === g.supplierId}
                      disabled={chosen.length === 0}
                      onClick={() => void createDraft(g)}
                    >
                      <Plus className="icon-4" aria-hidden="true" />
                      Create draft order
                    </Btn>
                  </div>
                )}
              </Card>
            )
          })}

          {(data.excluded.length > 0 || data.unlinked.length > 0) && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <ShieldAlert className="icon-5" aria-hidden="true" />
                  Not ordered automatically
                </CardTitle>
                <CardDescription>
                  Controlled items and DIN items are never suggested. They can only be ordered by
                  hand by a Manager.
                </CardDescription>
              </CardHeader>
              <ul className="space-y-1 text-sm">
                {data.excluded.map((x) => (
                  <li key={x.productId}>
                    <b>{x.name}</b>{' '}
                    <span className="text-[var(--muted-foreground)]">{x.reason}</span>
                  </li>
                ))}
                {data.unlinked.map((x) => (
                  <li key={x.productId} className="flex items-center gap-1">
                    <AlertTriangle className="icon-4 text-[var(--warning)]" aria-hidden="true" />
                    <b>{x.name}</b>{' '}
                    <span className="text-[var(--muted-foreground)]">has no supplier linked</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}

      {isManager && (
        <Card>
          <CardHeader>
            <CardTitle>Add an item by hand</CardTitle>
            <CardDescription>Search by name or scan a barcode.</CardDescription>
          </CardHeader>
          <ProductPicker
            placeholder="Search or scan an item"
            onPick={(p) => void addManual(p.id, p.name)}
          />
          {choose && (
            <div className="mt-3 space-y-1">
              <p className="text-xs font-semibold">Which supplier for {choose.name}?</p>
              {choose.items.map((it) => (
                <Btn key={it.id} className="mr-2" onClick={() => pushManual(it, choose.name)}>
                  Supplier #{it.supplierItemNumber} at {formatCurrency(it.costCents)}
                </Btn>
              ))}
            </div>
          )}
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>We are out of this</CardTitle>
          <CardDescription>
            Note an item that ran out or a customer asked for. A Manager sees these when ordering.
          </CardDescription>
        </CardHeader>
        <div className="space-y-2">
          {reqProduct ? (
            <p className="text-sm">
              Item: <b>{reqProduct.name}</b>{' '}
              <button
                className="text-xs text-[var(--primary)] underline"
                onClick={() => setReqProduct(null)}
              >
                change
              </button>
            </p>
          ) : (
            <ProductPicker
              placeholder="Find the item (optional)"
              onPick={(p) => setReqProduct(p)}
            />
          )}
          <div className="flex gap-2">
            <input
              className="input flex-1"
              placeholder="Note, for example: customer asked twice"
              aria-label="Note"
              value={reqNote}
              onChange={(e) => setReqNote(e.target.value)}
            />
            <Btn
              variant="primary"
              disabled={!reqProduct && !reqNote.trim()}
              onClick={async () => {
                try {
                  await window.api.ordering.createRequest({
                    productId: reqProduct?.id ?? null,
                    note: reqNote
                  })
                  setReqNote('')
                  setReqProduct(null)
                  setMsg({ kind: 'success', text: 'Request added.' })
                  await load()
                } catch (e) {
                  setMsg({ kind: 'error', text: errText(e) })
                }
              }}
            >
              Add request
            </Btn>
          </div>
        </div>
        {requests.length > 0 && (
          <ul className="mt-3 divide-y divide-[var(--border)]">
            {requests.map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
              >
                <span>
                  <b>{r.productName || 'Unlisted item'}</b>{' '}
                  {r.note && <span className="text-[var(--muted-foreground)]">{r.note}</span>}
                  <span className="ml-2 text-xs text-[var(--muted-foreground)]">
                    {r.requestedBy}, {new Date(r.createdAt).toLocaleDateString()}
                  </span>
                </span>
                {isManager && (
                  <span className="flex gap-2">
                    {r.productId != null && (
                      <Btn onClick={() => void addRequestToPad(r)}>Add to order</Btn>
                    )}
                    <Btn
                      onClick={async () => {
                        await window.api.ordering.updateRequest(r.id, 'DISMISSED')
                        await load()
                      }}
                    >
                      Dismiss
                    </Btn>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}

export type { SuggestionGroupDTO }
