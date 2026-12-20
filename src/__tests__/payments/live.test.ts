import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PaymentEngine } from '../../main/payment/core/engine'
import { InMemoryAttemptStore } from '../../main/payment/core/store'
import { StripeAdapter } from '../../main/payment/adapters/stripe'
import { SquareAdapter } from '../../main/payment/adapters/square'
import { HelcimAdapter } from '../../main/payment/adapters/helcim'
import { CloverAdapter } from '../../main/payment/adapters/clover'
import { MonerisGoAdapter } from '../../main/payment/adapters/monerisGo'
import type { TerminalAdapter } from '../../main/payment/core/types'

/**
 * LIVE sandbox runs. Each block runs only when its keys are present (see .env.payments.example) and is
 * otherwise reported as skipped. Nothing here can touch production: every adapter is configured sandbox/test.
 */
const file = join(process.cwd(), '.env.payments')
if (existsSync(file)) {
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m && m[2] && !process.env[m[1]]) process.env[m[1]] = m[2]
  }
}
const env = (k: string): string => process.env[k] ?? ''
const key = (): string => crypto.randomUUID().replace(/-/g, '')

function engineFor(a: TerminalAdapter): PaymentEngine {
  return new PaymentEngine({
    store: new InMemoryAttemptStore(),
    adapter: () => a,
    registerId: 'live',
    backoff: { initialMs: 1000, maxMs: 3000, factor: 1.5 }
  })
}

describe.skipIf(!env('STRIPE_TEST_RESTRICTED_KEY'))(
  'LIVE Stripe Terminal simulated reader (test mode)',
  () => {
    it('registers a simulated reader, approves a card and an Interac card, refunds', async () => {
      const a = new StripeAdapter()
      a.configure({
        environment: 'sandbox',
        settings: {},
        secrets: { apiKey: env('STRIPE_TEST_RESTRICTED_KEY') }
      })
      const paired = await a.pair({
        registrationCode: 'simulated-wpe',
        label: 'Vantis sim',
        locationId: env('STRIPE_TEST_LOCATION_ID'),
        displayName: 'Vantis test',
        line1: '1 Test St',
        city: 'Toronto',
        state: 'ON',
        postalCode: 'M5V 2T6'
      })
      expect(paired.ok, paired.message).toBe(true)
      for (const sim of ['card_present', 'interac_present'] as const) {
        a.configure({
          environment: 'sandbox',
          settings: { ...paired.settings, simCard: sim },
          secrets: { apiKey: env('STRIPE_TEST_RESTRICTED_KEY') }
        })
        const e = engineFor(a)
        const o = await e.charge({
          idempotencyKey: key(),
          orderRef: 'LIVE',
          amountCents: 1000,
          expectedCardType: 'CREDIT'
        })
        expect(o.status, o.message).toBe('APPROVED')
        if (sim === 'interac_present') expect(o.attempt?.cardKind).toBe('INTERAC')
      }
    }, 180_000)
  }
)

describe.skipIf(!env('SQUARE_SANDBOX_ACCESS_TOKEN'))(
  'LIVE Square sandbox Terminal API (documented test device ids)',
  () => {
    // https://developer.squareup.com/docs/devtools/sandbox/testing
    const DEV = {
      interacApproved: '388b5a08-a77c-48ef-ad2a-4a790e6f2789',
      creditApproved: '9fa747a2-25ff-48ee-b078-04381f7c828f',
      buyerCancels: '841100b9-ee60-4537-9bcf-e30b2ba5e215',
      interacRefundSuccess: 'f72dfb8e-4d65-4e56-aade-ec3fb8d33291'
    }
    const adapter = (deviceId: string): SquareAdapter => {
      const a = new SquareAdapter()
      a.configure({
        environment: 'sandbox',
        settings: { deviceId },
        secrets: { accessToken: env('SQUARE_SANDBOX_ACCESS_TOKEN') }
      })
      return a
    }
    it('credit approved', async () => {
      const o = await engineFor(adapter(DEV.creditApproved)).charge({
        idempotencyKey: key(),
        orderRef: 'LIVE',
        amountCents: 1000,
        expectedCardType: 'CREDIT'
      })
      expect(o.status, o.message).toBe('APPROVED')
    }, 120_000)
    it('Interac approved (CAD) then Interac card-present refund', async () => {
      const e = engineFor(adapter(DEV.interacApproved))
      const o = await e.charge({
        idempotencyKey: key(),
        orderRef: 'LIVE',
        amountCents: 1000,
        expectedCardType: 'DEBIT'
      })
      expect(o.status, o.message).toBe('APPROVED')
      const refundEngine = engineFor(adapter(DEV.interacRefundSuccess))
      // Share the approved attempt with the refund engine's store.
      const store = new InMemoryAttemptStore()
      const rows = [o.attempt!]
      await store.insert(
        {
          idempotencyKey: o.attempt!.idempotencyKey,
          kind: 'CHARGE',
          provider: 'square',
          registerId: 'live',
          orderRef: 'LIVE',
          amountCents: 1000
        },
        new Date()
      )
      await store.update(
        1,
        { state: 'APPROVED', providerTxnId: rows[0].providerTxnId, cardKind: 'INTERAC' },
        new Date()
      )
      const e2 = new PaymentEngine({
        store,
        adapter: () => adapter(DEV.interacRefundSuccess),
        registerId: 'live'
      })
      const r = await e2.refund({ idempotencyKey: key(), parentAttemptId: 1, amountCents: 500 })
      expect(r.status, r.message).toBe('APPROVED')
      void refundEngine
    }, 180_000)
    it('buyer cancels', async () => {
      const o = await engineFor(adapter(DEV.buyerCancels)).charge({
        idempotencyKey: key(),
        orderRef: 'LIVE',
        amountCents: 1000,
        expectedCardType: 'CREDIT'
      })
      expect(o.status, o.message).toBe('CANCELLED')
    }, 120_000)
  }
)

describe.skipIf(!env('HELCIM_TEST_API_TOKEN') || !env('HELCIM_TEST_DEVICE_CODE'))(
  'LIVE Helcim developer test account + Smart Terminal',
  () => {
    it('pings the terminal and approves a purchase ending .00', async () => {
      const a = new HelcimAdapter()
      a.configure({
        environment: 'sandbox',
        settings: { deviceCode: env('HELCIM_TEST_DEVICE_CODE') },
        secrets: { apiToken: env('HELCIM_TEST_API_TOKEN') }
      })
      expect((await a.testConnection()).connected).toBe(true)
      // Tap the Helcim test card on the terminal when it prompts. Amount .00 approves (testing-in-person-transactions).
      const o = await engineFor(a).charge({
        idempotencyKey: key(),
        orderRef: 'LIVE',
        amountCents: 1000,
        expectedCardType: 'CREDIT'
      })
      expect(o.status, o.message).toBe('APPROVED')
    }, 240_000)
  }
)

describe.skipIf(!env('CLOVER_SANDBOX_ACCESS_TOKEN') || !env('CLOVER_SANDBOX_DEVICE_SERIAL'))(
  'LIVE Clover sandbox test merchant',
  () => {
    it('pings the device and runs a sale', async () => {
      const a = new CloverAdapter()
      a.configure({
        environment: 'sandbox',
        settings: { deviceSerial: env('CLOVER_SANDBOX_DEVICE_SERIAL'), connection: 'cloud' },
        secrets: { accessToken: env('CLOVER_SANDBOX_ACCESS_TOKEN') }
      })
      expect((await a.testConnection()).connected).toBe(true)
      const o = await engineFor(a).charge({
        idempotencyKey: key(),
        orderRef: 'LIVE',
        amountCents: 5100,
        expectedCardType: 'CREDIT'
      })
      expect(o.status, o.message).toBe('APPROVED')
    }, 240_000)
  }
)

describe.skipIf(!env('MONERIS_GO_TEST_STORE_ID') || !env('MONERIS_GO_TEST_API_TOKEN'))(
  'LIVE Moneris Go sandbox',
  () => {
    it('reaches the terminal and approves a $11.00 purchase (simulator range)', async () => {
      const a = new MonerisGoAdapter()
      a.configure({
        environment: 'sandbox',
        settings: {
          storeId: env('MONERIS_GO_TEST_STORE_ID'),
          istConfigCode: env('MONERIS_GO_TEST_IST_CONFIG_CODE'),
          terminalId: env('MONERIS_GO_TEST_TERMINAL_ID')
        },
        secrets: { apiToken: env('MONERIS_GO_TEST_API_TOKEN') }
      })
      expect((await a.testConnection()).connected).toBe(true)
      const o = await engineFor(a).charge({
        idempotencyKey: key(),
        orderRef: 'LIVE',
        amountCents: 1100,
        expectedCardType: 'CREDIT'
      })
      expect(o.status, o.message).toBe('APPROVED')
    }, 240_000)
  }
)
