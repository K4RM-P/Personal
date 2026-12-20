/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import { BrowserWindow, shell } from 'electron'
import type { PrismaClient } from '@prisma/client'
import { providerInfo } from '../../shared/paymentCatalog'
import type {
  AttemptDTO,
  TerminalActionResult,
  TerminalChargeInput,
  TerminalConfigViewDTO,
  TerminalOutcomeDTO,
  TerminalSaveInput,
  TerminalStatusEvent
} from '../../shared/terminalTypes'
import { PaymentEngine, newKey, type Outcome, type StatusEvent } from './core/engine'
import { PrismaAttemptStore, type AttemptRecord } from './core/store'
import type { TerminalAdapter } from './core/types'
import { ensureOAuthToken } from './oauthTokens'
import { createTerminalAdapter, isSimulatorAllowed } from './registry'
import {
  getProviderChoice,
  getRegisterId,
  getTerminalConfigView,
  loadAdapterConfig,
  mergePairResult,
  saveTerminalConfig,
  setPrintCardOnReceipt
} from './terminalConfig'
import { getLicenseService } from '../license/licenseRuntime'
import { log } from '../logging/logger'
import { scrub } from './core/scrub'

/**
 * Main-process owner of the PaymentEngine. One engine per register (this install), bound to the
 * provider chosen in Settings > Payments. Status events stream to every window; the customer display
 * mirrors the amount from the checkout renderer, which owns that state.
 */
let cached: { sig: string; adapter: TerminalAdapter; engine: PaymentEngine } | null = null

export function toAttemptDTO(r: AttemptRecord): AttemptDTO {
  return {
    id: r.id,
    idempotencyKey: r.idempotencyKey,
    kind: r.kind,
    provider: r.provider,
    terminalId: r.terminalId,
    state: r.state,
    amountCents: r.amountCents,
    surchargeCents: r.surchargeCents,
    refundedCents: r.refundedCents,
    providerTxnId: r.providerTxnId,
    cardBrand: r.cardBrand,
    cardLast4: r.cardLast4,
    cardKind: r.cardKind,
    entryMethod: r.entryMethod,
    authCode: r.authCode,
    emvAid: r.emvAid,
    emvAppLabel: r.emvAppLabel,
    failureReason: r.failureReason,
    createdAt: r.createdAt.toISOString()
  }
}

export function toOutcomeDTO(o: Outcome): TerminalOutcomeDTO {
  return {
    status: o.status,
    message: o.message,
    attempt: o.attempt ? toAttemptDTO(o.attempt) : null,
    effectiveAmountCents: o.effectiveAmountCents,
    surcharge: o.surcharge
      ? {
          action: o.surcharge.action,
          surchargeCents: o.surcharge.surchargeCents,
          message: o.surcharge.message
        }
      : undefined
  }
}

function broadcast(e: StatusEvent): void {
  const ev: TerminalStatusEvent = { ...e }
  for (const w of BrowserWindow.getAllWindows())
    if (!w.isDestroyed()) w.webContents.send('terminal:status', ev)
}

/** Resolve adapter + engine for the current register config, refreshing OAuth tokens first. */
export async function prepare(
  db: PrismaClient
): Promise<{ adapter: TerminalAdapter; engine: PaymentEngine } | { error: string }> {
  const allowed = isSimulatorAllowed()
  const choice = await getProviderChoice(db, allowed)
  if (choice === 'manual')
    return { error: 'This register uses a standalone terminal (Manual mode).' }
  const info = providerInfo(choice)
  if (info?.comingSoon) return { error: `${info.label}: Coming soon, contact Vantis.` }

  if (info?.oauth) {
    const t = await ensureOAuthToken(db, info.oauth)
    if (!t.ok) return { error: t.message }
  }
  const cfg = await loadAdapterConfig(db, choice)
  const sig = JSON.stringify([
    choice,
    cfg.environment,
    cfg.settings,
    Object.keys(cfg.secrets),
    cfg.secrets.accessToken?.slice(-6)
  ])
  if (!cached || cached.sig !== sig) {
    const adapter =
      cached && cached.adapter.id === choice
        ? cached.adapter
        : createTerminalAdapter(choice, { simulatorAllowed: allowed })
    adapter.configure(cfg)
    const engine = new PaymentEngine({
      store: new PrismaAttemptStore(db),
      adapter: () => adapter,
      registerId: await getRegisterId(db),
      terminalId:
        cfg.settings.readerId ||
        cfg.settings.deviceId ||
        cfg.settings.deviceSerial ||
        cfg.settings.deviceCode ||
        cfg.settings.terminalId,
      emit: broadcast,
      log: (m, d) => log('PAYMENT', { message: m, ...(scrub(d ?? {}) as object) })
    })
    cached = { sig, adapter, engine }
  } else {
    cached.adapter.configure(cfg)
  }
  return { adapter: cached.adapter, engine: cached.engine }
}

export function resetTerminalService(): void {
  cached = null
}

export async function terminalCharge(
  db: PrismaClient,
  input: TerminalChargeInput
): Promise<TerminalOutcomeDTO> {
  const p = await prepare(db)
  if ('error' in p) return { status: 'ERROR', message: p.error, attempt: null }
  return toOutcomeDTO(await p.engine.charge(input))
}

export async function terminalCancel(
  db: PrismaClient,
  key: string
): Promise<{ ok: boolean; message: string }> {
  const p = await prepare(db)
  if ('error' in p) return { ok: false, message: p.error }
  return p.engine.cancel(key)
}

export async function terminalResolve(
  db: PrismaClient,
  attemptId: number
): Promise<TerminalOutcomeDTO> {
  const p = await prepare(db)
  if ('error' in p) return { status: 'ERROR', message: p.error, attempt: null }
  return toOutcomeDTO(await p.engine.resolveUnknown(attemptId))
}

export async function terminalManualResolve(
  db: PrismaClient,
  attemptId: number,
  decision: 'NOT_CHARGED' | 'CHARGED',
  note: string,
  byUser: string
): Promise<TerminalOutcomeDTO> {
  const p = await prepare(db)
  if ('error' in p) return { status: 'ERROR', message: p.error, attempt: null }
  return toOutcomeDTO(await p.engine.manualResolve(attemptId, decision, note, byUser))
}

export async function listUnresolved(db: PrismaClient): Promise<AttemptDTO[]> {
  const store = new PrismaAttemptStore(db)
  const rows = await store.listByStates(await getRegisterId(db), ['PENDING', 'UNKNOWN'])
  return rows.map(toAttemptDTO)
}

/** App start: resolve anything left PENDING/UNKNOWN by asking the provider (never by retrying the charge). */
export async function recoverUnknownOnStartup(db: PrismaClient): Promise<number> {
  const rows = await listUnresolved(db)
  if (rows.length === 0) return 0
  const p = await prepare(db)
  if ('error' in p) return rows.length
  await p.engine.recoverOnStartup()
  return (await listUnresolved(db)).length
}

export async function terminalRefund(
  db: PrismaClient,
  args: { attemptId: number; amountCents: number; reason?: string; idempotencyKey?: string }
): Promise<TerminalOutcomeDTO> {
  const p = await prepare(db)
  if ('error' in p) return { status: 'ERROR', message: p.error, attempt: null }
  return toOutcomeDTO(
    await p.engine.refund({
      idempotencyKey: args.idempotencyKey ?? newKey(),
      parentAttemptId: args.attemptId,
      amountCents: args.amountCents,
      reason: args.reason
    })
  )
}

export async function terminalVoid(
  db: PrismaClient,
  attemptId: number
): Promise<TerminalOutcomeDTO> {
  const p = await prepare(db)
  if ('error' in p) return { status: 'ERROR', message: p.error, attempt: null }
  return toOutcomeDTO(await p.engine.void({ parentAttemptId: attemptId, idempotencyKey: newKey() }))
}

export async function terminalPair(
  db: PrismaClient,
  input: Record<string, string>
): Promise<TerminalActionResult> {
  const p = await prepare(db)
  if ('error' in p) return { ok: false, message: p.error }
  const r = await p.adapter.pair({
    ...input,
    environment: (await loadAdapterConfig(db, p.adapter.id)).environment,
    idempotencyKey: input.idempotencyKey || newKey()
  })
  if (r.settings || r.secrets) {
    await mergePairResult(db, p.adapter.id, r.settings, r.secrets)
    resetTerminalService()
  }
  return {
    ok: r.ok,
    message: r.message,
    settings: r.settings
      ? Object.fromEntries(Object.entries(r.settings).filter(([k]) => k !== 'pairCode' || true))
      : undefined
  }
}

export async function terminalTest(
  db: PrismaClient
): Promise<{ connected: boolean; label?: string; message?: string }> {
  const p = await prepare(db)
  if ('error' in p) return { connected: false, message: p.error }
  return p.adapter.testConnection()
}

export async function terminalConnectOAuth(
  _db: PrismaClient,
  provider: 'square' | 'clover'
): Promise<TerminalActionResult> {
  const creds = getLicenseService()?.getCredentials()
  if (!creds)
    return { ok: false, message: 'Activate your Vantis license first (Settings > License).' }
  await shell.openExternal(`${creds.portalUrl}/connect/${provider}/start`)
  return {
    ok: true,
    message: 'Finish connecting in your browser, then come back and press Check connection.'
  }
}

export async function terminalCheckOAuth(
  db: PrismaClient,
  provider: 'square' | 'clover'
): Promise<TerminalActionResult> {
  const t = await ensureOAuthToken(db, provider, { force: true })
  resetTerminalService()
  return { ok: t.ok, message: t.ok ? 'Connected.' : t.message, meta: t.ok ? t.meta : undefined }
}

export async function getTerminalConfigDTO(db: PrismaClient): Promise<TerminalConfigViewDTO> {
  const allowed = isSimulatorAllowed()
  const v = await getTerminalConfigView(db, allowed)
  let capabilities: TerminalConfigViewDTO['capabilities'] = null
  if (v.provider !== 'manual') {
    try {
      const a = createTerminalAdapter(v.provider, { simulatorAllowed: allowed })
      a.configure(await loadAdapterConfig(db, v.provider))
      capabilities = a.capabilities()
    } catch {
      capabilities = null
    }
  }
  return {
    ...v,
    simulatorAllowed: allowed,
    capabilities,
    interactionMode: v.provider === 'manual' ? 'manual' : 'automatic'
  }
}

export async function saveTerminalConfigDTO(
  db: PrismaClient,
  input: TerminalSaveInput
): Promise<TerminalConfigViewDTO> {
  if (input.provider === 'simulator' && !isSimulatorAllowed())
    throw new Error('The simulator is not available in this build.')
  await saveTerminalConfig(db, input)
  if (input.printCardOnReceipt !== undefined)
    await setPrintCardOnReceipt(db, input.printCardOnReceipt)
  resetTerminalService()
  return getTerminalConfigDTO(db)
}

/**
 * Reverse a charge that belongs to a sale that was never completed (cashier removed the card line or cancelled the sale).
 * Void when the provider supports it, otherwise a full refund (card-present for Interac, handled by the engine).
 * Refuses attempts already attached to a completed sale: those go through the Manager refund flow.
 */
export async function terminalReverse(
  db: PrismaClient,
  attemptId: number
): Promise<TerminalOutcomeDTO> {
  const used = await db.transactionTender.count({ where: { paymentAttemptId: attemptId } })
  if (used > 0)
    return {
      status: 'ERROR',
      message: 'This card payment belongs to a completed sale. Use Refunds.',
      attempt: null
    }
  const p = await prepare(db)
  if ('error' in p) return { status: 'ERROR', message: p.error, attempt: null }
  const row = await new PrismaAttemptStore(db).get(attemptId)
  if (!row || row.state !== 'APPROVED')
    return {
      status: 'ERROR',
      message: 'That card payment is not in an approved state.',
      attempt: null
    }
  const net = row.amountCents - row.refundedCents
  if (p.adapter.capabilities().supportsVoid && row.refundedCents === 0) {
    const v = await p.engine.void({
      parentAttemptId: attemptId,
      idempotencyKey: newKey(),
      reason: 'Sale cancelled'
    })
    if (v.status === 'APPROVED') return toOutcomeDTO(v)
  }
  return toOutcomeDTO(
    await p.engine.refund({
      idempotencyKey: newKey(),
      parentAttemptId: attemptId,
      amountCents: net,
      reason: 'Sale cancelled'
    })
  )
}

/**
 * Manager refund of a completed sale's card tenders. Spreads the amount across the sale's terminal-approved card tenders
 * (oldest first); Interac/debit parts are card-present on the terminal (the engine sets that from the provider's capabilities).
 * Returns what was actually refunded so the caller records exactly that.
 */
export async function refundSaleCardTenders(
  db: PrismaClient,
  attemptIds: number[],
  amountCents: number,
  reason?: string
): Promise<{ refundedCents: number; refundIds: string[]; error?: string }> {
  const p = await prepare(db)
  if ('error' in p) return { refundedCents: 0, refundIds: [], error: p.error }
  const store = new PrismaAttemptStore(db)
  let left = amountCents
  let done = 0
  const ids: string[] = []
  for (const id of attemptIds) {
    if (left <= 0) break
    const att = await store.get(id)
    if (!att || att.state !== 'APPROVED') continue
    const room = att.amountCents - att.refundedCents
    const take = Math.min(room, left)
    if (take <= 0) continue
    const r = await p.engine.refund({
      idempotencyKey: newKey(),
      parentAttemptId: id,
      amountCents: take,
      reason
    })
    if (r.status !== 'APPROVED') return { refundedCents: done, refundIds: ids, error: r.message }
    done += take
    left -= take
    if (r.attempt?.providerTxnId) ids.push(r.attempt.providerTxnId)
  }
  if (left > 0 && done === 0)
    return {
      refundedCents: 0,
      refundIds: [],
      error: 'No card payment on this sale can be refunded to the terminal.'
    }
  return {
    refundedCents: done,
    refundIds: ids,
    error: left > 0 ? 'Not all of the amount could be refunded to the card.' : undefined
  }
}
