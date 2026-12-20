import * as React from 'react'
import { Wand2 } from 'lucide-react'
import type { RuleFilterDTO, RuleProposalDTO, RuleRowDTO, SupplierDTO } from '@shared/orderingTypes'
import { CardDescription, CardHeader, CardTitle } from '../ui/Card'
import { Alert } from '../ui/Alert'
import { Btn, TD, TH, errText } from './ui'

function RuleRow({
  r,
  onSaved,
  onError
}: {
  r: RuleRowDTO
  onSaved: () => void
  onError: (e: string) => void
}): React.JSX.Element {
  const rule = r.reorderRule
  const [mode, setMode] = React.useState<'MINMAX' | 'AUTO'>(
    (rule?.mode as 'MINMAX' | 'AUTO') ?? 'MINMAX'
  )
  const [min, setMin] = React.useState(String(rule?.minQty ?? 0))
  const [max, setMax] = React.useState(String(rule?.maxQty ?? 0))
  const [on, setOn] = React.useState(rule?.enabled ?? true)
  const run = async (fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn()
      onSaved()
    } catch (e) {
      onError(errText(e))
    }
  }
  return (
    <tr className="border-t border-[var(--border)]">
      <td className={TD}>
        {r.name}
        <div className="text-xs text-[var(--muted-foreground)]">On hand {r.currentOnHand}</div>
      </td>
      <td className={TD}>
        <select
          className="input"
          aria-label={`Mode for ${r.name}`}
          value={mode}
          onChange={(e) => setMode(e.target.value as 'MINMAX' | 'AUTO')}
        >
          <option value="MINMAX">Min / max</option>
          <option value="AUTO">Auto (from sales)</option>
        </select>
      </td>
      <td className={TD}>
        <input
          className="input w-20 tabular-nums"
          inputMode="numeric"
          disabled={mode === 'AUTO'}
          aria-label={`Minimum for ${r.name}`}
          value={min}
          onChange={(e) => setMin(e.target.value.replace(/\D/g, ''))}
        />
      </td>
      <td className={TD}>
        <input
          className="input w-20 tabular-nums"
          inputMode="numeric"
          disabled={mode === 'AUTO'}
          aria-label={`Maximum for ${r.name}`}
          value={max}
          onChange={(e) => setMax(e.target.value.replace(/\D/g, ''))}
        />
      </td>
      <td className={TD}>
        <label className="flex min-h-11 items-center gap-1 text-xs">
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
          On
        </label>
      </td>
      <td className={TD}>
        <label
          className="flex min-h-11 items-center gap-1 text-xs"
          title="Controlled items are never suggested or auto-ordered"
        >
          <input
            type="checkbox"
            checked={r.isControlled}
            onChange={(e) =>
              void run(() =>
                window.api.ordering.setProductFlags(r.id, { isControlled: e.target.checked })
              )
            }
          />
          Controlled
        </label>
        <label
          className="flex min-h-11 items-center gap-1 text-xs"
          title="Allow Vantis to order this item even if it has a DIN"
        >
          <input
            type="checkbox"
            checked={r.dinOrderingAllowed}
            onChange={(e) =>
              void run(() =>
                window.api.ordering.setProductFlags(r.id, { dinOrderingAllowed: e.target.checked })
              )
            }
          />
          Allow DIN
        </label>
      </td>
      <td className={TD}>
        <div className="flex gap-1">
          <Btn
            onClick={() =>
              void run(() =>
                window.api.ordering.upsertRule({
                  productId: r.id,
                  mode,
                  minQty: Number(min) || 0,
                  maxQty: Number(max) || 0,
                  enabled: on
                })
              )
            }
          >
            Save
          </Btn>
          {rule && (
            <Btn onClick={() => void run(() => window.api.ordering.deleteRule(r.id))}>Clear</Btn>
          )}
        </div>
      </td>
    </tr>
  )
}

export function ReorderRulesCard(): React.JSX.Element {
  const [search, setSearch] = React.useState('')
  const [category, setCategory] = React.useState('')
  const [supplierId, setSupplierId] = React.useState('')
  const [suppliers, setSuppliers] = React.useState<SupplierDTO[]>([])
  const [rows, setRows] = React.useState<RuleRowDTO[]>([])
  const [msg, setMsg] = React.useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [bulk, setBulk] = React.useState({
    mode: 'MINMAX' as 'MINMAX' | 'AUTO',
    min: '2',
    max: '6'
  })
  const [proposals, setProposals] = React.useState<RuleProposalDTO[] | null>(null)
  const [overwrite, setOverwrite] = React.useState(false)

  const filter: RuleFilterDTO = {
    search: search || undefined,
    categoryCode: category || undefined,
    supplierId: supplierId ? Number(supplierId) : undefined
  }
  const load = React.useCallback(async () => {
    try {
      setRows(
        await window.api.ordering.listRules({
          search: search || undefined,
          categoryCode: category || undefined,
          supplierId: supplierId ? Number(supplierId) : undefined
        })
      )
    } catch (e) {
      setMsg({ kind: 'error', text: errText(e) })
    }
  }, [search, category, supplierId])
  React.useEffect(() => {
    const t = setTimeout(() => void load(), 250)
    return () => clearTimeout(t)
  }, [load])
  React.useEffect(() => {
    void window.api.ordering
      .suppliers()
      .then(setSuppliers)
      .catch(() => undefined)
  }, [])

  const hasFilter = !!(search || category || supplierId)

  return (
    <div className="space-y-4">
      <CardHeader>
        <CardTitle>Reorder rules</CardTitle>
        <CardDescription>
          Only items linked to a supplier appear. Min / max sets the reorder point and the level to
          order up to. Auto works both out from recent sales, lead time and safety stock.
        </CardDescription>
      </CardHeader>
      {msg && <Alert variant={msg.kind}>{msg.text}</Alert>}

      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs">
          <span className="mb-1 block text-[var(--muted-foreground)]">Search</span>
          <input
            className="input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Name, SKU or barcode"
          />
        </label>
        <label className="text-xs">
          <span className="mb-1 block text-[var(--muted-foreground)]">Category code</span>
          <input
            className="input"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            placeholder="OTC"
          />
        </label>
        <label className="text-xs">
          <span className="mb-1 block text-[var(--muted-foreground)]">Supplier</span>
          <select
            className="input"
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
          >
            <option value="">Any supplier</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="space-y-2 rounded-[var(--radius)] border border-[var(--border)] p-3">
        <p className="text-sm font-semibold">Bulk tools</p>
        <div className="flex flex-wrap items-end gap-2 text-xs">
          <select
            className="input"
            value={bulk.mode}
            onChange={(e) => setBulk({ ...bulk, mode: e.target.value as 'MINMAX' | 'AUTO' })}
            aria-label="Bulk mode"
          >
            <option value="MINMAX">Min / max</option>
            <option value="AUTO">Auto</option>
          </select>
          <input
            className="input w-20 tabular-nums"
            aria-label="Bulk minimum"
            disabled={bulk.mode === 'AUTO'}
            value={bulk.min}
            onChange={(e) => setBulk({ ...bulk, min: e.target.value.replace(/\D/g, '') })}
          />
          <input
            className="input w-20 tabular-nums"
            aria-label="Bulk maximum"
            disabled={bulk.mode === 'AUTO'}
            value={bulk.max}
            onChange={(e) => setBulk({ ...bulk, max: e.target.value.replace(/\D/g, '') })}
          />
          <Btn
            disabled={!hasFilter}
            onClick={async () => {
              if (!window.confirm(`Set this rule on all ${rows.length} items shown?`)) return
              try {
                const r = await window.api.ordering.bulkSetRules(filter, {
                  mode: bulk.mode,
                  minQty: Number(bulk.min) || 0,
                  maxQty: Number(bulk.max) || 0
                })
                setMsg({ kind: 'success', text: `Rule set on ${r.updated} items.` })
                await load()
              } catch (e) {
                setMsg({ kind: 'error', text: errText(e) })
              }
            }}
          >
            Apply to all shown
          </Btn>
          {!hasFilter && (
            <span className="text-[var(--muted-foreground)]">
              Pick a search, category or supplier first.
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Btn
            onClick={async () => {
              try {
                setProposals(await window.api.ordering.suggestRules({ days: 60, filter }))
              } catch (e) {
                setMsg({ kind: 'error', text: errText(e) })
              }
            }}
          >
            <Wand2 className="icon-4" aria-hidden="true" />
            Suggest rules from my last 60 days of sales
          </Btn>
          {proposals && (
            <>
              <span className="text-xs tabular-nums">
                {proposals.length} items sold; {proposals.filter((p) => !p.hasRule).length} have no
                rule yet.
              </span>
              <label className="flex min-h-11 items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={overwrite}
                  onChange={(e) => setOverwrite(e.target.checked)}
                />
                Also replace existing rules
              </label>
              <Btn
                variant="primary"
                onClick={async () => {
                  try {
                    await window.api.ordering.suggestRules({
                      days: 60,
                      filter,
                      apply: true,
                      overwrite
                    })
                    setMsg({ kind: 'success', text: 'Suggested rules applied.' })
                    setProposals(null)
                    await load()
                  } catch (e) {
                    setMsg({ kind: 'error', text: errText(e) })
                  }
                }}
              >
                Apply suggestions
              </Btn>
            </>
          )}
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-[var(--muted-foreground)]">
          No linked items match. Link items to a supplier first (Settings, Suppliers).
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr>
                <th className={TH}>Item</th>
                <th className={TH}>Rule</th>
                <th className={TH}>Min</th>
                <th className={TH}>Max</th>
                <th className={TH}>Active</th>
                <th className={TH}>Safety</th>
                <th className={TH} aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <RuleRow
                  key={`${r.id}-${r.reorderRule?.minQty}-${r.reorderRule?.maxQty}-${r.reorderRule?.mode}`}
                  r={r}
                  onSaved={() => void load()}
                  onError={(e) => setMsg({ kind: 'error', text: e })}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
