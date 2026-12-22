import { randomUUID } from 'node:crypto'
import {
  LICENSE_CHECK_INTERVAL_MS,
  LICENSE_REQUEST_TIMEOUT_MS,
  normalizeLicenseKeyInput,
  resolveEffectiveLicense,
  type VerifiedTokenClaims
} from '../../shared/license'
import { parseBookingUrl } from '../../shared/links'
import type {
  LicenseActivateResult,
  LicenseCheckResult,
  LicenseStatusDto
} from '../../shared/types'
import { LICENSE_KEYS, type LicenseStore, type SecretCodec } from './licenseStore'
import { verifyLicenseToken } from './verifyToken'
import type { SaleTracker } from './saleTracker'

/** The Vantis portal. Override per-device in Settings -> License. */
export const DEFAULT_PORTAL_URL = 'https://vantis-portal.vercel.app'

type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }
) => Promise<{ status: number; json(): Promise<unknown> }>

export interface LicenseServiceDeps {
  store: LicenseStore
  codec: SecretCodec
  fetchFn: FetchLike
  now: () => Date
  publicKeyBase64: string
  /** Build-time portal URL (MAIN_VITE_PORTAL_URL) or the default. */
  defaultPortalUrl: string
  appInfo: () => { version: string; deviceName: string; os: string }
  saleTracker: Pick<SaleTracker, 'isInProgress' | 'onIdle'>
  onStatusChanged?: (status: LicenseStatusDto) => void
  log?: (event: string, details: Record<string, unknown>) => void
}

type CallResult =
  | { kind: 'token'; token: string; bookingUrl?: string }
  | { kind: 'not_activated' }
  | { kind: 'error'; code: string; message: string }

export function normalizePortalUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  try {
    const u = new URL(trimmed)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    return `${u.protocol}//${u.host}`
  } catch {
    return null
  }
}

function friendlyError(code: string): string {
  switch (code) {
    case 'invalid_license':
      return "That license key wasn't recognized. Check it and try again, or contact Vantis."
    case 'license_in_use':
    case 'device_limit':
      return 'That key has already been used on another computer. Create a new one in your portal.'
    case 'rate_limited':
      return 'Too many attempts. Please wait a minute and try again.'
    case 'network':
      return "Can't reach Vantis. Check your internet connection and try again."
    case 'invalid_token':
      return 'Vantis sent a response this app could not verify. Please contact support.'
    case 'secure_storage_unavailable':
      return "This computer's secure storage isn't available, so the license key can't be saved safely."
    default:
      return 'Vantis had a problem verifying the license. It will retry automatically.'
  }
}

export class LicenseService {
  private deviceId = ''
  private firstLaunchAt: Date = new Date()
  private keyPlain: string | null = null
  private token: string | null = null
  private lastSuccessfulCheckAt: Date | null = null
  private lastCheckedAt: Date | null = null
  private lastCheckError: string | null = null
  private portalOverride: string | null = null
  /** Booking link sent beside the token (portal config). The signed claim wins over it. */
  private portalBookingUrl: string | undefined
  private checking = false
  private pendingCheck = false
  private timers: ReturnType<typeof setInterval>[] = []
  private lastBroadcast = ''

  constructor(private deps: LicenseServiceDeps) {
    deps.saleTracker.onIdle(() => {
      if (this.pendingCheck) void this.runCheck()
    })
  }

  /** Loads persisted state and starts background checks. Never throws — fails open. */
  async init(): Promise<void> {
    const { store, codec, now } = this.deps
    try {
      let id = await store.get(LICENSE_KEYS.deviceId)
      if (!id) {
        id = randomUUID()
        await store.set(LICENSE_KEYS.deviceId, id)
      }
      this.deviceId = id

      const first = await store.get(LICENSE_KEYS.firstLaunchAt)
      const firstDate = first ? new Date(first) : null
      if (firstDate && !Number.isNaN(firstDate.getTime())) {
        this.firstLaunchAt = firstDate
      } else {
        this.firstLaunchAt = now()
        await store.set(LICENSE_KEYS.firstLaunchAt, this.firstLaunchAt.toISOString())
      }

      const last = await store.get(LICENSE_KEYS.lastSuccessfulCheckAt)
      const lastDate = last ? new Date(last) : null
      this.lastSuccessfulCheckAt = lastDate && !Number.isNaN(lastDate.getTime()) ? lastDate : null

      const override = await store.get(LICENSE_KEYS.portalUrlOverride)
      this.portalOverride = override || null

      this.portalBookingUrl = parseBookingUrl(await store.get(LICENSE_KEYS.bookingUrl))

      const keyEnc = await store.get(LICENSE_KEYS.keyEnc)
      if (keyEnc) {
        try {
          this.keyPlain = codec.decrypt(keyEnc) || null
        } catch {
          // e.g. restored from another machine — treat as not activated, never crash.
          this.keyPlain = null
        }
      }
      const tokenEnc = await store.get(LICENSE_KEYS.tokenEnc)
      if (tokenEnc) {
        try {
          this.token = codec.decrypt(tokenEnc) || null
        } catch {
          this.token = null
        }
      }
    } catch (err) {
      this.deps.log?.('license_init_failed', { message: (err as Error).message })
      if (!this.deviceId) this.deviceId = randomUUID()
    }

    this.broadcast()
    // Background check shortly after startup: the app is already open on cached status.
    const startup = setTimeout(() => void this.runCheck(), 5_000)
    startup.unref?.()
    const checkTimer = setInterval(() => void this.runCheck(), LICENSE_CHECK_INTERVAL_MS)
    // Re-evaluate time-based transitions (grace days ticking down) and notify windows.
    const tick = setInterval(() => this.broadcast(), 5 * 60 * 1000)
    checkTimer.unref?.()
    tick.unref?.()
    this.timers.push(checkTimer, tick)
  }

  dispose(): void {
    for (const t of this.timers) clearInterval(t)
    this.timers = []
  }

  getDeviceId(): string {
    return this.deviceId
  }

  getPortalUrl(): string {
    return this.portalOverride || this.deps.defaultPortalUrl
  }

  /** Credentials for other features (support tickets). Main process only. */
  getCredentials(): { licenseKey: string; deviceId: string; portalUrl: string } | null {
    if (!this.keyPlain) return null
    return { licenseKey: this.keyPlain, deviceId: this.deviceId, portalUrl: this.getPortalUrl() }
  }

  private verifiedClaims(): VerifiedTokenClaims | null {
    if (!this.token || !this.keyPlain) return null
    const res = verifyLicenseToken(this.token, {
      publicKeyBase64: this.deps.publicKeyBase64,
      deviceId: this.deviceId,
      now: this.deps.now()
    })
    return res.ok ? res.claims : null
  }

  getStatus(): LicenseStatusDto {
    const token = this.verifiedClaims()
    const eff = resolveEffectiveLicense({
      token,
      lastSuccessfulCheckAt: this.lastSuccessfulCheckAt,
      firstLaunchAt: this.firstLaunchAt,
      hasKey: !!this.keyPlain,
      now: this.deps.now()
    })
    return {
      ...eff,
      bookingUrl: token?.bookingUrl ?? this.portalBookingUrl,
      hasKey: !!this.keyPlain,
      keyLast4: this.keyPlain ? this.keyPlain.slice(-4) : null,
      deviceId: this.deviceId,
      lastCheckedAt: this.lastCheckedAt?.toISOString() ?? null,
      lastSuccessfulCheckAt: this.lastSuccessfulCheckAt?.toISOString() ?? null,
      lastCheckError: this.lastCheckError,
      portalUrl: this.getPortalUrl(),
      portalUrlOverride: this.portalOverride,
      checking: this.checking
    }
  }

  private broadcast(): void {
    const status = this.getStatus()
    const sig = JSON.stringify({ ...status, daysLeft: status.daysLeft })
    if (sig === this.lastBroadcast) return
    this.lastBroadcast = sig
    this.deps.onStatusChanged?.(status)
  }

  async setPortalUrlOverride(raw: string): Promise<{ ok: boolean; error?: string }> {
    const normalized = normalizePortalUrl(raw)
    if (normalized === null) {
      return { ok: false, error: 'Enter a full address such as https://portal.example.com' }
    }
    this.portalOverride = normalized || null
    await this.deps.store.set(LICENSE_KEYS.portalUrlOverride, normalized)
    this.broadcast()
    return { ok: true }
  }

  private async post(path: string, body: Record<string, unknown>): Promise<CallResult> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), LICENSE_REQUEST_TIMEOUT_MS)
    try {
      const res = await this.deps.fetchFn(`${this.getPortalUrl()}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal
      })
      let json: Record<string, unknown> = {}
      try {
        json = ((await res.json()) ?? {}) as Record<string, unknown>
      } catch {
        // non-JSON error body
      }
      if (res.status === 200 && typeof json.token === 'string') {
        return { kind: 'token', token: json.token, bookingUrl: parseBookingUrl(json.bookingUrl) }
      }
      const err = (json.error ?? {}) as { code?: string; message?: string }
      if (res.status === 404 && err.code === 'device_not_activated') {
        return { kind: 'not_activated' }
      }
      return { kind: 'error', code: err.code ?? `http_${res.status}`, message: err.message ?? '' }
    } catch {
      // timeout / DNS / offline — never a reason to downgrade state.
      return { kind: 'error', code: 'network', message: 'unreachable' }
    } finally {
      clearTimeout(timer)
    }
  }

  /** Verifies a server-issued token and, if good, persists it and records the check. */
  private async acceptToken(token: string, bookingUrl?: string): Promise<boolean> {
    const res = verifyLicenseToken(token, {
      publicKeyBase64: this.deps.publicKeyBase64,
      deviceId: this.deviceId,
      now: this.deps.now()
    })
    if (!res.ok) {
      this.deps.log?.('license_token_rejected', { reason: res.reason })
      return false
    }
    this.token = token
    this.lastSuccessfulCheckAt = this.deps.now()
    this.lastCheckError = null
    this.portalBookingUrl = bookingUrl
    try {
      await this.deps.store.set(LICENSE_KEYS.bookingUrl, bookingUrl ?? '')
      await this.deps.store.set(
        LICENSE_KEYS.lastSuccessfulCheckAt,
        this.lastSuccessfulCheckAt.toISOString()
      )
      if (this.deps.codec.available()) {
        await this.deps.store.set(LICENSE_KEYS.tokenEnc, this.deps.codec.encrypt(token))
      }
    } catch (err) {
      this.deps.log?.('license_persist_failed', { message: (err as Error).message })
    }
    return true
  }

  private activateBody(): Record<string, unknown> {
    const info = this.deps.appInfo()
    return {
      licenseKey: this.keyPlain,
      deviceId: this.deviceId,
      deviceName: info.deviceName.slice(0, 100),
      os: info.os.slice(0, 100),
      appVersion: info.version.slice(0, 40)
    }
  }

  /** Activate this device with a license key. Manager-only (enforced in the IPC handler). */
  async activate(rawKey: string): Promise<LicenseActivateResult> {
    const key = normalizeLicenseKeyInput(rawKey)
    if (!key) {
      return { ok: false, error: 'Enter your license key.', status: this.getStatus() }
    }
    if (!this.deps.codec.available()) {
      return {
        ok: false,
        error: friendlyError('secure_storage_unavailable'),
        status: this.getStatus()
      }
    }
    const previousKey = this.keyPlain
    this.keyPlain = key
    this.checking = true
    this.broadcast()
    try {
      const result = await this.post('/api/license/activate', this.activateBody())
      if (result.kind === 'token' && (await this.acceptToken(result.token, result.bookingUrl))) {
        await this.deps.store.set(LICENSE_KEYS.keyEnc, this.deps.codec.encrypt(key))
        this.lastCheckedAt = this.deps.now()
        this.deps.log?.('license_activated', { keyLast4: key.slice(-4) })
        return { ok: true, status: this.getStatus() }
      }
      // Failed: restore whatever was there before; never lose a working key.
      this.keyPlain = previousKey
      const code =
        result.kind === 'error'
          ? result.code
          : result.kind === 'token'
            ? 'invalid_token'
            : 'server_error'
      this.lastCheckError = friendlyError(code)
      return { ok: false, error: friendlyError(code), status: this.getStatus() }
    } finally {
      this.checking = false
      this.broadcast()
    }
  }

  /** Manager "Check now". Defers (returns deferred=true) while a sale is in progress. */
  async checkNow(): Promise<LicenseCheckResult> {
    if (this.deps.saleTracker.isInProgress()) {
      this.pendingCheck = true
      return { status: this.getStatus(), deferred: true }
    }
    await this.runCheck()
    return { status: this.getStatus(), deferred: false }
  }

  /** Background/startup/6-hourly check. Never while a sale is in progress. */
  private async runCheck(): Promise<void> {
    if (this.deps.saleTracker.isInProgress()) {
      this.pendingCheck = true
      return
    }
    if (!this.keyPlain || this.checking) return
    this.pendingCheck = false
    this.checking = true
    this.broadcast()
    try {
      const info = this.deps.appInfo()
      let result = await this.post('/api/license/check', {
        licenseKey: this.keyPlain,
        deviceId: this.deviceId,
        appVersion: info.version.slice(0, 40)
      })
      if (result.kind === 'not_activated') {
        result = await this.post('/api/license/activate', this.activateBody())
      }
      this.lastCheckedAt = this.deps.now()
      if (result.kind === 'token') {
        if (!(await this.acceptToken(result.token, result.bookingUrl)))
          this.lastCheckError = friendlyError('invalid_token')
      } else {
        // Offline / server errors / invalid key: record only; state is never downgraded here.
        this.lastCheckError = friendlyError(result.kind === 'error' ? result.code : 'server_error')
      }
    } finally {
      this.checking = false
      this.broadcast()
    }
  }
}
