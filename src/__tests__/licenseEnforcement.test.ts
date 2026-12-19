import { describe, it, expect, afterEach } from 'vitest'
import {
  ALL_LICENSE_ACTIONS,
  isLicenseActionAllowed,
  isLicenseRestrictedError,
  friendlyErrorMessage,
  LICENSE_RESTRICTED_MESSAGE,
  type LicenseAction
} from '../shared/license'
import { SaleTracker, SALE_IN_PROGRESS_TTL_MS } from '../main/license/saleTracker'
import {
  assertLicenseAllows,
  setLicenseService,
  LicenseRestrictedError
} from '../main/license/licenseRuntime'
import { saleTracker } from '../main/license/saleTracker'
import type { LicenseService } from '../main/license/licenseService'

describe('isLicenseActionAllowed matrix', () => {
  const inSale: LicenseAction[] = ['sale.begin', 'sale.complete', 'payment.take', 'tab.charge']
  for (const state of ['active', 'grace'] as const) {
    it(`${state}: everything allowed, in or out of a sale`, () => {
      for (const a of ALL_LICENSE_ACTIONS) {
        expect(isLicenseActionAllowed(state, a, { saleInProgress: false })).toBe(true)
        expect(isLicenseActionAllowed(state, a, { saleInProgress: true })).toBe(true)
      }
    })
  }
  it('restricted, no sale: every guarded action blocked', () => {
    for (const a of ALL_LICENSE_ACTIONS) {
      expect(isLicenseActionAllowed('restricted', a, { saleInProgress: false })).toBe(false)
    }
  })
  it("restricted, sale in progress: only that sale's own steps pass", () => {
    for (const a of ALL_LICENSE_ACTIONS) {
      expect(isLicenseActionAllowed('restricted', a, { saleInProgress: true })).toBe(
        inSale.includes(a)
      )
    }
    // refunds and catalogue changes are never part of finishing a sale
    expect(isLicenseActionAllowed('restricted', 'refund', { saleInProgress: true })).toBe(false)
    expect(isLicenseActionAllowed('restricted', 'catalog.edit', { saleInProgress: true })).toBe(
      false
    )
    expect(isLicenseActionAllowed('restricted', 'catalog.import', { saleInProgress: true })).toBe(
      false
    )
  })
})

describe('SaleTracker', () => {
  it('tracks begin/end and fires idle listeners on end only', () => {
    const t = 0
    const s = new SaleTracker(() => t)
    let idle = 0
    s.onIdle(() => idle++)
    expect(s.isInProgress()).toBe(false)
    s.end()
    expect(idle).toBe(0)
    s.begin()
    expect(s.isInProgress()).toBe(true)
    s.end()
    expect(s.isInProgress()).toBe(false)
    expect(idle).toBe(1)
  })
  it('expires a stuck flag after the TTL, refreshable by heartbeat', () => {
    let t = 0
    const s = new SaleTracker(() => t)
    s.begin()
    t = SALE_IN_PROGRESS_TTL_MS - 1
    expect(s.isInProgress()).toBe(true)
    s.begin() // heartbeat
    t += SALE_IN_PROGRESS_TTL_MS - 1
    expect(s.isInProgress()).toBe(true)
    t += 2
    expect(s.isInProgress()).toBe(false)
  })
})

describe('assertLicenseAllows (main-process guard)', () => {
  const fake = (state: string): LicenseService =>
    ({ getStatus: () => ({ state }) }) as unknown as LicenseService
  afterEach(() => {
    setLicenseService(null)
    saleTracker.end()
  })
  it('fails open when no service is running', () => {
    expect(() => assertLicenseAllows('sale.complete')).not.toThrow()
  })
  it('throws a typed LICENSE_RESTRICTED error when restricted', () => {
    setLicenseService(fake('restricted'))
    expect(() => assertLicenseAllows('refund')).toThrow(LicenseRestrictedError)
    try {
      assertLicenseAllows('catalog.edit')
    } catch (e) {
      expect(isLicenseRestrictedError(e)).toBe(true)
      expect((e as Error).message).toContain('read-only mode')
      expect((e as Error).message.toLowerCase()).not.toContain('locked')
      // survives Electron's IPC wrapping
      const wrapped = new Error(`Error invoking remote method 'x': Error: ${(e as Error).message}`)
      expect(isLicenseRestrictedError(wrapped)).toBe(true)
      expect(friendlyErrorMessage(wrapped)).toBe(LICENSE_RESTRICTED_MESSAGE)
    }
  })
  it('lets an in-progress sale finish when state flips to restricted mid-sale', () => {
    setLicenseService(fake('active'))
    saleTracker.begin()
    setLicenseService(fake('restricted'))
    expect(() => assertLicenseAllows('payment.take')).not.toThrow()
    expect(() => assertLicenseAllows('sale.complete')).not.toThrow()
    expect(() => assertLicenseAllows('refund')).toThrow()
    saleTracker.end()
    // the NEXT sale is blocked
    expect(() => assertLicenseAllows('sale.begin')).toThrow()
    expect(() => assertLicenseAllows('sale.complete')).toThrow()
  })
  it('never restricts in grace', () => {
    setLicenseService(fake('grace'))
    for (const a of ALL_LICENSE_ACTIONS) expect(() => assertLicenseAllows(a)).not.toThrow()
  })
})
