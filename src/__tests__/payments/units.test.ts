/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import { describe, expect, it } from 'vitest'
import { toStripeAmount } from '../../main/payment/adapters/stripe'
import { toSquareMoney } from '../../main/payment/adapters/square'
import { toHelcimAmount } from '../../main/payment/adapters/helcim'
import { toCloverAmount } from '../../main/payment/adapters/clover'
import { toMonerisAmount } from '../../main/payment/adapters/monerisGo'
import {
  assertTransition,
  canTransition,
  IllegalTransitionError
} from '../../main/payment/core/stateMachine'
import { scrub, scrubToJson } from '../../main/payment/core/scrub'
import { encodeForm } from '../../main/payment/core/http'
import { createTerminalAdapter, isSimulatorAllowed } from '../../main/payment/registry'
import { migrateProviderName } from '../../main/payment/terminalConfig'
import { PROVIDER_CATALOG } from '../../shared/paymentCatalog'
import { NotImplementedYetError } from '../../main/payment/core/types'

describe('money: integer cents converted in exactly one function per adapter', () => {
  it('Stripe: cents (CAD smallest unit)', () => expect(toStripeAmount(1050)).toBe(1050))
  it('Square: integer amount + CAD', () =>
    expect(toSquareMoney(2610)).toEqual({ amount: 2610, currency: 'CAD' }))
  it('Helcim: decimal dollars as a number', () => {
    expect(toHelcimAmount(1050)).toBe(10.5)
    expect(toHelcimAmount(5)).toBe(0.05)
    expect(toHelcimAmount(12345)).toBe(123.45)
    expect(toHelcimAmount(7)).toBe(0.07)
  })
  it('Clover: integer cents', () => expect(toCloverAmount(2000)).toBe(2000))
  it('Moneris Go: string of cents, no decimal', () => {
    expect(toMonerisAmount(1050)).toBe('1050')
    expect(typeof toMonerisAmount(1)).toBe('string')
  })
  it.each([0, -1, 1.5, NaN])('every converter rejects %s', (bad) => {
    for (const f of [
      toStripeAmount,
      toSquareMoney,
      toHelcimAmount,
      toCloverAmount,
      toMonerisAmount
    ])
      expect(() => f(bad as number)).toThrow()
  })
  it('Helcim never produces float drift across every cent value up to $5', () => {
    for (let c = 1; c <= 500; c++) expect(Math.round(toHelcimAmount(c) * 100)).toBe(c)
  })
})

describe('state machine', () => {
  it('allows the documented transitions only', () => {
    expect(canTransition('PENDING', 'APPROVED')).toBe(true)
    expect(canTransition('PENDING', 'UNKNOWN')).toBe(true)
    expect(canTransition('UNKNOWN', 'APPROVED')).toBe(true)
    expect(canTransition('UNKNOWN', 'CANCELLED')).toBe(true)
    expect(canTransition('APPROVED', 'VOIDED')).toBe(true)
    expect(canTransition('APPROVED', 'REFUNDED')).toBe(true)
    expect(canTransition('DECLINED', 'APPROVED')).toBe(false)
    expect(canTransition('CANCELLED', 'APPROVED')).toBe(false)
    expect(canTransition('VOIDED', 'REFUNDED')).toBe(false)
    expect(canTransition('PENDING', 'VOIDED')).toBe(false)
    expect(() => assertTransition('DECLINED', 'APPROVED')).toThrow(IllegalTransitionError)
  })
})

describe('scrubbing raw provider responses', () => {
  it('drops card numbers, names, tokens and masks long digit runs', () => {
    const out = scrub({
      cardNumber: '4242424242424242',
      cardholderName: 'A B',
      api_token: 'x',
      cardTransaction: { last4: '4242', cardholder_name: 'A B', track2: '4242=2512' },
      note: 'paid with 4242424242424242',
      application_preferred_name: 'Visa Credit',
      authorization_code: 'AUTH99'
    }) as any
    expect(out.cardNumber).toBe('[scrubbed]')
    expect(out.cardholderName).toBe('[scrubbed]')
    expect(out.api_token).toBe('[scrubbed]')
    expect(out.cardTransaction.cardholder_name).toBe('[scrubbed]')
    expect(out.cardTransaction.track2).toBe('[scrubbed]')
    expect(out.cardTransaction.last4).toBe('4242')
    expect(out.note).toBe('paid with ************4242')
    expect(out.application_preferred_name).toBe('Visa Credit')
    expect(out.authorization_code).toBe('AUTH99')
    expect(scrubToJson({ a: 'x'.repeat(20000) }).length).toBeLessThan(8100)
  })
})

describe('form encoding (Stripe)', () => {
  it('encodes nested objects and arrays', () => {
    const f = new URLSearchParams(
      encodeForm({
        amount: 5,
        metadata: { vp_key: 'k' },
        allowed_payment_method_types: ['card_present', 'interac_present']
      })
    )
    expect(f.get('amount')).toBe('5')
    expect(f.get('metadata[vp_key]')).toBe('k')
    expect(f.getAll('allowed_payment_method_types[]')).toEqual(['card_present', 'interac_present'])
  })
})

describe('simulator can never run in a production build', () => {
  it('is refused when packaged or NODE_ENV=production', () => {
    expect(isSimulatorAllowed({ isPackaged: true, nodeEnv: 'development' })).toBe(false)
    expect(isSimulatorAllowed({ isPackaged: false, nodeEnv: 'production' })).toBe(false)
    expect(isSimulatorAllowed({ isPackaged: false, nodeEnv: 'development' })).toBe(true)
    expect(() => createTerminalAdapter('simulator', { simulatorAllowed: false })).toThrow(
      /not available/
    )
    expect(
      createTerminalAdapter('simulator', { simulatorAllowed: true }).capabilities().label
    ).toMatch(/SIMULATOR/)
  })
})

describe('existing config migrates', () => {
  it('maps legacy provider names', () => {
    expect(migrateProviderName('', true)).toBe('manual')
    expect(migrateProviderName('manual', true)).toBe('manual')
    expect(migrateProviderName('moneris', true)).toBe('moneris_core')
    expect(migrateProviderName('globalpayments', true)).toBe('global_payments')
    expect(migrateProviderName('mock', true)).toBe('simulator')
    expect(migrateProviderName('mock', false)).toBe('manual')
    expect(migrateProviderName('stripe', false)).toBe('stripe')
    expect(migrateProviderName('nonsense', false)).toBe('manual')
  })
})

describe('Phase 2 placeholders carry the full interface but refuse to run', () => {
  it.each(['moneris_core', 'global_payments', 'chase', 'td'])('%s', async (id) => {
    const a = createTerminalAdapter(id)
    expect((await a.testConnection()).connected).toBe(false)
    expect((await a.pair({})).message).toMatch(/Coming soon, contact Vantis/)
    await expect(
      a.startCharge({ idempotencyKey: 'x'.repeat(32), amountCents: 100, reference: 'r' })
    ).rejects.toBeInstanceOf(NotImplementedYetError)
    await expect(
      a.startRefund({
        idempotencyKey: 'x'.repeat(32),
        amountCents: 1,
        originalRef: 'o',
        originalAmountCents: 1,
        reference: 'r',
        cardPresent: false
      })
    ).rejects.toBeInstanceOf(NotImplementedYetError)
    expect(PROVIDER_CATALOG.find((p) => p.id === id)?.comingSoon).toBe(true)
  })
})

describe('catalog', () => {
  it('every Phase 1 provider documents its secret fields and none ask for a card number', () => {
    for (const p of PROVIDER_CATALOG)
      for (const f of p.fields) expect(f.key.toLowerCase()).not.toMatch(/pan|cardnumber|track|cvv/)
    expect(
      PROVIDER_CATALOG.find((p) => p.id === 'stripe')!.fields.find((f) => f.key === 'apiKey')!
        .secret
    ).toBe(true)
    expect(
      PROVIDER_CATALOG.find((p) => p.id === 'helcim')!.fields.find((f) => f.key === 'apiToken')!
        .secret
    ).toBe(true)
    expect(
      PROVIDER_CATALOG.find((p) => p.id === 'moneris_go')!.fields.find((f) => f.key === 'apiToken')!
        .secret
    ).toBe(true)
  })
})
