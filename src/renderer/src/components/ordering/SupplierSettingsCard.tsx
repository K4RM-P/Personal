import * as React from 'react'
import { FileUp, Link2, ShieldAlert } from 'lucide-react'
import { formatCurrency } from '@shared/formatCurrency'
import type {
  CataloguePreviewDTO,
  FilePeekDTO,
  OrderingSettingsDTO,
  SupplierDTO,
  TabularMappingDTO
} from '@shared/orderingTypes'
import { CardDescription, CardHeader, CardTitle } from '../ui/Card'
import { Alert } from '../ui/Alert'
import { Switch } from '../ui/Switch'
import { ImportMappingWizard, type WizardField } from './ImportMappingWizard'
import { AdapterBadge, Btn, centsToDollars, dollarsToCents, errText } from './ui'

const CATALOGUE_FIELDS: WizardField[] = [
  { key: 'itemNumber', label: 'Item number', required: true },
  { key: 'description', label: 'Description' },
  { key: 'upc', label: 'UPC / barcode' },
  { key: 'cost', label: 'Cost', required: true },
  { key: 'retail', label: 'Supplier retail' },
  { key: 'packSize', label: 'Pack size' },
  { key: 'din', label: 'DIN' },
  { key: 'controlled', label: 'Controlled (yes/no)' }
]

function CatalogueImport({ supplier }: { supplier: SupplierDTO }): React.JSX.Element {
  const [peek, setPeek] = React.useState<FilePeekDTO | null>(null)
  const [initial, setInitial] = React.useState<TabularMappingDTO | null>(null)
  const [mapping, setMapping] = React.useState<TabularMappingDTO | null>(null)
  const [preview, setPreview] = React.useState<CataloguePreviewDTO | null>(null)
  const [msg, setMsg] = React.useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = React.useState(false)

  const choose = async (): Promise<void> => {
    try {
      const f = await window.api.ordering.pickFile(`Select the ${supplier.name} catalogue file`)
      if (!f) return
      setInitial(await window.api.ordering.getMapping('catalogue', supplier.id))
      setPeek(f)
      setPreview(null)
      setMsg(null)
    } catch (e) {
      setMsg({ kind: 'error', text: errText(e) })
    }
  }
  return (
    <div className="space-y-3 rounded-[var(--radius)] border border-[var(--border)] p-3">
      <p className="text-sm font-semibold">Import {supplier.name} catalogue</p>
      <p className="text-xs text-[var(--muted-foreground)]">
        Safe refresh: the file is staged and previewed first. Items missing from a new file are
        flagged, never deleted, and stay sellable. Hand-set costs and pinned prices are respected.
      </p>
      <Btn onClick={() => void choose()}>
        <FileUp className="icon-4" aria-hidden="true" />
        Choose catalogue file
      </Btn>
      {msg && <Alert variant={msg.kind}>{msg.text}</Alert>}
      {peek && (
        <>
          <ImportMappingWizard
            peek={peek}
            fields={CATALOGUE_FIELDS}
            initial={initial}
            onChange={setMapping}
          />
          <Btn
            variant="primary"
            busy={busy}
            onClick={async () => {
              if (!mapping) return
              setBusy(true)
              try {
                setPreview(
                  await window.api.ordering.previewCatalogue({
                    supplierId: supplier.id,
                    path: peek.path,
                    mapping,
                    remember: true
                  })
                )
                setMsg(null)
              } catch (e) {
                setMsg({ kind: 'error', text: errText(e) })
              } finally {
                setBusy(false)
              }
            }}
          >
            Preview import
          </Btn>
        </>
      )}
      {preview && (
        <div className="space-y-2 text-sm">
          <ul className="list-disc pl-5">
            <li className="tabular-nums">
              {preview.totalRows} rows read, {preview.rejectedRows} skipped
            </li>
            <li className="tabular-nums">
              {preview.priceChanged} linked items change cost, {preview.unchanged} unchanged
            </li>
            <li className="tabular-nums">
              {preview.missingFromFile} linked items are not in this file (will be flagged
              discontinued, kept sellable)
            </li>
            <li className="tabular-nums">
              {preview.linkable} products can be linked automatically by barcode
            </li>
          </ul>
          <div className="flex gap-2">
            <Btn
              variant="primary"
              busy={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  const r = await window.api.ordering.commitCatalogue(preview.batchId)
                  setMsg({
                    kind: 'success',
                    text: `Imported: ${r.costUpdated} cost updates, ${r.discontinued} flagged discontinued, ${r.linked} new links.`
                  })
                  setPreview(null)
                  setPeek(null)
                } catch (e) {
                  setMsg({ kind: 'error', text: errText(e) })
                } finally {
                  setBusy(false)
                }
              }}
            >
              Apply import
            </Btn>
            <Btn
              onClick={async () => {
                await window.api.ordering.discardCatalogue(preview.batchId)
                setPreview(null)
              }}
            >
              Discard
            </Btn>
          </div>
        </div>
      )}
    </div>
  )
}

function SupplierEditor({
  s,
  adapters,
  onSaved,
  setMsg
}: {
  s: SupplierDTO
  adapters: { key: string; label: string }[]
  onSaved: () => void
  setMsg: (m: { kind: 'success' | 'error'; text: string } | null) => void
}): React.JSX.Element {
  const st = s.settings as Record<string, string | undefined>
  const [method, setMethod] = React.useState(s.orderingMethod)
  const [lead, setLead] = React.useState(String(s.leadTimeDays))
  const [auto, setAuto] = React.useState(s.autoSendEnabled)
  const [maxOrder, setMaxOrder] = React.useState(centsToDollars(s.autoSendMaxOrderCents))
  const [maxQty, setMaxQty] = React.useState(String(s.autoSendMaxLineQty))
  const [cfg, setCfg] = React.useState<Record<string, string>>({
    protocol: st.protocol ?? 'SFTP',
    host: st.host ?? '',
    port: st.port ?? '',
    username: st.username ?? '',
    ordersDir: st.ordersDir ?? '',
    invoicesDir: st.invoicesDir ?? '',
    catalogueDir: st.catalogueDir ?? '',
    reference: st.reference ?? ''
  })
  const [sec, setSec] = React.useState<Record<string, string>>({})
  const [busy, setBusy] = React.useState(false)
  const [linkMsg, setLinkMsg] = React.useState<string | null>(null)
  const [showCat, setShowCat] = React.useState(false)

  const isKf = s.kind === 'KF' || method === 'kf-ftp'
  const canAuto = s.capabilities.canSend && s.capabilities.status === 'READY'

  const save = async (): Promise<void> => {
    const cents = dollarsToCents(maxOrder)
    if (cents == null)
      return setMsg({ kind: 'error', text: 'Enter the order limit as dollars, like 500.00' })
    setBusy(true)
    try {
      const secrets: Record<string, string> = {}
      for (const [k, v] of Object.entries(sec)) if (v !== '') secrets[k] = v
      await window.api.ordering.updateSupplier(s.id, {
        orderingMethod: method,
        leadTimeDays: Number(lead) || 0,
        autoSendEnabled: auto && canAuto,
        autoSendMaxOrderCents: cents,
        autoSendMaxLineQty: Number(maxQty) || 0,
        settings: cfg,
        secrets
      })
      setSec({})
      setMsg({ kind: 'success', text: `${s.name} saved.` })
      onSaved()
    } catch (e) {
      setMsg({ kind: 'error', text: errText(e) })
    } finally {
      setBusy(false)
    }
  }
  const field = (k: string, label: string, ph = ''): React.JSX.Element => (
    <label className="text-xs">
      <span className="mb-1 block text-[var(--muted-foreground)]">{label}</span>
      <input
        className="input"
        placeholder={ph}
        value={cfg[k] ?? ''}
        onChange={(e) => setCfg({ ...cfg, [k]: e.target.value })}
      />
    </label>
  )
  const secret = (
    k: 'accountNumber' | 'password' | 'licenceNumber',
    label: string
  ): React.JSX.Element => (
    <label className="text-xs">
      <span className="mb-1 block text-[var(--muted-foreground)]">
        {label} {s.secretsSet[k] ? '(saved, type to replace)' : ''}
      </span>
      <input
        className="input"
        type="password"
        autoComplete="off"
        placeholder={s.secretsSet[k] ? 'Saved securely' : ''}
        value={sec[k] ?? ''}
        onChange={(e) => setSec({ ...sec, [k]: e.target.value })}
      />
    </label>
  )

  return (
    <div className="space-y-3 rounded-[var(--radius)] border border-[var(--border)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-base font-semibold">{s.name}</h4>
        <AdapterBadge status={s.capabilities.status} />
      </div>
      <p className="text-xs text-[var(--muted-foreground)]">{s.capabilities.statusDetail}</p>
      {s.capabilities.warnings.map((w) => (
        <Alert key={w} variant="warning">
          {w}
        </Alert>
      ))}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs">
          <span className="mb-1 block text-[var(--muted-foreground)]">Ordering method</span>
          <select className="input" value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="MANUAL">Manual: export and place the order yourself</option>
            {adapters
              .filter((a) => a.key !== 'manual')
              .map((a) => (
                <option key={a.key} value={a.key}>
                  {a.label}
                </option>
              ))}
          </select>
        </label>
        <label className="text-xs">
          <span className="mb-1 block text-[var(--muted-foreground)]">Lead time (days)</span>
          <input
            className="input"
            inputMode="numeric"
            value={lead}
            onChange={(e) => setLead(e.target.value.replace(/\D/g, ''))}
          />
        </label>
        {secret('accountNumber', 'Account number')}
      </div>

      {method === 'mckesson-direct' && (
        <Alert variant="info">
          Requires McKesson integration approval. Ask McKesson&apos;s E-Commerce Services team using
          docs/ordering/mckesson-request.md. Nothing is sent until they approve and supply the
          specification.
          <div className="mt-2 max-w-sm">
            {field('reference', 'Your McKesson integration reference (optional)')}
          </div>
        </Alert>
      )}
      {method === 'mckesson-file' && (
        <Alert variant="info">
          Needs the PharmaClik order upload template or a sample file before Vantis can generate it.
          See docs/ordering/mckesson-request.md.
        </Alert>
      )}
      {isKf && (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-xs">
              <span className="mb-1 block text-[var(--muted-foreground)]">Protocol</span>
              <select
                className="input"
                value={cfg.protocol}
                onChange={(e) => setCfg({ ...cfg, protocol: e.target.value })}
              >
                <option value="SFTP">SFTP</option>
                <option value="FTPS">FTPS</option>
                <option value="FTP">FTP (not encrypted)</option>
              </select>
            </label>
            {field('host', 'Host from K&F')}
            {field('port', 'Port (optional)')}
            {field('username', 'Username')}
            {secret('password', 'Password')}
            {field('ordersDir', 'Orders directory')}
            {field('invoicesDir', 'Invoices directory')}
            {field('catalogueDir', 'Catalogue directory')}
            {secret('licenceNumber', 'Pharmacist licence number')}
          </div>
          <p className="text-xs text-[var(--muted-foreground)]">
            Ordering narcotics or controlled items from K&amp;F requires the pharmacist licence
            number. Use only what K&amp;F gave you. See docs/ordering/kf-request.md.
          </p>
        </div>
      )}

      <div className="space-y-2 rounded-[var(--radius)] bg-[var(--muted)] p-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold">Auto-send (off by default)</p>
            <p className="text-xs text-[var(--muted-foreground)]">
              {canAuto
                ? 'Suggested orders inside these limits are sent without approval. Anything bigger waits for a Manager. Controlled items are never auto-sent.'
                : 'Not available: this supplier cannot send electronically yet. Orders always wait for approval.'}
            </p>
          </div>
          <Switch
            checked={auto && canAuto}
            disabled={!canAuto}
            onCheckedChange={setAuto}
            aria-label="Auto-send"
          />
        </div>
        {auto && canAuto && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs">
              <span className="mb-1 block text-[var(--muted-foreground)]">
                Largest order to auto-send ($)
              </span>
              <input
                className="input tabular-nums"
                inputMode="decimal"
                value={maxOrder}
                onChange={(e) => setMaxOrder(e.target.value)}
              />
            </label>
            <label className="text-xs">
              <span className="mb-1 block text-[var(--muted-foreground)]">
                Largest quantity on one line
              </span>
              <input
                className="input tabular-nums"
                inputMode="numeric"
                value={maxQty}
                onChange={(e) => setMaxQty(e.target.value.replace(/\D/g, ''))}
              />
            </label>
          </div>
        )}
        {s.autoSendEnabled && (
          <p className="text-xs">
            Currently on: up to {formatCurrency(s.autoSendMaxOrderCents)} per order,{' '}
            {s.autoSendMaxLineQty} per line.
          </p>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <Btn variant="primary" busy={busy} onClick={() => void save()}>
          Save {s.name}
        </Btn>
        {s.kind === 'MCKESSON' && (
          <Btn
            onClick={async () => {
              try {
                const r = await window.api.ordering.linkFromWebcat(s.id)
                setLinkMsg(`Linked ${r.linked} catalogue items to McKesson.`)
              } catch (e) {
                setMsg({ kind: 'error', text: errText(e) })
              }
            }}
          >
            <Link2 className="icon-4" aria-hidden="true" />
            Link items from WEBCAT catalogue
          </Btn>
        )}
        <Btn onClick={() => setShowCat((v) => !v)}>
          <FileUp className="icon-4" aria-hidden="true" />
          Import supplier catalogue
        </Btn>
      </div>
      {linkMsg && <p className="text-xs text-[var(--success)]">{linkMsg}</p>}
      {showCat && <CatalogueImport supplier={s} />}
    </div>
  )
}

export function SupplierSettingsCard(): React.JSX.Element {
  const [suppliers, setSuppliers] = React.useState<SupplierDTO[] | null>(null)
  const [adapters, setAdapters] = React.useState<{ key: string; label: string }[]>([])
  const [settings, setSettings] = React.useState<OrderingSettingsDTO | null>(null)
  const [msg, setMsg] = React.useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const [newName, setNewName] = React.useState('')

  const load = React.useCallback(async () => {
    try {
      const [s, a, g] = await Promise.all([
        window.api.ordering.suppliers(),
        window.api.ordering.adapters(),
        window.api.ordering.getSettings()
      ])
      setSuppliers(s)
      setAdapters(a)
      setSettings(g)
    } catch (e) {
      setMsg({ kind: 'error', text: errText(e) })
    }
  }, [])
  React.useEffect(() => {
    void load()
  }, [load])

  const saveGlobal = async (patch: Partial<OrderingSettingsDTO>): Promise<void> => {
    try {
      await window.api.ordering.saveSettings(patch)
      setSettings((g) => (g ? { ...g, ...patch } : g))
      setMsg({ kind: 'success', text: 'Ordering settings saved.' })
    } catch (e) {
      setMsg({ kind: 'error', text: errText(e) })
    }
  }

  return (
    <div className="space-y-4">
      <CardHeader>
        <CardTitle>Suppliers and ordering</CardTitle>
        <CardDescription>
          McKesson, Kohl &amp; Frisch and other suppliers. Nothing is ever sent to a supplier
          without a Manager approving it, unless you switch on auto-send for that supplier.
        </CardDescription>
      </CardHeader>
      {msg && <Alert variant={msg.kind}>{msg.text}</Alert>}

      {settings && (
        <div className="space-y-3 rounded-[var(--radius)] border border-[var(--border)] p-4">
          <h4 className="text-base font-semibold">Suggestions</h4>
          <div className="grid gap-3 sm:grid-cols-4">
            {(
              [
                ['velocityWindowDays', 'Sales window (days)'],
                ['safetyDays', 'Safety stock (days)'],
                ['cycleDays', 'Days of sales per order']
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="text-xs">
                <span className="mb-1 block text-[var(--muted-foreground)]">{label}</span>
                <input
                  className="input tabular-nums"
                  inputMode="numeric"
                  defaultValue={settings[k]}
                  onBlur={(e) => {
                    const v = Number(e.target.value)
                    if (v !== settings[k]) void saveGlobal({ [k]: v })
                  }}
                />
              </label>
            ))}
            <label className="text-xs">
              <span className="mb-1 block text-[var(--muted-foreground)]">
                Daily suggestions at
              </span>
              <input
                className="input tabular-nums"
                defaultValue={settings.suggestTime}
                placeholder="21:30"
                onBlur={(e) =>
                  e.target.value !== settings.suggestTime &&
                  void saveGlobal({ suggestTime: e.target.value })
                }
              />
            </label>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm">
              Choose the cheapest supplier when an item has more than one (otherwise the preferred
              one)
            </span>
            <Switch
              checked={settings.cheapestSupplier}
              onCheckedChange={(v) => void saveGlobal({ cheapestSupplier: v })}
              aria-label="Cheapest supplier"
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div>
              <span className="text-sm">Track stock on hand from sales</span>
              <p className="text-xs text-[var(--muted-foreground)]">
                Needed for accurate reorder points. Sales reduce stock, voids put it back, and
                received orders add to it. Enter your starting counts before turning this on.
              </p>
            </div>
            <Switch
              checked={settings.trackStockOnSale}
              onCheckedChange={(v) => void saveGlobal({ trackStockOnSale: v })}
              aria-label="Track stock from sales"
            />
          </div>
          <Btn
            onClick={async () => {
              try {
                const r = await window.api.ordering.runSuggestionsNow()
                setMsg({ kind: 'success', text: r.notice || 'No new draft orders were needed.' })
              } catch (e) {
                setMsg({ kind: 'error', text: errText(e) })
              }
            }}
          >
            Build suggested drafts now
          </Btn>
        </div>
      )}

      <p className="flex items-start gap-2 text-xs text-[var(--muted-foreground)]">
        <ShieldAlert className="icon-4 mt-0.5 shrink-0" aria-hidden="true" />
        Controlled items and any item with a DIN are never suggested or auto-ordered unless you
        allow that item. Account numbers, passwords and licence numbers are stored encrypted on this
        computer.
      </p>

      {!suppliers ? (
        <Alert variant="pending">Loading suppliers...</Alert>
      ) : (
        suppliers.map((s) => (
          <SupplierEditor
            key={`${s.id}-${s.orderingMethod}-${s.autoSendEnabled}`}
            s={s}
            adapters={adapters}
            onSaved={() => void load()}
            setMsg={setMsg}
          />
        ))
      )}

      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs">
          <span className="mb-1 block text-[var(--muted-foreground)]">
            Add another supplier (ordered manually)
          </span>
          <input
            className="input"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Supplier name"
          />
        </label>
        <Btn
          disabled={!newName.trim()}
          onClick={async () => {
            try {
              await window.api.ordering.createSupplier(newName)
              setNewName('')
              await load()
            } catch (e) {
              setMsg({ kind: 'error', text: errText(e) })
            }
          }}
        >
          Add supplier
        </Btn>
      </div>
    </div>
  )
}
