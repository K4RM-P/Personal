/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import { randomUUID } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import {
  PROVIDER_CATALOG,
  providerInfo,
  type TerminalProviderId
} from '../../shared/paymentCatalog'
import type { AdapterConfig } from './core/types'
import { decryptSecret, encryptSecret } from './credentialStore'

/**
 * Per-register payment configuration. One provider and one terminal per register (this install).
 *  - Non-secret settings: SQLite `Setting` table, JSON per provider.
 *  - Secrets (API keys, tokens, pairing secrets): Electron safeStorage ciphertext only. Never plain text,
 *    never logged, never returned to the renderer (only "is set" flags are).
 */
const K = {
  provider: 'payment.provider',
  environment: 'payment.environment',
  registerId: 'payment.registerId',
  settings: (p: string): string => `payment.settings.${p}`,
  secret: (p: string, n: string): string => `payment.secret.${p}.${n}`,
  oauth: (p: string): string => `payment.oauth.${p}`,
  printCardOnReceipt: 'payment.printCardOnReceipt',
  // Legacy keys (pre terminal framework)
  legacyApiKeyEnc: 'payment.apiKeyEnc',
  legacyTerminalId: 'payment.terminalId',
  legacyIp: 'payment.terminalIp',
  legacyPort: 'payment.terminalPort'
} as const

async function get(db: PrismaClient, key: string): Promise<string> {
  return (await db.setting.findUnique({ where: { key } }))?.value ?? ''
}
async function set(db: PrismaClient, key: string, value: string): Promise<void> {
  await db.setting.upsert({ where: { key }, update: { value }, create: { key, value } })
}

export type ProviderChoice = 'manual' | TerminalProviderId

/**
 * Migration path for existing installs. Old values: manual | mock | stripe | square | clover | moneris | globalpayments.
 *  - moneris was the V400c (Core) TCP stub, so it becomes moneris_core (keeps its saved IP and port).
 *  - globalpayments -> global_payments; mock -> simulator (dev builds) else manual.
 */
export function migrateProviderName(raw: string, simulatorAllowed: boolean): ProviderChoice {
  switch (raw) {
    case '':
    case 'manual':
      return 'manual'
    case 'mock':
      return simulatorAllowed ? 'simulator' : 'manual'
    case 'moneris':
      return 'moneris_core'
    case 'globalpayments':
      return 'global_payments'
    default:
      return PROVIDER_CATALOG.some((p) => p.id === raw) ? (raw as ProviderChoice) : 'manual'
  }
}

export async function getRegisterId(db: PrismaClient): Promise<string> {
  let id = await get(db, K.registerId)
  if (!id) {
    id = randomUUID()
    await set(db, K.registerId, id)
  }
  return id
}

export async function getProviderChoice(
  db: PrismaClient,
  simulatorAllowed: boolean
): Promise<ProviderChoice> {
  const raw = await get(db, K.provider)
  const mapped = migrateProviderName(raw, simulatorAllowed)
  if (mapped === 'simulator' && !simulatorAllowed) return 'manual'
  if (raw && raw !== mapped) await set(db, K.provider, mapped) // persist the migration once
  return mapped
}

export async function getSettings(
  db: PrismaClient,
  provider: string
): Promise<Record<string, string>> {
  const raw = await get(db, K.settings(provider))
  let s: Record<string, string> = {}
  try {
    s = raw ? JSON.parse(raw) : {}
  } catch {
    s = {}
  }
  // Legacy values still honoured until the Manager re-saves.
  if (provider === 'moneris_core') {
    s.terminalIp ||= await get(db, K.legacyIp)
    s.terminalPort ||= await get(db, K.legacyPort)
  }
  if (provider === 'stripe') s.readerId ||= await get(db, K.legacyTerminalId)
  return s
}

async function secretNames(provider: string): Promise<string[]> {
  return (providerInfo(provider)?.fields ?? []).filter((f) => f.secret).map((f) => f.key)
}

/** Decrypted secrets for one provider. MAIN PROCESS ONLY. */
export async function getSecrets(
  db: PrismaClient,
  provider: string
): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const n of [...(await secretNames(provider)), 'localCa']) {
    const enc = await get(db, K.secret(provider, n))
    if (enc) out[n] = decryptSecret(enc)
  }
  if (provider === 'stripe' && !out.apiKey) {
    const legacy = await get(db, K.legacyApiKeyEnc)
    if (legacy) out.apiKey = decryptSecret(legacy)
  }
  return out
}

export async function getEnvironment(db: PrismaClient): Promise<'sandbox' | 'production'> {
  return (await get(db, K.environment)) === 'production' ? 'production' : 'sandbox'
}

export interface SavedOAuth {
  accessToken: string
  expiresAt: string
  merchantId?: string | null
  meta?: Record<string, unknown>
}
export async function getOAuth(db: PrismaClient, provider: string): Promise<SavedOAuth | null> {
  const enc = await get(db, K.oauth(provider))
  if (!enc) return null
  try {
    return JSON.parse(decryptSecret(enc)) as SavedOAuth
  } catch {
    return null
  }
}
export async function saveOAuth(db: PrismaClient, provider: string, v: SavedOAuth): Promise<void> {
  await set(db, K.oauth(provider), encryptSecret(JSON.stringify(v)))
}
export async function clearOAuth(db: PrismaClient, provider: string): Promise<void> {
  await set(db, K.oauth(provider), '')
}

/** Everything an adapter needs, decrypted. MAIN PROCESS ONLY. */
export async function loadAdapterConfig(
  db: PrismaClient,
  provider: string
): Promise<AdapterConfig> {
  const settings = await getSettings(db, provider)
  const secrets = await getSecrets(db, provider)
  const oauth = await getOAuth(db, provider)
  if (oauth) {
    secrets.accessToken = oauth.accessToken
    if (oauth.merchantId) settings.merchantId ||= oauth.merchantId
  }
  return { environment: await getEnvironment(db), settings, secrets }
}

export interface SaveInput {
  provider: ProviderChoice
  environment: 'sandbox' | 'production'
  settings?: Record<string, string>
  /** Blank/omitted secret keeps the stored one. */
  secrets?: Record<string, string>
}

export async function saveTerminalConfig(db: PrismaClient, input: SaveInput): Promise<void> {
  await set(db, K.provider, input.provider)
  await set(db, K.environment, input.environment)
  if (input.provider === 'manual') return
  const info = providerInfo(input.provider)
  const existing = await getSettings(db, input.provider)
  const secretKeys = new Set((info?.fields ?? []).filter((f) => f.secret).map((f) => f.key))
  const merged: Record<string, string> = { ...existing }
  for (const [k, v] of Object.entries(input.settings ?? {})) {
    if (secretKeys.has(k)) continue // never let a secret slip into the plain settings JSON
    merged[k] = String(v)
  }
  await set(db, K.settings(input.provider), JSON.stringify(merged))
  for (const [k, v] of Object.entries(input.secrets ?? {})) {
    if (v && v.trim()) await set(db, K.secret(input.provider, k), encryptSecret(v.trim()))
  }
}

export async function mergePairResult(
  db: PrismaClient,
  provider: string,
  settings?: Record<string, string>,
  secrets?: Record<string, string>
): Promise<void> {
  const cur = await getSettings(db, provider)
  await set(db, K.settings(provider), JSON.stringify({ ...cur, ...(settings ?? {}) }))
  for (const [k, v] of Object.entries(secrets ?? {}))
    if (v) await set(db, K.secret(provider, k), encryptSecret(v))
}

export interface TerminalConfigView {
  provider: ProviderChoice
  environment: 'sandbox' | 'production'
  settings: Record<string, string>
  /** Names of secrets that are stored (never their values). */
  secretsSet: string[]
  oauthConnected: boolean
  printCardOnReceipt: boolean
}

export async function getTerminalConfigView(
  db: PrismaClient,
  simulatorAllowed: boolean
): Promise<TerminalConfigView> {
  const provider = await getProviderChoice(db, simulatorAllowed)
  const secrets = provider === 'manual' ? {} : await getSecrets(db, provider)
  return {
    provider,
    environment: await getEnvironment(db),
    settings: provider === 'manual' ? {} : await getSettings(db, provider),
    secretsSet: Object.keys(secrets).filter((k) => k !== 'localCa'),
    oauthConnected: provider === 'manual' ? false : Boolean(await getOAuth(db, provider)),
    printCardOnReceipt: (await get(db, K.printCardOnReceipt)) === 'true'
  }
}

export async function setPrintCardOnReceipt(db: PrismaClient, on: boolean): Promise<void> {
  await set(db, K.printCardOnReceipt, on ? 'true' : 'false')
}
