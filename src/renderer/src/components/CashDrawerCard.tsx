import * as React from 'react'
import { DRAWER_DRIVER_TIP, DRAWER_HELP_TIP, type DrawerConfig } from '@shared/drawer'
import { Card, CardDescription, CardHeader, CardTitle } from './ui/Card'
import { Alert } from './ui/Alert'
import { HelpLink } from './HelpLink'

const label = 'mb-1 block text-xs text-[var(--muted-foreground)]'

/** Settings, Hardware, Cash drawer. Changes save as soon as they are made. */
export function CashDrawerCard(): React.JSX.Element {
  const [config, setConfig] = React.useState<DrawerConfig | null>(null)
  const [result, setResult] = React.useState<{ ok: boolean; message: string } | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [testing, setTesting] = React.useState(false)
  // Saves are chained so the Test button always runs after the last change has been stored.
  const pending = React.useRef<Promise<unknown>>(Promise.resolve())

  React.useEffect(() => {
    void window.api.drawer.getConfig().then(setConfig)
  }, [])
  if (!config) return <Card>Loading…</Card>

  const save = async (patch: Partial<DrawerConfig>): Promise<void> => {
    setError(null)
    setConfig({ ...config, ...patch })
    try {
      const saving = pending.current.then(() => window.api.drawer.saveConfig(patch))
      pending.current = saving.catch(() => undefined)
      setConfig(await saving)
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
          : 'Could not save.'
      )
    }
  }

  const test = async (): Promise<void> => {
    setTesting(true)
    setResult(null)
    try {
      await pending.current
      setResult(await window.api.drawer.test())
    } finally {
      setTesting(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Cash Drawer</CardTitle>
        <CardDescription>{DRAWER_HELP_TIP}</CardDescription>
      </CardHeader>
      <div className="mt-4 space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label className={label}>Connected through</label>
            <select
              className="input"
              value={config.connection}
              onChange={(e) =>
                void save({ connection: e.target.value as DrawerConfig['connection'] })
              }
            >
              <option value="printer">Receipt printer</option>
              <option value="serial">Serial port (Windows)</option>
              <option value="none">Not connected</option>
            </select>
          </div>
          <div>
            <label className={label}>Open on</label>
            <select
              className="input"
              value={config.openOn}
              onChange={(e) => void save({ openOn: e.target.value as DrawerConfig['openOn'] })}
            >
              <option value="cash">Cash sales only</option>
              <option value="every">Every sale</option>
              <option value="never">Never</option>
            </select>
          </div>
          <div>
            <label className={label}>Command</label>
            <select
              className="input"
              value={config.command}
              onChange={(e) => void save({ command: e.target.value as DrawerConfig['command'] })}
            >
              <option value="escpos">ESC/POS (most printers)</option>
              <option value="star">Star (BEL)</option>
              <option value="custom">Custom hex</option>
            </select>
          </div>
          {config.command === 'escpos' && (
            <div>
              <label className={label}>Pin</label>
              <select
                className="input"
                value={config.pin}
                onChange={(e) => void save({ pin: Number(e.target.value) as 2 | 5 })}
              >
                <option value={2}>Pin 2 (usual)</option>
                <option value={5}>Pin 5</option>
              </select>
            </div>
          )}
          {config.command === 'custom' && (
            <div>
              <label className={label}>Hex bytes</label>
              <input
                className="input font-mono"
                defaultValue={config.customHex}
                placeholder="1B 70 00 19 FA"
                onBlur={(e) => void save({ customHex: e.target.value })}
              />
            </div>
          )}
          {config.connection === 'serial' && (
            <>
              <div>
                <label className={label}>Serial port</label>
                <input
                  className="input"
                  defaultValue={config.serialPort}
                  onBlur={(e) => void save({ serialPort: e.target.value.toUpperCase() })}
                />
              </div>
              <div>
                <label className={label}>Baud rate</label>
                <input
                  className="input"
                  type="number"
                  defaultValue={config.baudRate}
                  onBlur={(e) => void save({ baudRate: Number(e.target.value) })}
                />
              </div>
            </>
          )}
        </div>

        <details>
          <summary className="min-h-9 cursor-pointer text-sm font-medium">
            Advanced: pulse times
          </summary>
          <div className="mt-2 grid gap-4 md:grid-cols-2">
            <div>
              <label className={label}>On time (units of 2 ms, 0 to 255)</label>
              <input
                className="input"
                type="number"
                defaultValue={config.onTime}
                onBlur={(e) => void save({ onTime: Number(e.target.value) })}
              />
            </div>
            <div>
              <label className={label}>Off time (units of 2 ms, 0 to 255)</label>
              <input
                className="input"
                type="number"
                defaultValue={config.offTime}
                onBlur={(e) => void save({ offTime: Number(e.target.value) })}
              />
            </div>
          </div>
        </details>

        <button
          type="button"
          disabled={testing}
          onClick={() => void test()}
          className="min-h-14 w-full rounded-[var(--radius)] bg-[var(--primary)] px-6 text-base font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:opacity-50"
        >
          {testing ? 'Opening…' : 'Test: open drawer'}
        </button>
        {result && (
          <Alert variant={result.ok ? 'success' : 'error'}>
            {result.message}
            {result.ok
              ? ' If the drawer stayed shut, try pin 5, then check your printer driver.'
              : ''}{' '}
            {DRAWER_DRIVER_TIP}
          </Alert>
        )}
        {error && <Alert variant="error">{error}</Alert>}
        <HelpLink slug="hardware-setup">More help with the cash drawer</HelpLink>
      </div>
    </Card>
  )
}
