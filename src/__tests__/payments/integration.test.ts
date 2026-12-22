import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { runCli } from '../helpers/runCli'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// safeStorage stand-in: reversible but visibly not plaintext, so tests can prove only ciphertext is stored.
vi.mock('electron', () => ({
  app: { isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from('ENC:' + Buffer.from(s).reverse().toString('hex')),
    decryptString: (b: Buffer) => Buffer.from(b.toString().slice(4), 'hex').reverse().toString()
  },
  BrowserWindow: { getAllWindows: () => [] },
  shell: {}
}))

import { createTransaction } from '../../main/db/queries/posQueries'
import { PaymentEngine } from '../../main/payment/core/engine'
import { PrismaAttemptStore } from '../../main/payment/core/store'
import { SimulatorAdapter } from '../../main/payment/adapters/simulator'
import {
  getSecrets,
  getTerminalConfigView,
  saveTerminalConfig,
  getRegisterId
} from '../../main/payment/terminalConfig'

describe('terminal payments with a real SQLite database', () => {
  let db: PrismaClient
  let workDir: string
  let productId: number
  let engine: PaymentEngine
  const key = (): string => crypto.randomUUID().replace(/-/g, '')

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'terminal-it-'))
    const url = `file:${join(workDir, 'test.db')}`
    runCli(['prisma', 'db', 'push', '--skip-generate', '--accept-data-loss'], {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: url },
      stdio: 'pipe'
    })
    db = new PrismaClient({ datasources: { db: { url } } })
    await db.$connect()
    productId = (
      await db.product.create({
        data: { sku: 'TERM-1', name: 'Item', costCents: 5000, priceCents: 10000 }
      })
    ).id
    engine = new PaymentEngine({
      store: new PrismaAttemptStore(db),
      adapter: () => new SimulatorAdapter(),
      registerId: await getRegisterId(db),
      sleep: async () => undefined
    })
  }, 120_000)
  afterAll(async () => {
    await db?.$disconnect()
    rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  const sale = (
    attemptId: number | undefined,
    amountCents: number
  ): ReturnType<typeof createTransaction> =>
    createTransaction(db, {
      items: [{ productId, quantity: 1, costCents: 5000, unitPriceCents: 10000 }],
      taxRatePercent: 0,
      tenders: [
        {
          method: 'CARD',
          amountCents,
          cardType: 'DEBIT',
          processorTransactionId: 'p-1',
          paymentAttemptId: attemptId,
          cardBrand: 'Visa',
          entryMethod: 'EMV',
          authCode: 'A1',
          emvAid: 'A000',
          terminalId: 'T1'
        }
      ]
    })

  it('persists every transition and the provider-returned receipt fields (no card data)', async () => {
    const o = await engine.charge({
      idempotencyKey: key(),
      orderRef: 'S',
      amountCents: 10000,
      expectedCardType: 'DEBIT'
    })
    expect(o.status).toBe('APPROVED')
    const events = await db.paymentAttemptEvent.findMany({ where: { attemptId: o.attempt!.id } })
    expect(events.map((e) => e.toState)).toEqual(['PENDING', 'APPROVED'])
    const row = await db.paymentAttempt.findUniqueOrThrow({ where: { id: o.attempt!.id } })
    expect(row).toMatchObject({ state: 'APPROVED', cardLast4: '0000', authCode: 'SIM123' })
    expect(JSON.stringify(row)).not.toMatch(/(?<![A-Za-z0-9])\d{13,19}(?![A-Za-z0-9])/)
  })

  it('never records a tender as paid unless the attempt is APPROVED, matches the amount, and is used once', async () => {
    await saveTerminalConfig(db, { provider: 'simulator', environment: 'sandbox' })
    // no attempt on a terminal-driven register
    await expect(sale(undefined, 10000)).rejects.toThrow(/approved by the terminal/)
    // declined attempt
    const declined = await engine.charge({
      idempotencyKey: key(),
      orderRef: 'S',
      amountCents: 10001,
      expectedCardType: 'DEBIT'
    })
    expect(declined.status).toBe('DECLINED')
    await expect(sale(declined.attempt!.id, 10000)).rejects.toThrow(/not approved/)
    // approved attempt, wrong amount
    const ok = await engine.charge({
      idempotencyKey: key(),
      orderRef: 'S',
      amountCents: 10000,
      expectedCardType: 'DEBIT'
    })
    await expect(sale(ok.attempt!.id, 9000)).rejects.toThrow(/does not match/)
    // correct
    const tx = await sale(ok.attempt!.id, 10000)
    const tender = await db.transactionTender.findFirstOrThrow({ where: { transactionId: tx.id } })
    expect(tender).toMatchObject({
      paymentAttemptId: ok.attempt!.id,
      cardBrand: 'Visa',
      authCode: 'A1',
      emvAid: 'A000',
      terminalId: 'T1'
    })
    // reuse on another sale
    await expect(sale(ok.attempt!.id, 10000)).rejects.toThrow(/already recorded/)
  })

  it('Manual mode is unchanged: a card tender with only a reference still records', async () => {
    await saveTerminalConfig(db, { provider: 'manual', environment: 'sandbox' })
    const tx = await sale(undefined, 10000)
    expect(tx.totalCents).toBe(10000)
  })

  it('secrets are stored only as ciphertext and never reach the settings JSON or the view', async () => {
    await saveTerminalConfig(db, {
      provider: 'stripe',
      environment: 'sandbox',
      settings: { readerId: 'tmr_1', apiKey: 'rk_leak' },
      secrets: { apiKey: 'rk_test_SECRET123' }
    })
    const all = await db.setting.findMany()
    expect(JSON.stringify(all)).not.toContain('rk_test_SECRET123')
    expect(JSON.stringify(all)).not.toContain('rk_leak') // a secret key slipped into settings is dropped
    expect((await getSecrets(db, 'stripe')).apiKey).toBe('rk_test_SECRET123')
    const view = await getTerminalConfigView(db, false)
    expect(view.secretsSet).toEqual(['apiKey'])
    expect(JSON.stringify(view)).not.toContain('SECRET123')
    // blank secret keeps the stored one
    await saveTerminalConfig(db, {
      provider: 'stripe',
      environment: 'sandbox',
      secrets: { apiKey: '' }
    })
    expect((await getSecrets(db, 'stripe')).apiKey).toBe('rk_test_SECRET123')
  })

  it('migrates a legacy Moneris (V400c) install to Moneris Core and keeps its IP and port', async () => {
    await db.setting.upsert({
      where: { key: 'payment.provider' },
      update: { value: 'moneris' },
      create: { key: 'payment.provider', value: 'moneris' }
    })
    await db.setting.upsert({
      where: { key: 'payment.terminalIp' },
      update: { value: '10.0.0.5' },
      create: { key: 'payment.terminalIp', value: '10.0.0.5' }
    })
    await db.setting.upsert({
      where: { key: 'payment.terminalPort' },
      update: { value: '5000' },
      create: { key: 'payment.terminalPort', value: '5000' }
    })
    const v = await getTerminalConfigView(db, false)
    expect(v.provider).toBe('moneris_core')
    expect(v.settings).toMatchObject({ terminalIp: '10.0.0.5', terminalPort: '5000' })
  })
})
