/** Products, pricing, hardware and backups. */
import * as React from 'react'
import { formatCurrency } from '@shared/formatCurrency'
import { priceExamples, STARTER_PRICING_TIERS, type PricingMode } from '@shared/setup'
import type {
  ExternalDrive,
  PricingTier,
  PrinterConfig,
  SystemPrinterInfo
} from '@shared/types'
import { DRAWER_DRIVER_TIP } from '@shared/drawer'
import { useCurrentUser } from '../context/CurrentUserContext'
import { Alert } from '../components/ui/Alert'
import { BookCallLink } from '../components/BookCallLink'
import { Card } from '../components/ui/Card'
import { McKessonCatalogTab } from '../components/McKessonCatalogTab'
import { PaymentSettingsCard } from '../components/PaymentSettingsCard'
import { GoogleDriveBackupCard } from '../components/GoogleDriveBackupCard'
import { Field, StepFrame, errorText, secondaryButton, type StepNav } from './ui'

export function ProductsStep({ nav }: { nav: StepNav }): React.JSX.Element {
  const [count, setCount] = React.useState(0)
  React.useEffect(() => {
    const check = (): void => {
      window.api.catalog
        .getStatus()
        .then((s) => setCount(s.activeBatchId ? s.productCount : 0))
        .catch(() => undefined)
    }
    check()
    const timer = setInterval(check, 2000)
    return () => clearInterval(timer)
  }, [])

  return (
    <StepFrame nav={nav} title="Add your products" help="catalogue-file" nextDisabled={!count} skippable>
      <p>
        Import your McKesson WEBCAT catalogue file and every item is ready to scan. Where do I get
        this file? Use the link above. Kohl &amp; Frisch files can be used later to update costs,
        under Settings, Suppliers.
      </p>
      {count > 0 && <Alert variant="success">{count.toLocaleString()} catalogue items loaded.</Alert>}
      <McKessonCatalogTab />
    </StepFrame>
  )
}

const dollars = (cents: number): string => (cents / 100).toFixed(2)
const toCents = (text: string): number => Math.round((parseFloat(text) || 0) * 100)

export function PricingStep({ nav }: { nav: StepNav }): React.JSX.Element {
  const [mode, setMode] = React.useState<PricingMode>('tiers')
  const [tiers, setTiers] = React.useState<PricingTier[]>(STARTER_PRICING_TIERS)
  React.useEffect(() => {
    void window.api.pricingTier.getAll().then((saved) => saved.length && setTiers(saved))
  }, [])

  const update = (i: number, patch: Partial<PricingTier>): void =>
    setTiers((all) => all.map((t, j) => (i === j ? { ...t, ...patch } : t)))

  return (
    <StepFrame
      nav={nav}
      title="Set your prices"
      help="pricing-setup"
      skippable
      onNext={async () => {
        await window.api.setup.applyPricing({ mode, tiers })
      }}
    >
      <div className="grid gap-3 md:grid-cols-2">
        {(
          [
            ['tiers', 'Markup by cost range', 'Cheaper items get a higher markup.'],
            ['supplier', 'Supplier retail', "Sell at your supplier's suggested list price."]
          ] as const
        ).map(([id, label, text]) => (
          <button
            key={id}
            type="button"
            aria-pressed={mode === id}
            onClick={() => setMode(id)}
            className={`rounded-[var(--radius)] border-2 p-4 text-left ${mode === id ? 'border-[var(--primary)] bg-[var(--card)]' : 'border-[var(--border)]'}`}
          >
            <span className="block font-semibold">{label}</span>
            <span className="text-sm text-[var(--muted-foreground)]">{text}</span>
          </button>
        ))}
      </div>

      {mode === 'tiers' ? (
        <>
          <div className="space-y-2">
            {tiers.map((t, i) => (
              <div key={t.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span>Cost from $</span>
                <input
                  aria-label={`Range ${i + 1} from`}
                  type="number"
                  step="0.01"
                  className="input w-28"
                  defaultValue={dollars(t.minCostCents)}
                  onChange={(e) => update(i, { minCostCents: toCents(e.target.value) })}
                />
                <span>to $</span>
                <input
                  aria-label={`Range ${i + 1} to`}
                  type="number"
                  step="0.01"
                  placeholder="and up"
                  className="input w-28"
                  defaultValue={t.maxCostCents === null ? '' : dollars(t.maxCostCents)}
                  onChange={(e) =>
                    update(i, {
                      maxCostCents: e.target.value === '' ? null : toCents(e.target.value)
                    })
                  }
                />
                <span>add</span>
                <input
                  aria-label={`Range ${i + 1} markup percent`}
                  type="number"
                  className="input w-24"
                  defaultValue={t.markupPercent}
                  onChange={(e) => update(i, { markupPercent: parseFloat(e.target.value) || 0 })}
                />
                <span>%</span>
              </div>
            ))}
          </div>
          <Card>
            <p className="mb-2 font-semibold">Examples</p>
            {priceExamples(tiers).map((x) => (
              <p key={x.costCents} className="tabular-nums">
                Costs you {formatCurrency(x.costCents)}, sells for{' '}
                <strong>{formatCurrency(x.priceCents)}</strong>
              </p>
            ))}
          </Card>
          <p className="text-sm text-[var(--muted-foreground)]">
            You can add or remove ranges later under Products, Pricing tiers.
          </p>
        </>
      ) : (
        <Card>
          <p>
            Each catalogue item sells at the list price in your supplier file. For example, an item
            listed at {formatCurrency(1299)} sells for {formatCurrency(1299)}, whatever it costs you.
            You can switch to markups at any time.
          </p>
        </Card>
      )}
    </StepFrame>
  )
}

function HardwareCard({
  title,
  status,
  onSkip,
  children
}: {
  title: string
  status?: 'tested' | 'skipped'
  onSkip: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Card className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">
          {title}
          {status && (
            <span className="ml-2 text-sm font-normal text-[var(--muted-foreground)]">
              ({status})
            </span>
          )}
        </h2>
        <button type="button" className="min-h-9 text-sm underline" onClick={onSkip}>
          {status === 'skipped' ? 'Set up' : 'Skip'}
        </button>
      </div>
      {status !== 'skipped' && children}
    </Card>
  )
}

export function HardwareStep({ nav }: { nav: StepNav }): React.JSX.Element {
  const [status, setStatus] = React.useState<Record<string, 'tested' | 'skipped' | undefined>>({})
  const mark = (id: string): void => setStatus((s) => ({ ...s, [id]: 'tested' }))
  const toggleSkip = (id: string): void =>
    setStatus((s) => ({ ...s, [id]: s[id] === 'skipped' ? undefined : 'skipped' }))

  const [printers, setPrinters] = React.useState<SystemPrinterInfo[]>([])
  const [printer, setPrinter] = React.useState<PrinterConfig>({ type: 'PDF', port: 9100 })
  const [printMessage, setPrintMessage] = React.useState<string | null>(null)
  const [printFailed, setPrintFailed] = React.useState(false)
  const [scanFailed, setScanFailed] = React.useState(false)
  const [terminalFailed, setTerminalFailed] = React.useState(false)
  const [scan, setScan] = React.useState('')
  const [scanned, setScanned] = React.useState<string | null>(null)
  const [displays, setDisplays] = React.useState(1)
  const [displayMessage, setDisplayMessage] = React.useState<string | null>(null)

  React.useEffect(() => {
    void window.api.settings.getPrinter().then(setPrinter)
    void window.api.receipt.listPrinters().then(setPrinters).catch(() => undefined)
    void window.api.setup.displayCount().then(setDisplays).catch(() => undefined)
  }, [])

  const testPrint = async (): Promise<void> => {
    setPrintMessage('Printing…')
    setPrintFailed(false)
    try {
      await window.api.settings.savePrinter(printer)
      const r = await window.api.setup.testReceipt()
      setPrintMessage(r.message)
      if (r.success) mark('printer')
      else setPrintFailed(true)
    } catch (err) {
      setPrintFailed(true)
      setPrintMessage(errorText(err))
    }
  }

  const testDisplay = async (): Promise<void> => {
    try {
      const s = await window.api.customerDisplay.getSettings()
      await window.api.customerDisplay.saveSettings({
        enabled: true,
        slideDurationSeconds: s.slideDurationSeconds,
        eTransferEmail: s.eTransferEmail
      })
      setTimeout(() => {
        window.api.customerDisplay.push({
          mode: 'thank-you',
          pharmacyName: 'Second screen test'
        } as never)
        setDisplayMessage('A test message was sent. Look at the second screen.')
        mark('display')
      }, 2000)
    } catch (err) {
      setDisplayMessage(errorText(err))
    }
  }

  const [drawerBusy, setDrawerBusy] = React.useState(false)
  const [drawerMessage, setDrawerMessage] = React.useState<string | null>(null)
  const [drawerAsk, setDrawerAsk] = React.useState(false)
  const [drawerFailed, setDrawerFailed] = React.useState(false)
  const [pin5Tried, setPin5Tried] = React.useState(false)

  /** Tests with the printer chosen above. "Try pin 5" saves pin 5 only if the owner then confirms it. */
  const testDrawer = async (pin?: 2 | 5): Promise<void> => {
    setDrawerBusy(true)
    setDrawerAsk(false)
    setDrawerFailed(false)
    setDrawerMessage(null)
    try {
      await window.api.settings.savePrinter(printer)
      if (pin) {
        await window.api.drawer.saveConfig({ pin })
        setPin5Tried(true)
      }
      const r = await window.api.drawer.test()
      setDrawerMessage(r.message)
      if (r.ok) setDrawerAsk(true)
      else setDrawerFailed(true)
    } catch (err) {
      setDrawerMessage(errorText(err))
      setDrawerFailed(true)
    } finally {
      setDrawerBusy(false)
    }
  }

  const type = printer.type
  return (
    <StepFrame
      nav={nav}
      title="Check your hardware"
      help="hardware-setup"
      skippable
      onNext={() => {
        if (!Object.values(status).includes('tested')) {
          nav.skip()
          return false
        }
        return true
      }}
    >
      <HardwareCard title="Receipt printer" status={status.printer} onSkip={() => toggleSkip('printer')}>
        <label className="block text-sm font-medium">
          Printer
          <select
            className="input mt-1"
            value={type === 'SYSTEM' ? `system:${printer.deviceName ?? ''}` : type}
            onChange={(e) => {
              const v = e.target.value
              setPrinter((p) =>
                v.startsWith('system:')
                  ? { ...p, type: 'SYSTEM', deviceName: v.slice(7) }
                  : { ...p, type: v as PrinterConfig['type'] }
              )
            }}
          >
            <option value="PDF">No printer yet (save a PDF)</option>
            <option value="NETWORK">Network receipt printer</option>
            {type === 'SYSTEM' && !printer.deviceName && (
              <option value="system:">Default printer</option>
            )}
            {printers.map((p) => (
              <option key={p.name} value={`system:${p.name}`}>
                {p.displayName || p.name}
              </option>
            ))}
          </select>
        </label>
        {type === 'NETWORK' && (
          <Field
            label="Printer address (IP)"
            value={printer.ipAddress ?? ''}
            onChange={(e) => setPrinter((p) => ({ ...p, ipAddress: e.target.value }))}
            placeholder="192.168.1.50"
          />
        )}
        <button type="button" className={secondaryButton} onClick={() => void testPrint()}>
          Print a test receipt
        </button>
        {printMessage && <p className="text-sm">{printMessage}</p>}
        {printFailed && <BookCallLink />}
      </HardwareCard>

      <HardwareCard title="Barcode scanner" status={status.scanner} onSkip={() => toggleSkip('scanner')}>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (scan.trim().length < 4) {
              setScanFailed(true)
              setScan('')
              return
            }
            setScanFailed(false)
            setScanned(scan.trim())
            setScan('')
            mark('scanner')
          }}
        >
          <Field label="Scan any barcode now" value={scan} onChange={(e) => setScan(e.target.value)} />
        </form>
        {scanned && !scanFailed && (
          <Alert variant="success">Scanner works. Read: {scanned}</Alert>
        )}
        {scanFailed && (
          <div>
            <p className="text-sm">That did not read as a barcode. Try scanning again.</p>
            <BookCallLink />
          </div>
        )}
      </HardwareCard>

      <HardwareCard title="Cash drawer" status={status.drawer} onSkip={() => toggleSkip('drawer')}>
        <p className="text-sm">
          Most drawers plug into the back of the receipt printer. Make sure the drawer is plugged in,
          then press the button.
        </p>
        <button
          type="button"
          className={secondaryButton}
          onClick={() => void testDrawer()}
          disabled={drawerBusy}
        >
          {drawerBusy ? 'Opening…' : 'Open drawer'}
        </button>
        {drawerMessage && <p className="text-sm">{drawerMessage}</p>}
        {drawerAsk && (
          <div className="space-y-2">
            <p className="font-medium">Did the drawer open?</p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={secondaryButton}
                onClick={() => {
                  setDrawerAsk(false)
                  setDrawerMessage('Great, the drawer works.')
                  mark('drawer')
                }}
              >
                Yes
              </button>
              <button
                type="button"
                className={secondaryButton}
                onClick={() => {
                  setDrawerAsk(false)
                  setDrawerFailed(true)
                }}
              >
                No
              </button>
            </div>
          </div>
        )}
        {drawerFailed && (
          <div className="space-y-2 text-sm">
            {!pin5Tried && (
              <button
                type="button"
                className={secondaryButton}
                onClick={() => void testDrawer(5)}
              >
                Try pin 5
              </button>
            )}
            {pin5Tried && <p>{DRAWER_DRIVER_TIP}</p>}
            <p>You can also skip this for now and set it up later in Settings.</p>
            <BookCallLink />
          </div>
        )}
      </HardwareCard>

      <HardwareCard title="Payment terminal" status={status.terminal} onSkip={() => toggleSkip('terminal')}>
        <p className="text-sm">
          No connected terminal? Leave it on the manual option: you key the amount into your card
          machine and record the result.
        </p>
        <PaymentSettingsCard onTestResult={(ok) => setTerminalFailed(!ok)} />
        {terminalFailed && <BookCallLink />}
        <button type="button" className={secondaryButton} onClick={() => mark('terminal')}>
          My payment terminal is set
        </button>
      </HardwareCard>

      <HardwareCard title="Customer display" status={status.display} onSkip={() => toggleSkip('display')}>
        {displays > 1 ? (
          <button type="button" className={secondaryButton} onClick={() => void testDisplay()}>
            Test the second screen
          </button>
        ) : (
          <p className="text-sm">
            No second screen found. If you add one later, Vantis will use it (see Settings).
          </p>
        )}
        {displayMessage && <p className="text-sm">{displayMessage}</p>}
      </HardwareCard>
    </StepFrame>
  )
}

export function BackupStep({ nav }: { nav: StepNav }): React.JSX.Element {
  const { user } = useCurrentUser()
  const [drives, setDrives] = React.useState<ExternalDrive[]>([])
  const [target, setTarget] = React.useState<{ path: string; name: string } | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [result, setResult] = React.useState<{ ok: boolean; message: string } | null>(null)

  const loadDrives = (): void => {
    void window.api.backup.getExternalDrives().then(setDrives).catch(() => undefined)
  }
  React.useEffect(() => {
    loadDrives()
    void window.api.backup.getDrivePath().then((d) => {
      if (d?.drivePath) setTarget({ path: d.drivePath, name: d.driveName })
    })
  }, [])

  const backup = async (): Promise<void> => {
    if (!target || !user) return
    setBusy(true)
    setResult(null)
    try {
      await window.api.backup.saveDrivePath(target.path, target.name)
      const run = await window.api.backup.run(target.path, target.name, user.id)
      const check = await window.api.setup.verifyBackup(run.backupDir)
      setResult({
        ok: check.ok,
        message: check.ok ? `Backup saved and checked: ${run.backupDir}` : check.message
      })
    } catch (err) {
      setResult({ ok: false, message: errorText(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <StepFrame nav={nav} title="Back up your data" help="backups" nextDisabled={!result?.ok} skippable>
      <p>A USB drive kept away from the computer is the safest choice.</p>
      <div className="flex flex-wrap gap-2">
        {drives.map((d) => (
          <button
            key={d.path}
            type="button"
            className={secondaryButton}
            aria-pressed={target?.path === d.path}
            onClick={() => setTarget({ path: d.path, name: d.name })}
          >
            USB or drive: {d.name}
          </button>
        ))}
        <button type="button" className={secondaryButton} onClick={loadDrives}>
          Look for drives again
        </button>
        <button
          type="button"
          className={secondaryButton}
          onClick={() =>
            void window.api.backup.pickFolder().then((p) => {
              if (p) setTarget({ path: p, name: p.split(/[\\/]/).filter(Boolean).pop() ?? p })
            })
          }
        >
          Choose a folder
        </button>
      </div>
      {target && <p className="text-sm">Backups will go to: {target.path}</p>}
      <button
        type="button"
        className={secondaryButton}
        disabled={!target || busy}
        onClick={() => void backup()}
      >
        {busy ? 'Backing up…' : 'Back up now and check it'}
      </button>
      {result && <Alert variant={result.ok ? 'success' : 'error'}>{result.message}</Alert>}
      <p className="text-sm text-[var(--muted-foreground)]">
        You can also send automatic copies to Google Drive:
      </p>
      <Card>
        <GoogleDriveBackupCard />
      </Card>
    </StepFrame>
  )
}
