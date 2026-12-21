import type { NoSaleOpenRow } from '@shared/drawer'
import { OrderingDashboardCard } from '../components/ordering/OrderingDashboardCard'
import * as React from 'react'
import { FileBarChart2, PackageSearch, Search, ArrowUp, ArrowDown, ArrowUpDown } from 'lucide-react'
import { Card, CardHeader, CardTitle, CardDescription } from '../components/ui/Card'
import { Alert } from '../components/ui/Alert'
import { EmptyState } from '../components/ui/EmptyState'
import { cn } from '../lib/utils'
import { formatCurrency } from '@shared/formatCurrency'
import { buildCompleteProductSalesCsv } from '@shared/completeProductSalesCsv'
import type {
  DashboardData,
  SalesSummary,
  TopItemRow,
  SlowItemRow,
  DailySalesRow,
  TenderBreakdownRow,
  CashierTotalRow,
  InventoryValuation,
  CustomerActivityRow,
  CustomerDebtReport,
  CustomerDebtRow,
  CompleteProductSaleRow
} from '@shared/types'

type ReportTab = 'dashboard' | 'sales' | 'inventory' | 'cashiers' | 'customers'

// Shared focus-visible treatment for interactive elements in this screen —
// matches the ring style already used by the Switch primitive.
const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2'

type SortDir = 'asc' | 'desc'

// Generic client-side column sort for report tables (data is already fully
// loaded in-memory per range, so sorting is a pure display concern here).
function useSort<T>(rows: T[], initialKey: keyof T, initialDir: SortDir = 'desc') {
  const [sortKey, setSortKey] = React.useState<keyof T>(initialKey)
  const [sortDir, setSortDir] = React.useState<SortDir>(initialDir)

  const sorted = React.useMemo(() => {
    const copy = [...rows]
    copy.sort((a, b) => {
      const av = a[sortKey]
      const bv = b[sortKey]
      let cmp: number
      if (typeof av === 'number' && typeof bv === 'number') cmp = av - bv
      else cmp = String(av).localeCompare(String(bv))
      return sortDir === 'asc' ? cmp : -cmp
    })
    return copy
  }, [rows, sortKey, sortDir])

  const toggleSort = (key: keyof T) => {
    if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    else {
      setSortKey(key)
      setSortDir('desc')
    }
  }

  return { sorted, sortKey, sortDir, toggleSort }
}

// Sortable table header cell — click to sort, arrow indicates active
// direction, neutral up/down glyph shows the affordance on inactive columns.
function SortableTh<T>({
  label,
  sortKeyName,
  active,
  dir,
  onSort,
  align = 'left'
}: {
  label: string
  sortKeyName: keyof T
  active: boolean
  dir: SortDir
  onSort: (key: keyof T) => void
  align?: 'left' | 'right'
}): React.JSX.Element {
  const Icon = active ? (dir === 'asc' ? ArrowUp : ArrowDown) : ArrowUpDown
  return (
    <th className={cn('pb-2 pr-3 font-medium', align === 'right' && 'text-right')}>
      <button
        type="button"
        onClick={() => onSort(sortKeyName)}
        aria-label={`Sort by ${label}`}
        className={cn(
          'inline-flex min-h-9 items-center gap-1 rounded-[var(--radius)] px-1 hover:text-[var(--foreground)]',
          active && 'text-[var(--foreground)]',
          align === 'right' && 'flex-row-reverse',
          FOCUS_RING
        )}
      >
        <span>{label}</span>
        <Icon className={cn('icon-3_5 shrink-0', !active && 'opacity-40')} aria-hidden="true" />
      </button>
    </th>
  )
}

function formatPercent(value: number): string {
  return `${value >= 0 ? '' : '-'}${Math.abs(value).toFixed(1)}%`
}

function todayStr(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function monthStartStr(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
}

function thirtyDaysAgoStr(): string {
  const d = new Date()
  d.setDate(d.getDate() - 30)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// ---------------------------------------------------------------------------
// Date-range picker component (used across all reports)
// ---------------------------------------------------------------------------

function DateRangePicker({
  fromDate,
  toDate,
  onChange,
  presets
}: {
  fromDate: string
  toDate: string
  onChange: (from: string, to: string) => void
  presets?: { label: string; from: string; to: string }[]
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-end gap-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-4">
      <div className="flex flex-col gap-1">
        <label
          htmlFor="report-from-date"
          className="text-xs font-medium text-[var(--muted-foreground)]"
        >
          From
        </label>
        <input
          id="report-from-date"
          type="date"
          value={fromDate}
          onChange={(e) => onChange(e.target.value, toDate)}
          className={cn('input w-auto', FOCUS_RING)}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label
          htmlFor="report-to-date"
          className="text-xs font-medium text-[var(--muted-foreground)]"
        >
          To
        </label>
        <input
          id="report-to-date"
          type="date"
          value={toDate}
          onChange={(e) => onChange(fromDate, e.target.value)}
          className={cn('input w-auto', FOCUS_RING)}
        />
      </div>
      {presets && presets.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {presets.map((p) => (
            <button
              key={p.label}
              onClick={() => onChange(p.from, p.to)}
              className={cn(
                'min-h-11 rounded-[var(--radius)] border border-[var(--border)] px-4 text-xs font-medium text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]',
                FOCUS_RING
              )}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// CSV export helper
// ---------------------------------------------------------------------------

function csvEscape(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  const str = String(value)
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

function downloadCsv(filename: string, headers: string[], rows: string[][]): void {
  const now = new Date()
  const header = `# Report: ${filename}\n# Generated: ${now.toISOString()}\n`
  const csv = [
    header,
    headers.map(csvEscape).join(','),
    ...rows.map((r) => r.map(csvEscape).join(','))
  ].join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${filename}-${todayStr()}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

/** Downloads an already-built CSV string as-is — used for the Complete Products
 *  Sales Report so the manual "Export CSV" button and the scheduled auto-export
 *  (main/reports/reportCsvExporter.ts) produce byte-identical formatting. */
function downloadCsvText(filename: string, csvText: string): void {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${filename}-${todayStr()}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

// ---------------------------------------------------------------------------
// Dashboard page (landing page)
// ---------------------------------------------------------------------------

function DashboardPage(): React.JSX.Element {
  const [data, setData] = React.useState<DashboardData | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    let active = true
    setLoading(true)
    window.api.reports
      .getDashboard()
      .then((d) => {
        if (active) setData(d)
      })
      .catch((err: Error) => {
        if (active) setError(err.message)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  if (loading) return <Alert variant="pending">Loading dashboard…</Alert>
  if (error) return <Alert variant="error">Failed to load dashboard: {error}</Alert>
  if (!data)
    return (
      <EmptyState
        icon={FileBarChart2}
        title="No data yet"
        description="Dashboard figures appear once sales start coming in."
      />
    )

  const renderSalesCard = (title: string, sales: SalesSummary, topItems: TopItemRow[]) => (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>Sales summary</CardDescription>
      </CardHeader>
      <div className="space-y-2 text-sm">
        <div className="flex justify-between border-b border-[var(--border)] pb-1">
          <span className="text-[var(--muted-foreground)]">Gross</span>
          <span className="font-semibold tabular-nums">{formatCurrency(sales.grossCents)}</span>
        </div>
        <div className="flex justify-between border-b border-[var(--border)] pb-1">
          <span className="text-[var(--muted-foreground)]">Returns</span>
          <span className="font-semibold tabular-nums text-[var(--error)]">
            {formatCurrency(sales.returnsCents)}
          </span>
        </div>
        <div className="flex justify-between border-b border-[var(--border)] pb-1">
          <span className="font-semibold">Net</span>
          <span className="font-bold tabular-nums">{formatCurrency(sales.netCents)}</span>
        </div>
        <div className="flex justify-between border-b border-[var(--border)] pb-1">
          <span className="text-[var(--muted-foreground)]">COGS</span>
          <span className="tabular-nums">{formatCurrency(sales.cogsCents)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-[var(--muted-foreground)]">Margin</span>
          <span className="font-semibold tabular-nums">{formatPercent(sales.marginPercent)}</span>
        </div>
        <div className="mt-3 space-y-1">
          <div className="flex justify-between text-xs">
            <span className="text-[var(--muted-foreground)]">Transactions</span>
            <span className="tabular-nums">{sales.transactionCount}</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-[var(--muted-foreground)]">Avg. value</span>
            <span className="tabular-nums">{formatCurrency(sales.avgTransactionCents)}</span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-[var(--muted-foreground)]">New / Repeat</span>
            <span className="tabular-nums">
              {sales.newCustomers} / {sales.repeatCustomers}
            </span>
          </div>
        </div>
        {topItems.length > 0 && (
          <div className="mt-3">
            <div className="mb-1 text-xs font-semibold text-[var(--muted-foreground)]">
              Top Items
            </div>
            {topItems.slice(0, 3).map((item) => (
              <div
                key={item.productId}
                className="flex justify-between text-xs border-t border-[var(--border)] py-1"
              >
                <span className="truncate">{item.name}</span>
                <span className="tabular-nums">
                  {item.quantity} × {formatCurrency(item.revenueCents)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </Card>
  )

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <p className="text-sm text-[var(--muted-foreground)]">Today and this month at a glance.</p>
      </div>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        {renderSalesCard('Today', data.today.sales, data.today.topItems)}
        {renderSalesCard('This Month', data.thisMonth.sales, data.thisMonth.topItems)}
      </div>

      <OrderingDashboardCard />

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Alerts</CardTitle>
            <CardDescription>Items needing attention</CardDescription>
          </CardHeader>
          <div className="space-y-2">
            <div className="flex justify-between text-sm">
              <span className="text-[var(--muted-foreground)]">Low stock</span>
              <span className="font-semibold">{data.alerts.lowStockCount}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-[var(--muted-foreground)]">Out of stock</span>
              <span className="font-semibold">{data.alerts.outOfStockCount}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-[var(--muted-foreground)]">Overdue tabs</span>
              <span className="font-semibold">{data.alerts.overdueTabCount}</span>
            </div>
          </div>
        </Card>

        {data.creditHealth && (
          <Card>
            <CardHeader>
              <CardTitle>Pharmacy Credit</CardTitle>
              <CardDescription>Tab account health</CardDescription>
            </CardHeader>
            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-[var(--muted-foreground)]">Active accounts</span>
                <span className="font-semibold">
                  {data.creditHealth.activeAccounts} (
                  {formatPercent(data.creditHealth.adoptionPercent)} of customers)
                </span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-[var(--muted-foreground)]">Total outstanding</span>
                <span className="font-semibold">
                  {formatCurrency(data.creditHealth.totalOutstandingCents)}
                </span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-[var(--muted-foreground)]">Overdue accounts</span>
                <span className="font-semibold text-[var(--owed)]">
                  {data.creditHealth.overdueAccounts} (
                  {formatCurrency(data.creditHealth.overdueCents)})
                </span>
              </div>
            </div>
          </Card>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Sales Reports page
// ---------------------------------------------------------------------------

function SalesReportsPage(): React.JSX.Element {
  const [fromDate, setFromDate] = React.useState(thirtyDaysAgoStr)
  const [toDate, setToDate] = React.useState(todayStr)
  const [dailySales, setDailySales] = React.useState<DailySalesRow[]>([])
  const [tenderData, setTenderData] = React.useState<TenderBreakdownRow[]>([])
  const [topItems, setTopItems] = React.useState<TopItemRow[]>([])
  const [slowItems, setSlowItems] = React.useState<SlowItemRow[]>([])
  const [completeProductSales, setCompleteProductSales] = React.useState<CompleteProductSaleRow[]>(
    []
  )
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [subTab, setSubTab] = React.useState<'daily' | 'tender' | 'top' | 'slow' | 'products'>(
    'daily'
  )

  const loadData = React.useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [daily, tender, top, slow, products] = await Promise.all([
        window.api.reports.getDailySales(fromDate, toDate),
        window.api.reports.getSalesByTender(fromDate, toDate),
        window.api.reports.getTopItems(fromDate, toDate, 25),
        window.api.reports.getSlowItems(fromDate, toDate, 1),
        window.api.reports.getCompleteProductSales(fromDate, toDate)
      ])
      setDailySales(daily)
      setTenderData(tender)
      setTopItems(top)
      setSlowItems(slow)
      setCompleteProductSales(products)
    } catch (err: any) {
      console.error(err)
      setError(err instanceof Error ? err.message : 'Failed to load sales reports.')
    } finally {
      setLoading(false)
    }
  }, [fromDate, toDate])

  React.useEffect(() => {
    void loadData()
  }, [loadData])

  const presets = [
    { label: 'Today', from: todayStr(), to: todayStr() },
    { label: 'This Month', from: monthStartStr(), to: todayStr() },
    { label: 'Last 30 Days', from: thirtyDaysAgoStr(), to: todayStr() }
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Sales Reports</h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Daily breakdown, tender analysis, top and slow items.
          </p>
        </div>
        <button
          onClick={() => {
            if (subTab === 'products') {
              // Shared builder with main/reports/reportCsvExporter.ts — the manual export
              // and the scheduled auto-export always produce identically-formatted CSVs.
              const csv = buildCompleteProductSalesCsv(completeProductSales, {
                fromDate,
                toDate,
                generatedAt: new Date()
              })
              downloadCsvText('sales-products', csv)
              return
            }
            const csvRows = (() => {
              if (subTab === 'daily')
                return dailySales.map((r) => [
                  r.date,
                  String(r.transactionCount),
                  String(r.grossCents),
                  String(r.returnsCents),
                  String(r.netCents),
                  formatPercent(r.marginPercent)
                ])
              if (subTab === 'tender')
                return tenderData.map((r) => [
                  r.tender,
                  String(r.amountCents),
                  formatPercent(r.percent)
                ])
              if (subTab === 'top')
                return topItems.map((r) => [
                  r.name,
                  r.sku,
                  String(r.quantity),
                  String(r.revenueCents),
                  formatPercent(r.marginPercent)
                ])
              if (subTab === 'slow')
                return slowItems.map((r) => [
                  r.name,
                  r.sku,
                  String(r.quantitySold),
                  String(r.currentOnHand)
                ])
              // 'products' is handled by the early return above.
              return []
            })()
            const csvHeaders = (() => {
              if (subTab === 'daily')
                return ['Date', 'Transactions', 'Gross', 'Returns', 'Net', 'Margin%']
              if (subTab === 'tender') return ['Tender', 'Amount', '%']
              if (subTab === 'top') return ['Item', 'SKU', 'Qty', 'Revenue', 'Margin%']
              if (subTab === 'slow') return ['Item', 'SKU', 'Qty Sold', 'On Hand']
              // 'products' is handled by the early return above.
              return []
            })()
            downloadCsv(`sales-${subTab}`, csvHeaders, csvRows)
          }}
          className={cn(
            'min-h-11 rounded-[var(--radius)] bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]',
            FOCUS_RING
          )}
        >
          Export CSV
        </button>
      </div>

      <DateRangePicker
        fromDate={fromDate}
        toDate={toDate}
        onChange={(f, t) => {
          setFromDate(f)
          setToDate(t)
        }}
        presets={presets}
      />

      <div className="flex flex-wrap gap-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-1">
        {(['daily', 'tender', 'top', 'slow', 'products'] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setSubTab(tab)}
            className={cn(
              'min-h-11 rounded-[var(--radius)] px-4 text-xs font-semibold',
              subTab === tab
                ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]',
              FOCUS_RING
            )}
          >
            {tab === 'daily'
              ? 'Daily Breakdown'
              : tab === 'tender'
                ? 'By Tender'
                : tab === 'top'
                  ? 'Top Items'
                  : tab === 'slow'
                    ? 'Slow Items'
                    : 'Complete Products Sales Report'}
          </button>
        ))}
      </div>

      {loading && <Alert variant="pending">Loading…</Alert>}
      {!loading && error && <Alert variant="error">{error}</Alert>}

      {!loading && subTab === 'daily' && <DailySalesTable rows={dailySales} />}
      {!loading && subTab === 'tender' && <TenderTable rows={tenderData} />}
      {!loading && subTab === 'top' && <TopItemsTable rows={topItems} />}
      {!loading && subTab === 'slow' && <SlowItemsTable rows={slowItems} />}
      {!loading && subTab === 'products' && (
        <CompleteProductSalesTable rows={completeProductSales} />
      )}
    </div>
  )
}

function DailySalesTable({ rows }: { rows: DailySalesRow[] }): React.JSX.Element {
  const { sorted, sortKey, sortDir, toggleSort } = useSort(rows, 'date', 'desc')
  const th = (label: string, key: keyof DailySalesRow, align: 'left' | 'right' = 'left') => (
    <SortableTh
      label={label}
      sortKeyName={key}
      active={sortKey === key}
      dir={sortDir}
      onSort={toggleSort}
      align={align}
    />
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>Daily Sales</CardTitle>
        <CardDescription>
          Click a column to sort. Defaults to date, most recent first.
        </CardDescription>
      </CardHeader>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left text-[var(--muted-foreground)]">
              {th('Date', 'date')}
              {th('Transactions', 'transactionCount')}
              {th('Gross', 'grossCents', 'right')}
              {th('Returns', 'returnsCents', 'right')}
              {th('Net', 'netCents', 'right')}
              {th('Margin%', 'marginPercent', 'right')}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => (
              <tr
                key={row.date}
                className="border-b border-[var(--border)]/50 hover:bg-[var(--muted)]/30"
              >
                <td className="py-3 pr-3 font-medium">{row.date}</td>
                <td className="py-3 pr-3 tabular-nums">{row.transactionCount}</td>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {formatCurrency(row.grossCents)}
                </td>
                <td className="py-3 pr-3 text-right tabular-nums text-[var(--error)]">
                  {row.returnsCents !== 0 ? formatCurrency(row.returnsCents) : '—'}
                </td>
                <td className="py-3 pr-3 text-right font-semibold tabular-nums">
                  {formatCurrency(row.netCents)}
                </td>
                <td className="py-3 text-right tabular-nums">{formatPercent(row.marginPercent)}</td>
              </tr>
            ))}
            {sorted.length === 0 && (
              <tr>
                <td colSpan={6} className="py-6 text-center text-[var(--muted-foreground)]">
                  No sales in this period.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function CompleteProductSalesTable({
  rows
}: {
  rows: CompleteProductSaleRow[]
}): React.JSX.Element {
  const [search, setSearch] = React.useState('')
  const filtered = React.useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return rows
    return rows.filter((row) =>
      [row.date, row.receiptNumber, row.productName].some((field) =>
        field.toLowerCase().includes(q)
      )
    )
  }, [rows, search])
  const { sorted: sortedAll, sortKey, sortDir, toggleSort } = useSort(filtered, 'date', 'desc')
  // A wide date range on a busy pharmacy can produce tens of thousands of line
  // items; mounting them all as table rows freezes the tab. CSV export (above,
  // in the parent) still uses the full unsliced `rows`/`filtered` data — only
  // the DOM table is capped.
  const DISPLAY_CAP = 500
  const sorted = sortedAll.slice(0, DISPLAY_CAP)
  const th = (
    label: string,
    key: keyof CompleteProductSaleRow,
    align: 'left' | 'right' = 'left'
  ) => (
    <SortableTh
      label={label}
      sortKeyName={key}
      active={sortKey === key}
      dir={sortDir}
      onSort={toggleSort}
      align={align}
    />
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>Complete Products Sales Report</CardTitle>
        <CardDescription>
          Every product line item sold, one row per line. Debt-financed products appear on the date
          their tab was fully paid off, not the original sale date. Click a column to sort.
          {sortedAll.length > DISPLAY_CAP &&
            ` Showing the first ${DISPLAY_CAP.toLocaleString()} of ${sortedAll.length.toLocaleString()} — use Export CSV for the full list.`}
        </CardDescription>
      </CardHeader>
      <div className="relative mb-3">
        <Search
          className="icon-4 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted-foreground)]"
          aria-hidden="true"
        />
        <input
          type="text"
          placeholder="Search by date, receipt #, or product…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className={cn('input pl-9', FOCUS_RING)}
        />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left text-[var(--muted-foreground)]">
              {th('Date', 'date')}
              {th('Receipt #', 'receiptNumber')}
              {th('Product', 'productName')}
              {th('Qty', 'quantity', 'right')}
              {th('Supplier Cost', 'supplierCostCents', 'right')}
              {th('Retail Cost', 'retailCostCents', 'right')}
              {th('Discount', 'discountCents', 'right')}
              {th('HST', 'hstCents', 'right')}
              {th('Total Price', 'totalPriceCents', 'right')}
              {th('Profit', 'profitCents', 'right')}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row, i) => (
              <tr
                key={`${row.receiptNumber}-${row.productName}-${i}`}
                className="border-b border-[var(--border)]/50 hover:bg-[var(--muted)]/30"
              >
                <td className="py-3 pr-3 font-medium">{row.date}</td>
                <td className="py-3 pr-3">{row.receiptNumber}</td>
                <td className="py-3 pr-3">{row.productName}</td>
                <td className="py-3 pr-3 text-right tabular-nums">{row.quantity}</td>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {formatCurrency(row.supplierCostCents)}
                </td>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {formatCurrency(row.retailCostCents)}
                </td>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {row.discountCents !== 0 ? formatCurrency(row.discountCents) : '—'}
                </td>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {formatCurrency(row.hstCents)}
                </td>
                <td className="py-3 pr-3 text-right font-semibold tabular-nums">
                  {formatCurrency(row.totalPriceCents)}
                </td>
                <td className="py-3 text-right tabular-nums">{formatCurrency(row.profitCents)}</td>
              </tr>
            ))}
            {sorted.length === 0 && (
              <tr>
                <td colSpan={10} className="py-6 text-center text-[var(--muted-foreground)]">
                  {search.trim()
                    ? 'No product sales match your search.'
                    : 'No product sales in this period.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function TenderTable({ rows }: { rows: TenderBreakdownRow[] }): React.JSX.Element {
  const filtered = rows.filter((r) => r.amountCents !== 0 || r.tender === 'Cash')
  const { sorted, sortKey, sortDir, toggleSort } = useSort(filtered, 'amountCents', 'desc')
  const th = (label: string, key: keyof TenderBreakdownRow, align: 'left' | 'right' = 'left') => (
    <SortableTh
      label={label}
      sortKeyName={key}
      active={sortKey === key}
      dir={sortDir}
      onSort={toggleSort}
      align={align}
    />
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sales by Tender</CardTitle>
        <CardDescription>Revenue split across payment methods.</CardDescription>
      </CardHeader>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left text-[var(--muted-foreground)]">
              {th('Tender', 'tender')}
              {th('Amount', 'amountCents', 'right')}
              {th('%', 'percent', 'right')}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => (
              <tr
                key={row.tender}
                className="border-b border-[var(--border)]/50 hover:bg-[var(--muted)]/30"
              >
                <td className="py-3 pr-3 font-medium">{row.tender}</td>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {formatCurrency(row.amountCents)}
                </td>
                <td className="py-3 text-right tabular-nums">{formatPercent(row.percent)}</td>
              </tr>
            ))}
            {sorted.length === 0 && (
              <tr>
                <td colSpan={3} className="py-6 text-center text-[var(--muted-foreground)]">
                  No sales in this period.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function TopItemsTable({ rows }: { rows: TopItemRow[] }): React.JSX.Element {
  const { sorted, sortKey, sortDir, toggleSort } = useSort(rows, 'revenueCents', 'desc')
  const th = (label: string, key: keyof TopItemRow, align: 'left' | 'right' = 'left') => (
    <SortableTh
      label={label}
      sortKeyName={key}
      active={sortKey === key}
      dir={sortDir}
      onSort={toggleSort}
      align={align}
    />
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>Top Items</CardTitle>
        <CardDescription>Click a column to sort. Defaults to revenue, descending.</CardDescription>
      </CardHeader>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left text-[var(--muted-foreground)]">
              {th('Item', 'name')}
              {th('Category', 'category')}
              {th('Qty', 'quantity', 'right')}
              {th('Revenue', 'revenueCents', 'right')}
              {th('Margin%', 'marginPercent', 'right')}
            </tr>
          </thead>
          <tbody>
            {sorted.map((item) => (
              <tr
                key={item.productId}
                className="border-b border-[var(--border)]/50 hover:bg-[var(--muted)]/30"
              >
                <td className="py-3 pr-3 font-medium">{item.name}</td>
                <td className="py-3 pr-3 text-[var(--muted-foreground)]">{item.category ?? '—'}</td>
                <td className="py-3 pr-3 text-right tabular-nums">{item.quantity}</td>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {formatCurrency(item.revenueCents)}
                </td>
                <td className="py-3 text-right tabular-nums">
                  {formatPercent(item.marginPercent)}
                </td>
              </tr>
            ))}
            {sorted.length === 0 && (
              <tr>
                <td colSpan={5} className="py-6 text-center text-[var(--muted-foreground)]">
                  No sales in this period.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function SlowItemsTable({ rows }: { rows: SlowItemRow[] }): React.JSX.Element {
  const capped = rows.slice(0, 50)
  const { sorted, sortKey, sortDir, toggleSort } = useSort(capped, 'quantitySold', 'asc')
  const th = (label: string, key: keyof SlowItemRow, align: 'left' | 'right' = 'left') => (
    <SortableTh
      label={label}
      sortKeyName={key}
      active={sortKey === key}
      dir={sortDir}
      onSort={toggleSort}
      align={align}
    />
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>Slow Items</CardTitle>
        <CardDescription>Items with zero or near-zero sales in the period.</CardDescription>
      </CardHeader>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left text-[var(--muted-foreground)]">
              {th('Item', 'name')}
              {th('Category', 'category')}
              {th('Qty Sold', 'quantitySold', 'right')}
              {th('On Hand', 'currentOnHand', 'right')}
            </tr>
          </thead>
          <tbody>
            {sorted.map((item) => (
              <tr
                key={item.productId}
                className="border-b border-[var(--border)]/50 hover:bg-[var(--muted)]/30"
              >
                <td className="py-3 pr-3 font-medium">{item.name}</td>
                <td className="py-3 pr-3 text-[var(--muted-foreground)]">{item.category ?? '—'}</td>
                <td className="py-3 pr-3 text-right tabular-nums">{item.quantitySold}</td>
                <td className="py-3 text-right tabular-nums">{item.currentOnHand}</td>
              </tr>
            ))}
            {sorted.length === 0 && (
              <tr>
                <td colSpan={4} className="py-6 text-center text-[var(--muted-foreground)]">
                  All items have sold in this period.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

// ---------------------------------------------------------------------------
// Inventory Reports page
// ---------------------------------------------------------------------------

function InventoryReportsPage(): React.JSX.Element {
  const [valuation, setValuation] = React.useState<InventoryValuation | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    window.api.reports
      .getInventoryValuation()
      .then((v) => {
        if (active) setValuation(v)
      })
      .catch((err: Error) => {
        if (active) setError(err.message || 'Failed to load inventory valuation.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Inventory Reports</h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Current inventory valuation by category.
          </p>
        </div>
        {valuation && (
          <button
            onClick={() => {
              const headers = ['Category', 'Items', 'Cost Value', 'Retail Value', 'Variance%']
              const rows = valuation.rows.map((r) => [
                r.category,
                String(r.itemCount),
                String(r.costValueCents),
                String(r.retailValueCents),
                formatPercent(r.variancePercent)
              ])
              rows.push([
                'TOTAL',
                String(valuation.totalItemCount),
                String(valuation.totalCostValueCents),
                String(valuation.totalRetailValueCents),
                formatPercent(valuation.totalVariancePercent)
              ])
              downloadCsv('inventory-valuation', headers, rows)
            }}
            className={cn(
              'min-h-11 rounded-[var(--radius)] bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]',
              FOCUS_RING
            )}
          >
            Export CSV
          </button>
        )}
      </div>

      {loading && <Alert variant="pending">Loading…</Alert>}
      {!loading && error && <Alert variant="error">{error}</Alert>}
      {!loading && !error && !valuation && (
        <EmptyState
          icon={PackageSearch}
          title="No inventory data yet"
          description="Valuation appears once products have cost and quantity data."
        />
      )}

      {!loading && valuation && <InventoryValuationTable valuation={valuation} />}
    </div>
  )
}

function InventoryValuationTable({
  valuation
}: {
  valuation: InventoryValuation
}): React.JSX.Element {
  const { sorted, sortKey, sortDir, toggleSort } = useSort(valuation.rows, 'category', 'asc')
  const th = (
    label: string,
    key: keyof InventoryValuation['rows'][number],
    align: 'left' | 'right' = 'left'
  ) => (
    <SortableTh
      label={label}
      sortKeyName={key}
      active={sortKey === key}
      dir={sortDir}
      onSort={toggleSort}
      align={align}
    />
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>Inventory Valuation</CardTitle>
        <CardDescription>
          At cost and retail, grouped by category. Click a column to sort.
        </CardDescription>
      </CardHeader>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left text-[var(--muted-foreground)]">
              {th('Category', 'category')}
              {th('Items', 'itemCount', 'right')}
              {th('Cost Value', 'costValueCents', 'right')}
              {th('Retail Value', 'retailValueCents', 'right')}
              {th('Variance%', 'variancePercent', 'right')}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => (
              <tr
                key={row.category}
                className="border-b border-[var(--border)]/50 hover:bg-[var(--muted)]/30"
              >
                <td className="py-3 pr-3 font-medium">{row.category}</td>
                <td className="py-3 pr-3 text-right tabular-nums">{row.itemCount}</td>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {formatCurrency(row.costValueCents)}
                </td>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {formatCurrency(row.retailValueCents)}
                </td>
                <td className="py-3 text-right tabular-nums">
                  {formatPercent(row.variancePercent)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-[var(--border)] font-semibold">
              <td className="py-3 pr-3">TOTAL</td>
              <td className="py-3 pr-3 text-right tabular-nums">{valuation.totalItemCount}</td>
              <td className="py-3 pr-3 text-right tabular-nums">
                {formatCurrency(valuation.totalCostValueCents)}
              </td>
              <td className="py-3 pr-3 text-right tabular-nums">
                {formatCurrency(valuation.totalRetailValueCents)}
              </td>
              <td className="py-3 text-right tabular-nums">
                {formatPercent(valuation.totalVariancePercent)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Card>
  )
}

// ---------------------------------------------------------------------------
// Cashier Reports page
// ---------------------------------------------------------------------------

function CashierReportsPage(): React.JSX.Element {
  const [fromDate, setFromDate] = React.useState(monthStartStr)
  const [toDate, setToDate] = React.useState(todayStr)
  const [cashiers, setCashiers] = React.useState<CashierTotalRow[]>([])
  const [noSales, setNoSales] = React.useState<NoSaleOpenRow[]>([])
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const loadData = React.useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await window.api.reports.getCashierTotals(fromDate, toDate)
      setCashiers(data)
      setNoSales(await window.api.drawer.noSaleReport(fromDate, toDate))
    } catch (err: any) {
      console.error(err)
      setError(err instanceof Error ? err.message : 'Failed to load cashier reports.')
    } finally {
      setLoading(false)
    }
  }, [fromDate, toDate])

  React.useEffect(() => {
    void loadData()
  }, [loadData])

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Cashier Reports</h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Reconciliation view: sales, discounts, voids per cashier.
          </p>
        </div>
        <button
          onClick={() => {
            const headers = [
              'Cashier',
              'Transactions',
              'Total Sales',
              'Avg Trans',
              'Discounts',
              'Voids',
              'Void Amt'
            ]
            const rows = cashiers.map((r) => [
              r.cashierName,
              String(r.transactionCount),
              String(r.totalSalesCents),
              String(r.avgTransactionCents),
              String(r.discountsCents),
              String(r.voidsCount),
              String(r.voidsCents)
            ])
            downloadCsv('cashier-totals', headers, rows)
          }}
          className={cn(
            'min-h-11 rounded-[var(--radius)] bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]',
            FOCUS_RING
          )}
        >
          Export CSV
        </button>
      </div>

      <DateRangePicker
        fromDate={fromDate}
        toDate={toDate}
        onChange={(f, t) => {
          setFromDate(f)
          setToDate(t)
        }}
        presets={[
          { label: 'Today', from: todayStr(), to: todayStr() },
          { label: 'This Month', from: monthStartStr(), to: todayStr() }
        ]}
      />

      {loading && <Alert variant="pending">Loading…</Alert>}
      {!loading && error && <Alert variant="error">{error}</Alert>}

      {!loading && <CashierTotalsTable rows={cashiers} />}
      {!loading && (
        <Card>
          <CardHeader>
            <CardTitle>Drawer opens</CardTitle>
            <CardDescription>
              Times the drawer was opened with no sale, per cashier, for this date range.
            </CardDescription>
          </CardHeader>
          {noSales.length === 0 ? (
            <p className="text-sm text-[var(--muted-foreground)]">No &quot;No sale&quot; opens.</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-left text-[var(--muted-foreground)]">
                  <th className="py-2 pr-3">Cashier</th>
                  <th className="py-2 pr-3 text-right">No-sale opens</th>
                  <th className="py-2 text-right">Last open</th>
                </tr>
              </thead>
              <tbody>
                {noSales.map((r) => (
                  <tr key={r.userId ?? 'unassigned'} className="border-b border-[var(--border)]/50">
                    <td className="py-2 pr-3 font-medium">{r.cashierName}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{r.opens}</td>
                    <td className="py-2 text-right">{new Date(r.lastOpenAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
    </div>
  )
}

function CashierTotalsTable({ rows }: { rows: CashierTotalRow[] }): React.JSX.Element {
  const { sorted, sortKey, sortDir, toggleSort } = useSort(rows, 'totalSalesCents', 'desc')
  const th = (label: string, key: keyof CashierTotalRow, align: 'left' | 'right' = 'left') => (
    <SortableTh
      label={label}
      sortKeyName={key}
      active={sortKey === key}
      dir={sortDir}
      onSort={toggleSort}
      align={align}
    />
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>Cashier Totals</CardTitle>
        <CardDescription>
          Per-cashier transaction summary for reconciliation. Click a column to sort.
        </CardDescription>
      </CardHeader>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left text-[var(--muted-foreground)]">
              {th('Cashier', 'cashierName')}
              {th('Transactions', 'transactionCount', 'right')}
              {th('Total Sales', 'totalSalesCents', 'right')}
              {th('Avg Trans', 'avgTransactionCents', 'right')}
              {th('Discounts', 'discountsCents', 'right')}
              {th('Voids', 'voidsCount', 'right')}
              {th('Void Amt', 'voidsCents', 'right')}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr
                key={r.userId ?? 'unassigned'}
                className="border-b border-[var(--border)]/50 hover:bg-[var(--muted)]/30"
              >
                <td className="py-3 pr-3 font-medium">{r.cashierName}</td>
                <td className="py-3 pr-3 text-right tabular-nums">{r.transactionCount}</td>
                <td className="py-3 pr-3 text-right tabular-nums font-semibold">
                  {formatCurrency(r.totalSalesCents)}
                </td>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {formatCurrency(r.avgTransactionCents)}
                </td>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {formatCurrency(r.discountsCents)}
                </td>
                <td className="py-3 pr-3 text-right tabular-nums">{r.voidsCount}</td>
                <td className="py-3 text-right tabular-nums">{formatCurrency(r.voidsCents)}</td>
              </tr>
            ))}
            {sorted.length === 0 && (
              <tr>
                <td colSpan={7} className="py-6 text-center text-[var(--muted-foreground)]">
                  No data in this period.
                </td>
              </tr>
            )}
          </tbody>
          {sorted.length > 0 && (
            <tfoot>
              <tr className="border-t-2 border-[var(--border)] font-semibold">
                <td className="py-3 pr-3">TOTAL</td>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {rows.reduce((s, r) => s + r.transactionCount, 0)}
                </td>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {formatCurrency(rows.reduce((s, r) => s + r.totalSalesCents, 0))}
                </td>
                <td className="py-3 pr-3 text-right tabular-nums">—</td>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {formatCurrency(rows.reduce((s, r) => s + r.discountsCents, 0))}
                </td>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {rows.reduce((s, r) => s + r.voidsCount, 0)}
                </td>
                <td className="py-3 text-right tabular-nums">
                  {formatCurrency(rows.reduce((s, r) => s + r.voidsCents, 0))}
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </Card>
  )
}

// ---------------------------------------------------------------------------
// Customer Reports page
// ---------------------------------------------------------------------------

function DebtWarningBanner({
  report
}: {
  report: CustomerDebtReport | null
}): React.JSX.Element | null {
  if (!report || report.warnings.length === 0) return null
  const VISIBLE_CAP = 5
  const visible = report.warnings.slice(0, VISIBLE_CAP)
  const overflow = report.warnings.length - visible.length

  return (
    <div className="space-y-2">
      {visible.map((row) => (
        <Alert key={row.customerId} variant="warning">
          <span className="font-semibold">{row.customerName}</span> owes{' '}
          <span className="font-semibold">{formatCurrency(row.balanceOwedCents)}</span> — unpaid for{' '}
          {row.daysOverdue} day{row.daysOverdue === 1 ? '' : 's'} (threshold: {report.thresholdDays}{' '}
          days)
        </Alert>
      ))}
      {overflow > 0 && (
        <Alert variant="warning">
          +{overflow} more customer{overflow === 1 ? '' : 's'} overdue
        </Alert>
      )}
    </div>
  )
}

function CustomerActivityTable({ rows }: { rows: CustomerActivityRow[] }): React.JSX.Element {
  const { sorted, sortKey, sortDir, toggleSort } = useSort(rows, 'transactionCount', 'desc')
  const th = (label: string, key: keyof CustomerActivityRow, align: 'left' | 'right' = 'left') => (
    <SortableTh
      label={label}
      sortKeyName={key}
      active={sortKey === key}
      dir={sortDir}
      onSort={toggleSort}
      align={align}
    />
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>Most Active Customers</CardTitle>
        <CardDescription>Ranked by transaction count in the selected date range.</CardDescription>
      </CardHeader>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left text-[var(--muted-foreground)]">
              {th('Customer', 'customerName')}
              {th('Transactions', 'transactionCount', 'right')}
              {th('Total Spent', 'totalSpentCents', 'right')}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => (
              <tr
                key={row.customerId}
                className="border-b border-[var(--border)]/50 hover:bg-[var(--muted)]/30"
              >
                <td className="py-3 pr-3 font-medium">{row.customerName}</td>
                <td className="py-3 pr-3 text-right tabular-nums">{row.transactionCount}</td>
                <td className="py-3 text-right tabular-nums">
                  {formatCurrency(row.totalSpentCents)}
                </td>
              </tr>
            ))}
            {sorted.length === 0 && (
              <tr>
                <td colSpan={3} className="py-6 text-center text-[var(--muted-foreground)]">
                  No customer transactions in this period.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function CustomerDebtTable({ rows }: { rows: CustomerDebtRow[] }): React.JSX.Element {
  const { sorted, sortKey, sortDir, toggleSort } = useSort(rows, 'balanceOwedCents', 'desc')
  const th = (label: string, key: keyof CustomerDebtRow, align: 'left' | 'right' = 'left') => (
    <SortableTh
      label={label}
      sortKeyName={key}
      active={sortKey === key}
      dir={sortDir}
      onSort={toggleSort}
      align={align}
    />
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>Customers Who Owe the Most</CardTitle>
        <CardDescription>
          Current outstanding tab balance, all-time. Click a column to sort.
        </CardDescription>
      </CardHeader>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[var(--border)] text-left text-[var(--muted-foreground)]">
              {th('Customer', 'customerName')}
              {th('Balance Owed', 'balanceOwedCents', 'right')}
              {th('Oldest Debt', 'oldestDebtDate', 'right')}
              {th('Days Overdue', 'daysOverdue', 'right')}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => (
              <tr
                key={row.customerId}
                className="border-b border-[var(--border)]/50 hover:bg-[var(--muted)]/30"
              >
                <td className="py-3 pr-3 font-medium">{row.customerName}</td>
                <td className="py-3 pr-3 text-right tabular-nums text-[var(--owed)]">
                  {formatCurrency(row.balanceOwedCents)}
                </td>
                <td className="py-3 pr-3 text-right tabular-nums">{row.oldestDebtDate}</td>
                <td className="py-3 text-right tabular-nums">{row.daysOverdue}</td>
              </tr>
            ))}
            {sorted.length === 0 && (
              <tr>
                <td colSpan={4} className="py-6 text-center text-[var(--muted-foreground)]">
                  No customers currently owe money.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function CustomerReportsPage(): React.JSX.Element {
  const [fromDate, setFromDate] = React.useState(thirtyDaysAgoStr)
  const [toDate, setToDate] = React.useState(todayStr)
  const [activity, setActivity] = React.useState<CustomerActivityRow[]>([])
  const [debtReport, setDebtReport] = React.useState<CustomerDebtReport | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [subTab, setSubTab] = React.useState<'active' | 'debt'>('active')

  // Debt balances are a current-balance snapshot, not date-ranged — loaded
  // once on mount, independent of the activity date-range picker.
  React.useEffect(() => {
    window.api.reports
      .getCustomerDebtReport()
      .then(setDebtReport)
      .catch((err: Error) => setError(err.message))
  }, [])

  const loadActivity = React.useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await window.api.reports.getCustomerActivity(fromDate, toDate, 25)
      setActivity(data)
    } catch (err: any) {
      console.error(err)
      setError(err instanceof Error ? err.message : 'Failed to load customer reports.')
    } finally {
      setLoading(false)
    }
  }, [fromDate, toDate])

  React.useEffect(() => {
    void loadActivity()
  }, [loadActivity])

  const presets = [
    { label: 'Today', from: todayStr(), to: todayStr() },
    { label: 'This Month', from: monthStartStr(), to: todayStr() },
    { label: 'Last 30 Days', from: thirtyDaysAgoStr(), to: todayStr() }
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Customer Reports</h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Activity and outstanding tab balances.
          </p>
        </div>
        <button
          onClick={() => {
            if (subTab === 'active') {
              downloadCsv(
                'customers-active',
                ['Customer', 'Transactions', 'Total Spent'],
                activity.map((r) => [
                  r.customerName,
                  String(r.transactionCount),
                  String(r.totalSpentCents)
                ])
              )
            } else {
              downloadCsv(
                'customers-debt',
                ['Customer', 'Balance Owed', 'Oldest Debt', 'Days Overdue'],
                (debtReport?.byBalance ?? []).map((r) => [
                  r.customerName,
                  String(r.balanceOwedCents),
                  r.oldestDebtDate,
                  String(r.daysOverdue)
                ])
              )
            }
          }}
          className={cn(
            'min-h-11 rounded-[var(--radius)] bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]',
            FOCUS_RING
          )}
        >
          Export CSV
        </button>
      </div>

      <DebtWarningBanner report={debtReport} />

      {error && <Alert variant="error">{error}</Alert>}

      <div className="flex flex-wrap gap-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-1">
        {(['active', 'debt'] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setSubTab(tab)}
            className={cn(
              'min-h-11 rounded-[var(--radius)] px-4 text-xs font-semibold',
              subTab === tab
                ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]',
              FOCUS_RING
            )}
          >
            {tab === 'active' ? 'Most Active' : 'Owe the Most'}
          </button>
        ))}
      </div>

      {subTab === 'active' && (
        <>
          <DateRangePicker
            fromDate={fromDate}
            toDate={toDate}
            onChange={(f, t) => {
              setFromDate(f)
              setToDate(t)
            }}
            presets={presets}
          />
          {loading && <Alert variant="pending">Loading…</Alert>}
          {!loading && <CustomerActivityTable rows={activity} />}
        </>
      )}

      {subTab === 'debt' && <CustomerDebtTable rows={debtReport?.byBalance ?? []} />}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Main ReportsScreen — sub-nav controller
// ---------------------------------------------------------------------------

export function ReportsScreen(): React.JSX.Element {
  const [activeTab, setActiveTab] = React.useState<ReportTab>('dashboard')

  return (
    <div className="space-y-6">
      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-1">
        {(['dashboard', 'sales', 'inventory', 'cashiers', 'customers'] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={cn(
              'min-h-11 rounded-[var(--radius)] px-4 text-sm font-semibold',
              activeTab === tab
                ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]',
              FOCUS_RING
            )}
          >
            {tab === 'dashboard'
              ? 'Dashboard'
              : tab === 'sales'
                ? 'Sales'
                : tab === 'inventory'
                  ? 'Inventory'
                  : tab === 'cashiers'
                    ? 'Cashiers'
                    : 'Customers'}
          </button>
        ))}
      </div>

      {activeTab === 'dashboard' && <DashboardPage />}
      {activeTab === 'sales' && <SalesReportsPage />}
      {activeTab === 'inventory' && <InventoryReportsPage />}
      {activeTab === 'cashiers' && <CashierReportsPage />}
      {activeTab === 'customers' && <CustomerReportsPage />}
    </div>
  )
}
