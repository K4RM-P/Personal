import { describe, it, expect } from 'vitest'
import {
  scrubText,
  scrubLogLines,
  scrubStructured,
  scrubDiagnostics,
  isSensitiveKey
} from '../main/support/scrubDiagnostics'

const ctx = {
  knownNames: [
    'Jane Doe',
    'Jane',
    'Doe',
    'Mohammed Al-Rashid',
    'Mohammed',
    'Al-Rashid',
    'Li Wei',
    'Wei'
  ]
}
const t = (s: string): string => scrubText(s, ctx).value

describe('scrubText', () => {
  it.each([
    ['email', 'sent to jane.doe+rx@example.co.uk ok', 'jane.doe+rx@example.co.uk'],
    ['plain phone', 'call 519-555-0100 now', '519-555-0100'],
    ['paren phone', 'phone (519) 555-0100.', '(519) 555-0100'],
    ['+1 phone', 'phone +1 (519) 555-0100', '555-0100'],
    ['+1 dashed', 'phone +1-519-555-0100', '519-555-0100'],
    ['dots', 'phone 519.555.0100', '555.0100'],
    ['bare 10 digits', 'phoneNormalized=5195550100', '5195550100'],
    ['1-800', 'dial 1-800-555-0100', '800-555-0100'],
    ['7 digit local', 'ext 555-0100 busy', '555-0100'],
    ['postal spaced', 'ship N2L 3G1 today', 'N2L 3G1'],
    ['postal compact lower', 'ship n2l3g1 today', 'n2l3g1'],
    ['postal dashed', 'ship K1A-0B1 today', 'K1A-0B1'],
    ['street', 'lives at 123 King Street West', '123 King Street'],
    ['street abbrev', 'addr: 45 Main St.', '45 Main St'],
    ['street w/ unit', 'addr 12 Maple Ave, Unit 4', '12 Maple Ave'],
    ['multi-word street', 'addr 5678 Old Mill Creek Road', '5678 Old Mill Creek Road'],
    ['PO box', 'mail PO Box 442', 'PO Box 442'],
    ['DIN', 'dispensed DIN 02241234', '02241234'],
    ['DIN colon', 'din: 02241234 filled', '02241234'],
    ['full name', 'Customer Jane Doe paid', 'Jane Doe'],
    ['name case-insens', 'JANE DOE paid', 'JANE'],
    ['hyphen name', 'balance for Mohammed Al-Rashid', 'Al-Rashid'],
    ['first name only', 'hello Jane!', 'Jane'],
    ['lowercase name', 'user wei did it', 'wei'],
    ['windows user path', 'C:\\Users\\JaneDoe\\AppData\\x', 'JaneDoe'],
    ['mac user path', '/Users/janed/Library/x', 'janed'],
    ['card number (luhn)', 'pan 4111 1111 1111 1111 x', '4111 1111 1111 1111']
  ])('redacts %s', (_label, input, secret) => {
    const out = t(input)
    expect(out).not.toContain(secret)
    expect(out).toMatch(/\[(email|phone|postal|address|name|number|card|user)\]|DIN \[redacted\]/)
  })

  it('redacts a bare 8-digit number only in customer/Rx context', () => {
    expect(t('Rx for customer ref 12345678')).not.toContain('12345678')
    expect(t('catalog batch 12345678 imported')).toContain('12345678')
  })

  it('redacts an 8-digit number once a name was redacted on the line', () => {
    expect(t('Jane picked up 87654321')).not.toContain('87654321')
  })

  describe('false-negative traps (must still be caught)', () => {
    it('phone glued to text', () => expect(t('tel:5195550100;x')).not.toContain('5195550100'))
    it('email in JSON quotes', () => expect(t('{"e":"a@b.ca"}')).not.toContain('a@b.ca'))
    it('name possessive', () => expect(t("Jane's tab")).not.toContain('Jane'))
    it('name adjacent to punctuation', () => expect(t('(Doe),Jane')).not.toMatch(/Doe|Jane/))
    it('multiple on one line', () => {
      const o = t('Jane Doe jane@x.ca 519-555-0100 N2L 3G1 123 King St')
      expect(o).not.toMatch(/Jane|Doe|jane@|519|N2L|123 King/)
    })
    it('address with directional', () => expect(t('200 Queen Street E')).not.toContain('200 Queen'))
    it('unit prefix form', () => expect(t('Apt 4 - 123 Main Street')).not.toContain('123 Main'))
  })

  describe('false-positive guard (must stay readable)', () => {
    it.each([
      ['ISO timestamp', '2026-07-29T12:34:56.789Z'],
      ['version', 'app 1.0.0 build 42'],
      ['sale event', '"type":"SALE_COMPLETED","totalCents":1250'],
      ['uuid', '7d1c9a52-3f0e-4b8e-8a6e-0d2f5c9b1e44'],
      ['non-Luhn long number', 'id 1234567890123'],
      ['decimal', 'took 12345678.5 ms']
    ])('%s unchanged', (_l, s) => {
      expect(t(s)).toBe(s)
    })
    it('does not mangle substrings of other words', () => {
      expect(t('Wherever the Weight goes')).toBe('Wherever the Weight goes')
    })
  })

  it('counts redactions', () => {
    expect(scrubText('a@b.ca and c@d.ca', ctx).redactions).toBe(2)
    expect(scrubText('nothing here', ctx).redactions).toBe(0)
  })
  it('works with no known names', () => {
    expect(scrubText('Jane 519-555-0100', { knownNames: [] }).value).toBe('Jane [phone]')
  })
  it('does not break on regex metacharacters in names', () => {
    expect(scrubText('O.Brien (x)', { knownNames: ['O.Brien (x)'] }).value).toBe('[name]')
  })
})

describe('structured scrubbing', () => {
  it('flags sensitive keys', () => {
    for (const k of [
      'customerName',
      'firstName',
      'last_name',
      'fullName',
      'phone',
      'phoneNormalized',
      'email',
      'address',
      'postalCode',
      'ledgerEntries',
      'balanceCents',
      'tabBalance',
      'creditLimit',
      'din',
      'notes'
    ])
      expect(isSensitiveKey(k), k).toBe(true)
    for (const k of [
      'deviceName',
      'driveName',
      'appVersion',
      'state',
      'sizeBytes',
      'lastBackup',
      'status'
    ])
      expect(isSensitiveKey(k), k).toBe(false)
  })

  it('redacts sensitive keys wholesale, including nested objects and arrays', () => {
    const { value, redactions } = scrubStructured(
      {
        appVersion: '1.2.3',
        deviceName: 'FRONT-COUNTER',
        customer: { id: 5, name: 'Whoever' },
        ledgerEntries: [{ amountCents: 500, note: 'x' }],
        balanceCents: 1200,
        nested: { phone: '519 555 0100', ok: 'fine' }
      },
      ctx
    )
    expect(value).toEqual({
      appVersion: '1.2.3',
      deviceName: 'FRONT-COUNTER',
      customer: { id: '[redacted]', name: '[redacted]' },
      ledgerEntries: '[redacted]',
      balanceCents: '[redacted]',
      nested: { phone: '[redacted]', ok: 'fine' }
    })
    expect(redactions).toBeGreaterThanOrEqual(5)
  })

  it('text-scrubs free strings under innocuous keys', () => {
    const { value } = scrubStructured({ error: 'failed for jane@x.ca at 123 King St' }, ctx)
    expect(JSON.stringify(value)).not.toMatch(/jane@|123 King/)
  })

  it('keeps non-sensitive primitives untouched', () => {
    const input = { a: 1, b: true, c: null, d: 'ok', e: [1, 2] }
    expect(scrubStructured(input, ctx).value).toEqual(input)
  })
})

describe('log lines', () => {
  it('scrubs JSON log lines structurally and as text', () => {
    const line = JSON.stringify({
      timestamp: '2026-07-29T10:00:00Z',
      type: 'ERROR',
      customerName: 'Somebody Unlisted',
      message: 'failed for Jane Doe 519-555-0100'
    })
    const [out] = scrubLogLines([line], ctx).value
    expect(out).not.toMatch(/Somebody|Jane|Doe|519/)
    expect(out).toContain('"type":"ERROR"')
    expect(out).toContain('2026-07-29T10:00:00Z')
  })
  it('scrubs tab/credit details in log lines', () => {
    const line = JSON.stringify({
      type: 'CREDIT',
      ledgerEntries: [{ balance: 900 }],
      balanceCents: 900,
      customerId: 4
    })
    const [out] = scrubLogLines([line], ctx).value
    expect(out).not.toMatch(/\b900\b/)
  })
  it('handles non-JSON and malformed lines', () => {
    const out = scrubLogLines(['plain Jane line', '{not json Jane}', ''], ctx).value
    expect(out[0]).toBe('plain [name] line')
    expect(out[1]).toBe('{not json [name]}')
    expect(out[2]).toBe('')
  })
})

describe('scrubDiagnostics', () => {
  it('scrubs both halves and sums redactions', () => {
    const r = scrubDiagnostics(
      {
        structured: { appVersion: '1', customerName: 'x' },
        logLines: ['Jane called 519-555-0100']
      },
      ctx
    )
    expect(r.structured).toEqual({ appVersion: '1', customerName: '[redacted]' })
    expect(r.logLines[0]).toBe('[name] called [phone]')
    expect(r.redactions).toBe(3)
  })
})
