import type {
  CashierTotalRow,
  CustomerActivityRow,
  CustomerDebtRow,
  DailySalesRow,
  InventoryValuation,
  SlowItemRow,
  TenderBreakdownRow,
  TopItemRow
} from './types'
import { centsToCsvDecimal as money } from './completeProductSalesCsv'

/** The Reports screen's CSV tables. Amounts are dollars ("50.00"), the same figures as on screen. */
export interface CsvTable {
  headers: string[]
  rows: string[][]
}

export function formatPercent(value: number): string {
  return `${value >= 0 ? '' : '-'}${Math.abs(value).toFixed(1)}%`
}

export const dailySalesCsv = (rows: DailySalesRow[]): CsvTable => ({
  headers: ['Date', 'Transactions', 'Gross', 'Returns', 'Net', 'Net before HST', 'Margin%'],
  rows: rows.map((r) => [
    r.date,
    String(r.transactionCount),
    money(r.grossCents),
    money(r.returnsCents),
    money(r.netCents),
    money(r.netBeforeHstCents),
    formatPercent(r.marginPercent)
  ])
})

export const tenderCsv = (rows: TenderBreakdownRow[]): CsvTable => ({
  headers: ['Tender', 'Amount', '%'],
  rows: rows.map((r) => [r.tender, money(r.amountCents), formatPercent(r.percent)])
})

export const topItemsCsv = (rows: TopItemRow[]): CsvTable => ({
  headers: ['Item', 'SKU', 'Qty', 'Revenue', 'Margin%'],
  rows: rows.map((r) => [
    r.name,
    r.sku,
    String(r.quantity),
    money(r.revenueCents),
    formatPercent(r.marginPercent)
  ])
})

export const slowItemsCsv = (rows: SlowItemRow[]): CsvTable => ({
  headers: ['Item', 'SKU', 'Qty Sold', 'On Hand'],
  rows: rows.map((r) => [r.name, r.sku, String(r.quantitySold), String(r.currentOnHand)])
})

export const cashierTotalsCsv = (rows: CashierTotalRow[]): CsvTable => ({
  headers: [
    'Cashier',
    'Transactions',
    'Total Sales',
    'Avg Trans',
    'Discounts',
    'Voids',
    'Void Amt'
  ],
  rows: rows.map((r) => [
    r.cashierName,
    String(r.transactionCount),
    money(r.totalSalesCents),
    money(r.avgTransactionCents),
    money(r.discountsCents),
    String(r.voidsCount),
    money(r.voidsCents)
  ])
})

export const customerActivityCsv = (rows: CustomerActivityRow[]): CsvTable => ({
  headers: ['Customer', 'Transactions', 'Total Spent'],
  rows: rows.map((r) => [r.customerName, String(r.transactionCount), money(r.totalSpentCents)])
})

export const customerDebtCsv = (rows: CustomerDebtRow[]): CsvTable => ({
  headers: ['Customer', 'Balance Owed', 'Oldest Debt', 'Days Overdue'],
  rows: rows.map((r) => [
    r.customerName,
    money(r.balanceOwedCents),
    r.oldestDebtDate,
    String(r.daysOverdue)
  ])
})

export const inventoryCsv = (valuation: InventoryValuation): CsvTable => ({
  headers: ['Category', 'Items', 'Cost Value', 'Retail Value', 'Variance%'],
  rows: [
    ...valuation.rows.map((r) => [
      r.category,
      String(r.itemCount),
      money(r.costValueCents),
      money(r.retailValueCents),
      formatPercent(r.variancePercent)
    ]),
    [
      'TOTAL',
      String(valuation.totalItemCount),
      money(valuation.totalCostValueCents),
      money(valuation.totalRetailValueCents),
      formatPercent(valuation.totalVariancePercent)
    ]
  ]
})
