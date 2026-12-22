/** Welcome, license key, pharmacy details and owner login. */
import * as React from 'react'
import type { AuthUser, LicenseStatusDto, StoreInfo } from '@shared/types'
import { formatLicenseKeyTyping, isCompleteLicenseKey } from '@shared/setup'
import { useCurrentUser } from '../context/CurrentUserContext'
import { Alert } from '../components/ui/Alert'
import { BookCallLink } from '../components/BookCallLink'
import { openExternal } from '../components/HelpLink'
import { Field, StepFrame, errorText, secondaryButton, type StepNav } from './ui'

export function WelcomeStep({ nav }: { nav: StepNav }): React.JSX.Element {
  return (
    <StepFrame nav={nav} title="Welcome to Vantis" help="getting-started" nextLabel="Get started">
      <p className="text-base">
        We will set up your register together. It takes about 20 minutes, and you can close the app
        at any point and carry on later.
      </p>
      <ul className="list-disc space-y-1 pl-6 text-base">
        <li>Enter your license key</li>
        <li>Add your pharmacy details and owner login</li>
        <li>Bring in your products and set your prices</li>
        <li>Check your printer, scanner and other hardware</li>
        <li>Set up backups, and bring your customers if you like</li>
      </ul>
      <p className="text-base">
        Have your license key and an internet connection ready. Your supplier catalogue file helps,
        but you can add it later.
      </p>
      <BookCallLink />
    </StepFrame>
  )
}

export function LicenseStep({ nav }: { nav: StepNav }): React.JSX.Element {
  const [key, setKey] = React.useState('')
  const [status, setStatus] = React.useState<LicenseStatusDto | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  React.useEffect(() => {
    window.api.license
      .getStatus()
      .then(setStatus)
      .catch(() => undefined)
  }, [])
  const activated = !!status?.hasKey

  const activate = async (): Promise<boolean> => {
    if (activated && !key) return true
    setError(null)
    try {
      const res = await window.api.license.activate(key)
      if (res.ok) return true
      setError(res.error ?? 'Activation failed.')
    } catch (err) {
      setError(errorText(err))
    }
    return false
  }

  return (
    <StepFrame
      nav={nav}
      title="Enter your license key"
      help="license-key"
      onNext={activate}
      nextLabel={activated && !key ? 'Next' : 'Activate'}
      nextDisabled={!activated && !isCompleteLicenseKey(key)}
    >
      {activated && (
        <Alert variant="success">
          This computer is activated (key ending {status?.keyLast4}).
        </Alert>
      )}
      <Field
        label={activated ? 'Use a different key (optional)' : 'License key'}
        value={key}
        onChange={(e) => setKey(formatLicenseKeyTyping(e.target.value))}
        placeholder="VNTS-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"
        autoFocus
        autoComplete="off"
        spellCheck={false}
        hint="Paste it from your portal. Activating needs the internet once."
      />
      {error && <Alert variant="error">{error}</Alert>}
      <button
        type="button"
        className={secondaryButton}
        onClick={() => status && openExternal(`${status.portalUrl}/get-started`)}
      >
        Get my key from the portal
      </button>
    </StepFrame>
  )
}

/** Built-in placeholder text that should not be offered as the pharmacy's own details. */
const PLACEHOLDERS = [
  'VantisPOS Rx Pharmacy',
  '123 Health Ave, Suite 100, Cityville',
  '(555) 019-2831'
]

export function PharmacyStep({ nav }: { nav: StepNav }): React.JSX.Element {
  const [info, setInfo] = React.useState<StoreInfo>({ name: '', address: '', phone: '' })
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    void window.api.settings.getStore().then((s) => {
      const clean = (v: string): string => (PLACEHOLDERS.includes(v) ? '' : v)
      setInfo({ ...s, name: clean(s.name), address: clean(s.address), phone: clean(s.phone) })
    })
  }, [])

  const set =
    (key: keyof StoreInfo) =>
    (e: React.ChangeEvent<HTMLInputElement>): void =>
      setInfo((s) => ({ ...s, [key]: e.target.value }))

  const logo = async (upload: boolean): Promise<void> => {
    setError(null)
    try {
      if (upload) {
        const r = await window.api.settings.uploadLogo()
        if (r) setInfo((s) => ({ ...s, logoDataUrl: r.logoDataUrl }))
      } else {
        await window.api.settings.removeLogo()
        setInfo((s) => ({ ...s, logoDataUrl: undefined }))
      }
    } catch (err) {
      setError(errorText(err))
    }
  }

  return (
    <StepFrame
      nav={nav}
      title="Your pharmacy"
      help="getting-started"
      nextDisabled={!info.name.trim() || !info.address.trim() || !info.phone.trim()}
      onNext={async () => {
        await window.api.settings.saveStore({
          ...info,
          hstNumber: info.hstNumber ?? '',
          receiptHeader: info.receiptHeader ?? '',
          receiptFooter: info.receiptFooter ?? ''
        })
      }}
    >
      <p>These print on every receipt.</p>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Pharmacy name" value={info.name} onChange={set('name')} autoFocus />
        <Field label="Phone" value={info.phone} onChange={set('phone')} />
      </div>
      <Field label="Address" value={info.address} onChange={set('address')} />
      <Field label="HST number" value={info.hstNumber ?? ''} onChange={set('hstNumber')} />
      <Field
        label="Receipt header (optional)"
        value={info.receiptHeader ?? ''}
        onChange={set('receiptHeader')}
        hint="A short line under your address, for example your hours."
      />
      <Field
        label="Receipt footer (optional)"
        value={info.receiptFooter ?? ''}
        onChange={set('receiptFooter')}
        hint={`Leave blank to print "Thank you for choosing ${info.name || 'us'}!"`}
      />
      <div className="flex items-center gap-3">
        {info.logoDataUrl && (
          <img
            src={info.logoDataUrl}
            alt="Receipt logo"
            className="h-14 max-w-40 rounded border border-[var(--border)] bg-white object-contain p-1"
          />
        )}
        <button type="button" className={secondaryButton} onClick={() => void logo(true)}>
          {info.logoDataUrl ? 'Change logo' : 'Add a logo (optional)'}
        </button>
        {info.logoDataUrl && (
          <button type="button" className={secondaryButton} onClick={() => void logo(false)}>
            Remove
          </button>
        )}
      </div>
      {error && <Alert variant="error">{error}</Alert>}
    </StepFrame>
  )
}

export function OwnerStep({ nav }: { nav: StepNav }): React.JSX.Element {
  const { user, setUser } = useCurrentUser()
  const [name, setName] = React.useState('')
  const [password, setPassword] = React.useState('')
  const [confirm, setConfirm] = React.useState('')
  const [users, setUsers] = React.useState<AuthUser[]>([])
  const [cashier, setCashier] = React.useState({ name: '', password: '' })
  const [error, setError] = React.useState<string | null>(null)

  const loadUsers = React.useCallback(async (): Promise<void> => {
    const list = await window.api.user.list()
    if (Array.isArray(list)) setUsers(list)
  }, [])
  React.useEffect(() => {
    if (user) void loadUsers()
  }, [user, loadUsers])

  const createOwner = async (): Promise<boolean> => {
    if (user) return true
    if (!name.trim()) throw new Error('Enter your full name.')
    if (password.length < 8) throw new Error('Password must be at least 8 characters.')
    if (password !== confirm) throw new Error('Passwords do not match.')
    const result = await window.api.auth.setupFirstManager(name.trim(), password)
    if ('error' in result) throw new Error(result.error)
    setUser(result.user)
    // Stay here so cashiers can be added.
    return false
  }

  const addCashier = async (): Promise<void> => {
    setError(null)
    const result = await window.api.user.create({
      fullName: cashier.name.trim(),
      password: cashier.password,
      role: 'CASHIER'
    })
    if (result && 'error' in result) return setError(String(result.error))
    setCashier({ name: '', password: '' })
    await loadUsers()
  }

  return (
    <StepFrame
      nav={nav}
      title={user ? 'Cashiers' : 'Owner login'}
      help="getting-started"
      onNext={createOwner}
      nextLabel={user ? undefined : 'Create my login'}
    >
      {!user ? (
        <>
          <p>This is the manager account. You will use it to sign in and to approve refunds.</p>
          <Field label="Full name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          <Field
            label="Password (at least 8 characters)"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Field
            label="Type the password again"
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </>
      ) : (
        <>
          <Alert variant="success">Signed in as {user.fullName}.</Alert>
          <p>Add your cashiers now, or later from the Users screen.</p>
          <ul className="space-y-1">
            {users
              .filter((u) => u.role === 'CASHIER')
              .map((u) => (
                <li key={u.id}>{u.fullName} (cashier)</li>
              ))}
          </ul>
          <div className="grid gap-4 md:grid-cols-2">
            <Field
              label="Cashier name"
              value={cashier.name}
              onChange={(e) => setCashier((c) => ({ ...c, name: e.target.value }))}
            />
            <Field
              label="Cashier password"
              type="password"
              value={cashier.password}
              onChange={(e) => setCashier((c) => ({ ...c, password: e.target.value }))}
            />
          </div>
          <button
            type="button"
            className={secondaryButton}
            disabled={!cashier.name.trim() || !cashier.password}
            onClick={() => void addCashier()}
          >
            Add cashier
          </button>
          {error && <Alert variant="error">{error}</Alert>}
        </>
      )}
    </StepFrame>
  )
}
