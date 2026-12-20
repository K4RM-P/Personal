import * as React from 'react'
import { formatCurrency } from '@shared/formatCurrency'
import type { OrderingReportName } from '@shared/orderingTypes'
import { Card, CardDescription, CardHeader, CardTitle } from '../ui/Card'
import { Alert } from '../ui/Alert'
import { Btn, TD, TH, errText } from './ui'

type Row = Record<string, unknown>
interface Col {
  key: string
  label: string
  money?: boolean
  date?: boolean
  num?: boolean
}

const REPORTS: {
  id: OrderingReportName
  label: string
  desc: string
  ranged?: boolean
  cols: Col[]
}[] = [
  {
    id: 'openPos',
    label: 'Open orders',
    desc: 'Orders not yet fully received.',
    cols: [
      { key: 'poNumber', label: 'Order' },
      { key: 'supplier', label: 'Supplier' },
      { key: 'status', label: 'Status' },
      { key: 'lines', label: 'Items', num: true },
      { key: 'totalCents', label: 'Total', money: true },
      { key: 'createdAt', label: 'Created', date: true }
    ]
  },
  {
    id: 'backorders',
    label: 'Backorders',
    desc: 'Items ordered but not delivered.',
    cols: [
      { key: 'poNumber', label: 'Order' },
      { key: 'supplier', label: 'Supplier' },
      { key: 'itemNumber', label: 'Item #' },
      { key: 'description', label: 'Description' },
      { key: 'qtyBackordered', label: 'Qty', num: true },
      { key: 'valueCents', label: 'Value', money: true }
    ]
  },
  {
    id: 'purchases',
    label: 'Purchases by supplier',
    desc: 'Goods received, valued at invoice or order cost.',
    ranged: true,
    cols: [
      { key: 'supplier', label: 'Supplier' },
      { key: 'receipts', label: 'Deliveries', num: true },
      { key: 'spendCents', label: 'Spend', money: true }
    ]
  },
  {
    id: 'costChanges',
    label: 'Cost changes',
    desc: 'Supplier cost changes applied from invoices and catalogues.',
    ranged: true,
    cols: [
      { key: 'at', label: 'When', date: true },
      { key: 'product', label: 'Item' },
      { key: 'oldCostCents', label: 'Old', money: true },
      { key: 'newCostCents', label: 'New', money: true },
      { key: 'deltaCents', label: 'Change', money: true },
      { key: 'source', label: 'Source' }
    ]
  },
  {
    id: 'overstock',
    label: 'No sales in 60+ days',
    desc: 'In stock but not sold for 60 days: possible overstock.',
    cols: [
      { key: 'name', label: 'Item' },
      { key: 'onHand', label: 'On hand', num: true },
      { key: 'valueCents', label: 'Value at cost', money: true }
    ]
  },
  {
    id: 'lostSales',
    label: 'Out-of-stock lost sales',
    desc: 'Estimate: days at zero stock times average daily sales.',
    cols: [
      { key: 'name', label: 'Item' },
      { key: 'daysAtZero', label: 'Days at zero', num: true },
      { key: 'lostUnits', label: 'Est. units lost', num: true },
      { key: 'lostCents', label: 'Est. sales lost', money: true }
    ]
  }
]

const day = (d: Date): string => d.toISOString().slice(0, 10)

export function OrderingReports(): React.JSX.Element {
  const [id, setId] = React.useState<OrderingReportName>('openPos')
  const [from, setFrom] = React.useState(day(new Date(Date.now() - 30 * 86_400_000)))
  const [to, setTo] = React.useState(day(new Date()))
  const [rows, setRows] = React.useState<Row[]>([])
  const [stock, setStock] = React.useState<{ units: number; valueCents: number } | null>(null)
  const [err, setErr] = React.useState<string | null>(null)
  const rep = REPORTS.find((r) => r.id === id)!

  const run = React.useCallback(async () => {
    setErr(null)
    try {
      const end = new Date(to)
      end.setDate(end.getDate() + 1)
      const data = (await window.api.ordering.report(id, {
        from: new Date(from).toISOString(),
        to: end.toISOString()
      })) as Row[]
      setRows(data)
    } catch (e) {
      setErr(errText(e))
    }
  }, [id, from, to])
  React.useEffect(() => {
    void run()
  }, [run])
  React.useEffect(() => {
    void window.api.ordering
      .report('stockValue')
      .then((r) => setStock(r as { units: number; valueCents: number }))
  }, [])

  const cell = (c: Col, v: unknown): string => {
    if (v == null) return ''
    if (c.money) return formatCurrency(Number(v))
    if (c.date) return new Date(v as string | Date).toLocaleDateString()
    return String(v)
  }
  const total = rep.cols.find((c) => c.money && /spend|value|lost/i.test(c.key))

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Stock value at cost</CardTitle>
          <CardDescription>
            <span className="tabular-nums">{stock ? formatCurrency(stock.valueCents) : '...'}</span>{' '}
            across <span className="tabular-nums">{stock?.units ?? 0}</span> units on hand
          </CardDescription>
        </CardHeader>
      </Card>
      <Card>
        <div className="mb-3 flex flex-wrap gap-1">
          {REPORTS.map((r) => (
            <button
              key={r.id}
              onClick={() => setId(r.id)}
              className={`min-h-11 rounded-[var(--radius)] px-3 text-xs font-semibold ${r.id === id ? 'bg-[var(--primary)] text-[var(--primary-foreground)]' : 'border border-[var(--border)]'}`}
            >
              {r.label}
            </button>
          ))}
        </div>
        <p className="mb-3 text-xs text-[var(--muted-foreground)]">{rep.desc}</p>
        {rep.ranged && (
          <div className="mb-3 flex flex-wrap items-end gap-2 text-xs">
            <label>
              <span className="mb-1 block text-[var(--muted-foreground)]">From</span>
              <input
                type="date"
                className="input"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </label>
            <label>
              <span className="mb-1 block text-[var(--muted-foreground)]">To</span>
              <input
                type="date"
                className="input"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </label>
            <Btn onClick={() => void run()}>Refresh</Btn>
          </div>
        )}
        {err && <Alert variant="error">{err}</Alert>}
        {rows.length === 0 && !err ? (
          <p className="text-sm text-[var(--muted-foreground)]">Nothing to show.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  {rep.cols.map((c) => (
                    <th key={c.key} className={`${TH} ${c.money || c.num ? 'text-right' : ''}`}>
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className="border-t border-[var(--border)]">
                    {rep.cols.map((c) => (
                      <td
                        key={c.key}
                        className={`${TD} ${c.money || c.num ? 'text-right tabular-nums' : ''}`}
                      >
                        {cell(c, r[c.key])}
                      </td>
                    ))}
                  </tr>
                ))}
                {total && rows.length > 0 && (
                  <tr className="border-t-2 border-[var(--border)] font-semibold">
                    <td className={TD} colSpan={rep.cols.length - 1}>
                      Total
                    </td>
                    <td className={`${TD} text-right tabular-nums`}>
                      {formatCurrency(rows.reduce((s, r) => s + Number(r[total.key] ?? 0), 0))}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}
