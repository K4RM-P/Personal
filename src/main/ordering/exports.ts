import { csvEscape } from '../../shared/ordering'
import { formatCurrency } from '../../shared/formatCurrency'
import type { PoForAdapter } from './adapters/types'

export { csvEscape }

/** Compact "item number x qty" list for typing/pasting into PharmaClik or K&F web ordering. */
export function formatQuickOrder(po: PoForAdapter): string {
  return po.lines.map((l) => `${l.supplierItemNumber}\t${l.qtyOrdered}`).join('\n')
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Printable PO as standalone HTML (rendered to PDF by the main process). No em dashes. */
export function poToHtml(
  po: PoForAdapter & { supplierName: string; accountNumber?: string },
  store: { name: string; address: string; phone: string }
): string {
  const rows = po.lines
    .map(
      (l) => `<tr><td>${esc(l.supplierItemNumber)}</td><td>${esc(l.upc ?? '')}</td>
<td>${esc(l.description)}${l.isControlled ? ' (CONTROLLED)' : ''}</td>
<td class="n">${l.qtyOrdered}</td><td class="n">${formatCurrency(l.unitCostCents)}</td>
<td class="n">${formatCurrency(l.unitCostCents * l.qtyOrdered)}</td></tr>`
    )
    .join('')
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body{font-family:Arial,sans-serif;font-size:12px;margin:24px;color:#111}
h1{font-size:20px;margin:0 0 4px} table{width:100%;border-collapse:collapse;margin-top:16px}
th,td{border-bottom:1px solid #ccc;padding:6px;text-align:left} .n{text-align:right;font-variant-numeric:tabular-nums}
</style></head><body>
<h1>Purchase Order ${esc(po.poNumber)}</h1>
<div>${esc(store.name)}<br>${esc(store.address)}<br>${esc(store.phone)}</div>
<p>Supplier: <b>${esc(po.supplierName)}</b>${po.accountNumber ? ` &nbsp; Account: ${esc(po.accountNumber)}` : ''}<br>
Date: ${po.createdAt.toLocaleDateString()}</p>
<table><thead><tr><th>Item #</th><th>UPC</th><th>Description</th><th class="n">Qty</th><th class="n">Unit cost</th><th class="n">Line total</th></tr></thead>
<tbody>${rows}</tbody></table>
<p class="n"><b>Total: ${formatCurrency(po.totalCents)}</b></p>
${po.notes ? `<p>Notes: ${esc(po.notes)}</p>` : ''}
</body></html>`
}
