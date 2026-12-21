/** Customer and tab balance import: column mapping and row validation (pure). */

export const IMPORT_FIELDS = [
  { id: 'firstName', label: 'First name' },
  { id: 'lastName', label: 'Last name' },
  { id: 'phone', label: 'Phone' },
  { id: 'email', label: 'Email' },
  { id: 'balance', label: 'Current tab balance' },
  { id: 'notes', label: 'Notes' }
] as const

export type ImportField = (typeof IMPORT_FIELDS)[number]['id']
/** Field -> zero-based column number in the file. */
export type ImportMapping = Partial<Record<ImportField, number>>

export const TEMPLATE_HEADERS = [
  'first name',
  'last name',
  'phone',
  'email',
  'current tab balance',
  'notes'
]
export const TEMPLATE_CSV = `${TEMPLATE_HEADERS.join(',')}\r\nJane,Sample,416-555-0134,jane@example.com,12.50,Delete this sample row\r\n`

const ALIASES: Record<ImportField, string[]> = {
  firstName: ['firstname', 'first', 'givenname'],
  lastName: ['lastname', 'last', 'surname', 'familyname'],
  phone: ['phone', 'phonenumber', 'telephone', 'mobile', 'cell'],
  email: ['email', 'emailaddress'],
  balance: ['currenttabbalance', 'tabbalance', 'balance', 'amountowing', 'owing'],
  notes: ['notes', 'note', 'comments']
}

export function guessMapping(headers: string[]): ImportMapping {
  const norm = headers.map((h) => h.toLowerCase().replace(/[^a-z]/g, ''))
  const mapping: ImportMapping = {}
  for (const { id } of IMPORT_FIELDS) {
    const i = norm.findIndex((h) => ALIASES[id].includes(h))
    if (i >= 0) mapping[id] = i
  }
  return mapping
}

export const phoneDigits = (phone: string): string => {
  const d = phone.replace(/\D/g, '')
  return d.length === 11 && d.startsWith('1') ? d.slice(1) : d
}

/**
 * "12.50", "$1,204.00", "-5", "(5.00)" -> integer cents, without floating point.
 * Blank is 0. Anything else (including more than two decimals) is null.
 */
export function parseBalanceCents(raw: string): number | null {
  let s = raw.trim()
  if (!s) return 0
  let sign = 1
  if (/^\(.*\)$/.test(s)) {
    sign = -1
    s = s.slice(1, -1)
  }
  s = s.replace(/[$,\s]/g, '')
  if (s.startsWith('-')) {
    sign = -sign
    s = s.slice(1)
  }
  const m = /^(\d{0,9})(?:\.(\d{0,2}))?$/.exec(s)
  if (!m || (!m[1] && !m[2])) return null
  const cents = Number(m[1] || 0) * 100 + Number((m[2] ?? '').padEnd(2, '0'))
  return cents === 0 ? 0 : sign * cents
}

export interface ImportRow {
  /** Row number as the spreadsheet shows it (the header is row 1). */
  rowNumber: number
  firstName: string
  lastName: string
  phone: string
  email: string
  notes: string
  /** Positive means the customer owes the pharmacy. */
  balanceCents: number
  errors: string[]
}

export interface ExistingContact {
  phoneNormalized: string | null
  email: string | null
}

/** Rows with any error are left out of the import. */
export function validateImportRows(
  dataRows: string[][],
  mapping: ImportMapping,
  existing: ExistingContact[]
): ImportRow[] {
  const knownPhones = new Set(existing.map((c) => phoneDigits(c.phoneNormalized ?? '')).filter(Boolean))
  const knownEmails = new Set(existing.map((c) => c.email?.trim().toLowerCase()).filter(Boolean))
  const seenPhones = new Map<string, number>()
  const seenEmails = new Map<string, number>()

  return dataRows.map((cells, i) => {
    const get = (f: ImportField): string => {
      const col = mapping[f]
      return col === undefined ? '' : (cells[col] ?? '').trim()
    }
    const rowNumber = i + 2
    const errors: string[] = []
    const firstName = get('firstName')
    const lastName = get('lastName')
    const phone = get('phone')
    const email = get('email')
    if (!firstName && !lastName) errors.push('Missing a name.')

    const digits = phoneDigits(phone)
    if (phone && (digits.length !== 10 || /[a-z]/i.test(phone)))
      errors.push('Phone number is not valid. Use 10 digits.')
    else if (digits) {
      if (knownPhones.has(digits)) errors.push('A customer with this phone number already exists.')
      else if (seenPhones.has(digits))
        errors.push(`Same phone number as row ${seenPhones.get(digits)}.`)
    }

    const mail = email.toLowerCase()
    if (mail) {
      if (knownEmails.has(mail)) errors.push('A customer with this email already exists.')
      else if (seenEmails.has(mail)) errors.push(`Same email as row ${seenEmails.get(mail)}.`)
    }

    const balanceCents = parseBalanceCents(get('balance'))
    if (balanceCents === null) errors.push('Tab balance is not a number.')

    if (errors.length === 0) {
      if (digits) seenPhones.set(digits, rowNumber)
      if (mail) seenEmails.set(mail, rowNumber)
    }
    return {
      rowNumber,
      firstName,
      lastName,
      phone,
      email,
      notes: get('notes'),
      balanceCents: balanceCents ?? 0,
      errors
    }
  })
}

export interface ImportFileDTO {
  fileName: string
  headers: string[]
  sample: string[][]
  rowCount: number
  mapping: ImportMapping
}

export interface ImportPreviewDTO {
  rows: ImportRow[]
  total: number
  ready: number
  problems: ImportRow[]
  owedCents: number
}

export interface ImportResultDTO {
  batchId: number
  customers: number
  balances: number
  skipped: number
  owedCents: number
}

export interface ImportUndoDTO {
  removed: number
  kept: number
}
