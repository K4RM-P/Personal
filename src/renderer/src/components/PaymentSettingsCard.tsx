import * as React from 'react'
import { CheckCircle2, Link2, Plug, ShieldCheck, Wifi, WifiOff, Save, Clock } from 'lucide-react'
import { Card, CardHeader, CardTitle, CardDescription } from './ui/Card'
import { Alert } from './ui/Alert'
import { PROVIDER_CATALOG, providerInfo, type ProviderInfo } from '@shared/paymentCatalog'
import type { TerminalConfigViewDTO } from '@shared/terminalTypes'

type ProviderValue = TerminalConfigViewDTO['provider']

const btn =
  'inline-flex min-h-11 items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--muted)] px-4 text-sm text-[var(--foreground)] disabled:opacity-50'
const btnPrimary =
  'inline-flex min-h-11 items-center gap-2 rounded-[var(--radius)] bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-foreground)] transition-colors duration-150 hover:bg-[var(--primary-hover)] disabled:opacity-50'

function Field(props: {
  label: string
  value: string
  onChange: (v: string) => void
  secret?: boolean
  isSet?: boolean
  help?: string
  placeholder?: string
}): React.JSX.Element {
  return (
    <div>
      <label className="mb-1 block text-xs text-[var(--muted-foreground)]">{props.label}</label>
      <input
        type={props.secret ? 'password' : 'text'}
        autoComplete="off"
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        placeholder={
          props.secret && props.isSet ? 'Stored securely. Leave blank to keep.' : props.placeholder
        }
        className="input"
      />
      {props.help && (
        <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">{props.help}</p>
      )}
    </div>
  )
}

export function PaymentSettingsCard({
  onTestResult
}: {
  /** Told whether each connection test worked, so the setup wizard can offer help. */
  onTestResult?: (ok: boolean) => void
} = {}): React.JSX.Element {
  const [cfg, setCfg] = React.useState<TerminalConfigViewDTO | null>(null)
  const [provider, setProvider] = React.useState<ProviderValue>('manual')
  const [environment, setEnvironment] = React.useState<'sandbox' | 'production'>('sandbox')
  const [values, setValues] = React.useState<Record<string, string>>({})
  const [wizard, setWizard] = React.useState<Record<string, string>>({})
  const [printCard, setPrintCard] = React.useState(false)
  const [busy, setBusy] = React.useState<string | null>(null)
  const [msg, setMsg] = React.useState<{
    kind: 'success' | 'error' | 'info' | 'warning'
    text: string
  } | null>(null)
  const [status, setStatus] = React.useState<{
    connected: boolean
    label?: string
    message?: string
  } | null>(null)
  const [locations, setLocations] = React.useState<{ id: string; name: string }[]>([])

  const load = React.useCallback(async () => {
    const c = await window.api.terminal.getConfig()
    setCfg(c)
    setProvider(c.provider)
    setEnvironment(c.environment)
    setValues(c.settings)
    setPrintCard(c.printCardOnReceipt)
  }, [])
  React.useEffect(() => {
    void load()
  }, [load])

  const info: ProviderInfo | undefined = provider === 'manual' ? undefined : providerInfo(provider)
  const set = (k: string) => (v: string) => setValues((s) => ({ ...s, [k]: v }))
  const setW = (k: string) => (v: string) => setWizard((s) => ({ ...s, [k]: v }))

  const buildSave = () => {
    const settings: Record<string, string> = {}
    const secrets: Record<string, string> = {}
    for (const f of info?.fields ?? []) {
      const v = values[f.key]
      if (v === undefined) continue
      if (f.secret) secrets[f.key] = v
      else settings[f.key] = v
    }
    return { provider, environment, settings, secrets, printCardOnReceipt: printCard }
  }

  const save = async (quiet = false): Promise<boolean> => {
    try {
      const c = await window.api.terminal.saveConfig(buildSave())
      setCfg(c)
      setValues(c.settings)
      if (!quiet) setMsg({ kind: 'success', text: 'Payment settings saved.' })
      return true
    } catch (e) {
      setMsg({ kind: 'error', text: (e as Error).message })
      return false
    }
  }

  const run = async (name: string, fn: () => Promise<void>): Promise<void> => {
    setBusy(name)
    setMsg(null)
    try {
      await fn()
    } catch (e) {
      setMsg({ kind: 'error', text: (e as Error).message })
    } finally {
      setBusy(null)
    }
  }

  const test = () =>
    run('test', async () => {
      let ok = false
      try {
        if (!(await save(true))) return
        const s = await window.api.terminal.test()
        setStatus(s)
        ok = s.connected
      } finally {
        onTestResult?.(ok)
      }
    })

  const pair = (extra: Record<string, string>) =>
    run('pair', async () => {
      if (!(await save(true))) return
      const r = await window.api.terminal.pair({ ...wizard, ...extra })
      setMsg({ kind: r.ok ? 'success' : 'info', text: r.message })
      const s = r.settings as Record<string, string> | undefined
      if (s?.deviceCodeId)
        setWizard((w) => ({ ...w, deviceCodeId: s.deviceCodeId, pairCode: s.pairCode ?? '' }))
      await load()
    })

  const oauthConnect = (p: 'square' | 'clover') =>
    run('oauth', async () => {
      if (!(await save(true))) return
      const r = await window.api.terminal.oauthConnect(p)
      setMsg({ kind: r.ok ? 'info' : 'error', text: r.message })
    })
  const oauthCheck = (p: 'square' | 'clover') =>
    run('oauthCheck', async () => {
      const r = await window.api.terminal.oauthCheck(p)
      const locs = (r.meta as { locations?: { id: string; name: string }[] } | undefined)?.locations
      if (locs) {
        setLocations(locs)
        if (locs[0] && !values.locationId) setValues((v) => ({ ...v, locationId: locs[0].id }))
      }
      setMsg({ kind: r.ok ? 'success' : 'warning', text: r.message })
      await load()
    })

  if (!cfg)
    return (
      <Card>
        <p className="text-sm text-[var(--muted-foreground)]">Loading payment settings...</p>
      </Card>
    )

  const caps = cfg.capabilities
  const capRows: [string, boolean][] = caps
    ? [
        ['Void', caps.supportsVoid],
        ['Partial refund', caps.supportsPartialRefund],
        ['Cancel from the POS', caps.supportsCancel],
        ['Terminal prints its own receipt', caps.printsOwnReceipt],
        ['Interac refunds need the card on the terminal', caps.cardPresentOnlyInteracRefund]
      ]
    : []

  return (
    <Card>
      <CardHeader>
        <CardTitle>Card payments</CardTitle>
        <CardDescription>
          One card terminal per register. Manual mode stays the default: the cashier keys the amount
          into a standalone terminal and confirms the result.
        </CardDescription>
      </CardHeader>

      <div className="mt-4 space-y-4">
        <div>
          <label className="mb-1 block text-xs text-[var(--muted-foreground)]">
            Terminal type for this register
          </label>
          <select
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value as ProviderValue)
              setStatus(null)
              setMsg(null)
            }}
            className="input"
          >
            {PROVIDER_CATALOG.filter(
              (p) => !p.comingSoon && (p.id !== 'simulator' || cfg.simulatorAllowed)
            ).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>

        {provider === 'manual' && (
          <p className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--muted)] px-3 py-2 text-xs text-[var(--muted-foreground)]">
            At checkout the cashier keys the total into your standalone terminal, then taps Approved
            or Declined. No setup needed.
          </p>
        )}

        {provider === 'simulator' && (
          <Alert variant="warning">
            SIMULATOR. Fake approvals for demos and training. No real payments are taken. This
            option does not exist in installed (production) builds.
          </Alert>
        )}

        {info && provider !== 'manual' && provider !== 'simulator' && (
          <>
            <div>
              <label className="mb-1 block text-xs text-[var(--muted-foreground)]">
                Environment
              </label>
              <select
                value={environment}
                onChange={(e) => setEnvironment(e.target.value as 'sandbox' | 'production')}
                className="input"
              >
                <option value="sandbox">Sandbox / Test</option>
                <option value="production">Production / Live</option>
              </select>
            </div>
            <p className="text-xs text-[var(--muted-foreground)]">
              Hardware: {info.hardware.join(', ')}. {info.integration}.
            </p>

            {info.fields.map((f) => (
              <Field
                key={f.key}
                label={f.label}
                value={values[f.key] ?? ''}
                onChange={set(f.key)}
                secret={f.secret}
                isSet={f.secret ? cfg.secretsSet.includes(f.key) : false}
                help={f.help}
                placeholder={f.placeholder}
              />
            ))}

            {/* ---- pairing wizard, per provider ---- */}
            <div className="rounded-[var(--radius)] border border-[var(--border)] p-3 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Link2 className="icon-4" /> Pair the terminal
              </div>

              {info.pairing === 'registration-code' && (
                <>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    On the reader, open the settings menu and show the registration code, then enter
                    it here with your pharmacy address (needed once, to create the Stripe location).
                  </p>
                  <Field
                    label="Registration code"
                    value={wizard.registrationCode ?? ''}
                    onChange={setW('registrationCode')}
                    placeholder="three words, or simulated-wpe for a test reader"
                  />
                  <Field
                    label="Reader label"
                    value={wizard.label ?? ''}
                    onChange={setW('label')}
                    placeholder="Front counter"
                  />
                  {!values.locationId && (
                    <>
                      <Field
                        label="Pharmacy name"
                        value={wizard.displayName ?? ''}
                        onChange={setW('displayName')}
                      />
                      <Field
                        label="Street address"
                        value={wizard.line1 ?? ''}
                        onChange={setW('line1')}
                      />
                      <Field label="City" value={wizard.city ?? ''} onChange={setW('city')} />
                      <Field
                        label="Postal code"
                        value={wizard.postalCode ?? ''}
                        onChange={setW('postalCode')}
                      />
                    </>
                  )}
                  <button className={btn} disabled={busy !== null} onClick={() => void pair({})}>
                    <Plug className="icon-4" /> Register reader
                  </button>
                </>
              )}

              {info.pairing === 'device-code' && (
                <>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Step 1: connect your Square account. Step 2: create a pairing code and type it
                    on the Square Terminal (Sign in, then Use a device code).
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      className={btn}
                      disabled={busy !== null}
                      onClick={() => void oauthConnect('square')}
                    >
                      <Link2 className="icon-4" /> Connect Square
                    </button>
                    <button
                      className={btn}
                      disabled={busy !== null}
                      onClick={() => void oauthCheck('square')}
                    >
                      <CheckCircle2 className="icon-4" /> Check connection
                    </button>
                    <span className="text-xs">
                      {cfg.oauthConnected
                        ? 'Square account connected'
                        : 'Square account not connected'}
                    </span>
                  </div>
                  {locations.length > 0 && (
                    <div>
                      <label className="mb-1 block text-xs text-[var(--muted-foreground)]">
                        Square location
                      </label>
                      <select
                        className="input"
                        value={values.locationId ?? ''}
                        onChange={(e) => set('locationId')(e.target.value)}
                      >
                        {locations.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      className={btn}
                      disabled={busy !== null || !values.locationId}
                      onClick={() =>
                        void pair({
                          step: 'create',
                          locationId: values.locationId ?? '',
                          name: 'Vantis register'
                        })
                      }
                    >
                      Create pairing code
                    </button>
                    <button
                      className={btn}
                      disabled={busy !== null || !wizard.deviceCodeId}
                      onClick={() =>
                        void pair({ step: 'check', deviceCodeId: wizard.deviceCodeId })
                      }
                    >
                      Check pairing
                    </button>
                  </div>
                  {wizard.pairCode && (
                    <p className="text-2xl font-mono tracking-widest" aria-live="polite">
                      {wizard.pairCode}
                    </p>
                  )}
                  {cfg.settings.deviceId && (
                    <p className="text-xs">Paired terminal: {cfg.settings.deviceId.slice(0, 12)}</p>
                  )}
                </>
              )}

              {info.pairing === 'api-mode' && (
                <>
                  <ol className="list-decimal pl-5 text-xs text-[var(--muted-foreground)] space-y-1">
                    <li>
                      In Helcim, turn on API mode for the account, then log in on the terminal.
                    </li>
                    <li>On the terminal, switch to pairing mode. It shows a 4 character code.</li>
                    <li>Enter the code above and the API token, then press Pair.</li>
                  </ol>
                  <button
                    className={btn}
                    disabled={busy !== null}
                    onClick={() => void pair({ deviceCode: values.deviceCode ?? '' })}
                  >
                    <Plug className="icon-4" /> Pair terminal
                  </button>
                </>
              )}

              {info.pairing === 'oauth-device' && (
                <>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Connect your Clover account, install and start Cloud Pay Display (or REST Pay
                    Display for a local connection) on the device, then enter its serial number
                    above.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      className={btn}
                      disabled={busy !== null}
                      onClick={() => void oauthConnect('clover')}
                    >
                      <Link2 className="icon-4" /> Connect Clover
                    </button>
                    <button
                      className={btn}
                      disabled={busy !== null}
                      onClick={() => void oauthCheck('clover')}
                    >
                      <CheckCircle2 className="icon-4" /> Check connection
                    </button>
                    <span className="text-xs">
                      {cfg.oauthConnected
                        ? 'Clover account connected'
                        : 'Clover account not connected'}
                    </span>
                  </div>
                  <button
                    className={btn}
                    disabled={busy !== null}
                    onClick={() =>
                      void pair({
                        deviceSerial: values.deviceSerial ?? '',
                        connection: values.connection ?? 'cloud',
                        localHost: values.localHost ?? ''
                      })
                    }
                  >
                    <Plug className="icon-4" /> Verify device
                  </button>
                </>
              )}

              {info.pairing === 'credentials' && (
                <>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Enter the store credentials from Moneris and the terminal ID, set the terminal
                    to Go Integrated in Cloud mode, then verify.
                  </p>
                  <button
                    className={btn}
                    disabled={busy !== null}
                    onClick={() =>
                      void pair({
                        storeId: values.storeId ?? '',
                        terminalId: values.terminalId ?? '',
                        istConfigCode: values.istConfigCode ?? '',
                        apiToken: values.apiToken ?? ''
                      })
                    }
                  >
                    <ShieldCheck className="icon-4" /> Verify credentials
                  </button>
                </>
              )}
            </div>
          </>
        )}

        {provider !== 'manual' && (
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={printCard}
              onChange={(e) => setPrintCard(e.target.checked)}
              className="size-5"
            />
            Also print card details on the POS receipt when the terminal prints its own
          </label>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button className={btnPrimary} disabled={busy !== null} onClick={() => void save()}>
            <Save className="icon-4" /> Save payment settings
          </button>
          {provider !== 'manual' && (
            <button className={btn} disabled={busy !== null} onClick={() => void test()}>
              <Plug className="icon-4" /> {busy === 'test' ? 'Testing...' : 'Test connection'}
            </button>
          )}
        </div>

        {status && (
          <div className="flex items-center gap-2 text-sm" role="status">
            {status.connected ? (
              <Wifi className="icon-4 text-[var(--success)]" />
            ) : (
              <WifiOff className="icon-4 text-[var(--error)]" />
            )}
            <span className="font-semibold">
              {status.connected ? 'Terminal online' : 'Terminal offline'}
            </span>
            <span className="text-[var(--muted-foreground)]">
              {[status.label, status.message].filter(Boolean).join('. ')}
            </span>
          </div>
        )}

        {msg && <Alert variant={msg.kind}>{msg.text}</Alert>}

        {caps && (
          <div className="rounded-[var(--radius)] border border-[var(--border)] p-3">
            <div className="mb-2 text-xs font-semibold">What this terminal can do</div>
            <ul className="grid gap-1 text-xs sm:grid-cols-2">
              {capRows.map(([label, on]) => (
                <li key={label} className="flex items-center gap-2">
                  {on ? (
                    <CheckCircle2 className="icon-4 text-[var(--success)]" />
                  ) : (
                    <WifiOff className="icon-4 text-[var(--muted-foreground)]" />
                  )}
                  {label}: {on ? 'yes' : 'no'}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <div className="mb-2 text-xs font-semibold">Coming soon</div>
          <div className="grid gap-2 sm:grid-cols-2">
            {PROVIDER_CATALOG.filter((p) => p.comingSoon).map((p) => (
              <div
                key={p.id}
                className="rounded-[var(--radius)] border border-dashed border-[var(--border)] p-3 text-xs"
              >
                <div className="flex items-center gap-2 font-semibold">
                  <Clock className="icon-4" /> {p.label}
                </div>
                <p className="mt-1 text-[var(--muted-foreground)]">
                  Coming soon, contact Vantis. Waiting on: {p.waitingOn}.
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Card>
  )
}
