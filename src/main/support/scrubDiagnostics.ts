/**
 * Privacy scrubber for support diagnostics. Pure. Applied to structured diagnostics AND to
 * free-text log lines BEFORE anything leaves the machine. Policy: be conservative — when
 * unsure, redact. The user's own typed description is deliberately NOT scrubbed (it is theirs).
 */

export interface ScrubContext {
  /** Names from the Customer table (first, last, full) built at collection time. */
  knownNames: string[]
}

export interface ScrubResult<T> {
  value: T
  redactions: number
}

const SENSITIVE_KEY_TOKENS = new Set([
  'customer',
  'patient',
  'client',
  'phone',
  'email',
  'address',
  'street',
  'postal',
  'zip',
  'dob',
  'birth',
  'birthdate',
  'ledger',
  'balance',
  'tab',
  'tabs',
  'credit',
  'debt',
  'loyalty',
  'points',
  'din',
  'notes',
  'note'
])

/** Splits camelCase/snake_case/kebab keys into lowercase tokens. */
function keyTokens(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

export function isSensitiveKey(key: string): boolean {
  const tokens = keyTokens(key)
  if (tokens.some((t) => SENSITIVE_KEY_TOKENS.has(t))) return true
  // first/last/full + name (but not deviceName / driveName)
  for (let i = 1; i < tokens.length; i++) {
    if (
      tokens[i] === 'name' &&
      ['first', 'last', 'full', 'given', 'family'].includes(tokens[i - 1])
    )
      return true
  }
  return false
}

const CUSTOMER_CONTEXT =
  /\b(customer|patient|client|rx|prescription|tab|ledger|credit|balance|debt|loyalty|pickup|dispens\w*|blister)\b/i

const EMAIL_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g
const POSTAL_RE = /\b[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z][ -]?\d[ABCEGHJ-NPRSTV-Z]\d\b/gi
// +1 (519) 555-0100, (519) 555-0100, 519-555-0100, 519.555.0100, 5195550100, 1-800-555-0100, 555-0100
const PHONE_RE =
  /(?<![\w])(?:\+?1[\s.-]?)?(?:\(\s*\d{3}\s*\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)|(?<![\d-])\d{3}[\s.-]\d{4}(?!\d)/g
const STREET_SUFFIX =
  'Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Boulevard|Blvd|Lane|Ln|Court|Ct|Crescent|Cres|Way|Place|Pl|Trail|Terrace|Circle|Cir|Highway|Hwy|Parkway|Pkwy|Line|Sideroad|Square|Sq|Gate|Mews|Row|Close'
const ADDRESS_RE = new RegExp(
  `(?:\\b(?:Apt|Unit|Suite|Ste|#)\\s*\\w+\\s*[-,]\\s*)?\\b\\d{1,6}[A-Za-z]?\\s+(?:[A-Za-z0-9.'’-]+\\s+){0,4}?(?:${STREET_SUFFIX})\\b\\.?(?:\\s*(?:N|S|E|W|NE|NW|SE|SW)\\b\\.?)?(?:\\s*,?\\s*(?:Apt|Unit|Suite|Ste|#)\\s*\\w+)?`,
  'gi'
)
const PO_BOX_RE = /\bP\.?\s?O\.?\s*Box\s*\d+\b/gi
const DIN_RE = /\bDIN\b[\s:=#"'\\]*\d{6,8}\b/gi
const EIGHT_DIGIT_RE = /(?<![\d.])\d{8}(?![\d.])/g
const CARD_RE = /(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g
const USER_PATH_RE = /([\\/]Users[\\/]|[\\/]home[\\/])[^\\/\s"']+/gi

function luhn(digits: string): boolean {
  let sum = 0
  let alt = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48
    if (alt) {
      n *= 2
      if (n > 9) n -= 9
    }
    sum += n
    alt = !alt
  }
  return sum % 10 === 0
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Builds one alternation regex from every full name and name token (len >= 3). */
export function buildNameRegex(names: string[]): RegExp | null {
  const set = new Set<string>()
  for (const raw of names) {
    const full = raw.trim().replace(/\s+/g, ' ')
    if (full.length >= 3) set.add(full)
    for (const tok of full.split(/[\s,]+/)) {
      if (tok.replace(/[^A-Za-z\u00C0-\u024F]/g, '').length >= 3) set.add(tok)
    }
  }
  if (set.size === 0) return null
  const parts = [...set].sort((a, b) => b.length - a.length).map(escapeRegExp)
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${parts.join('|')})(?![\\p{L}\\p{N}])`, 'giu')
}

function replaceCounting(
  text: string,
  re: RegExp,
  replacement: string | ((m: string) => string),
  counter: { n: number }
): string {
  return text.replace(re, (m) => {
    const r = typeof replacement === 'string' ? replacement : replacement(m)
    if (r !== m) counter.n++
    return r
  })
}

function scrubTextInternal(text: string, nameRe: RegExp | null, counter: { n: number }): string {
  let out = text
  out = replaceCounting(out, EMAIL_RE, '[email]', counter)
  out = replaceCounting(out, USER_PATH_RE, (m) => m.replace(/[^\\/]+$/, '[user]'), counter)
  // Cards before phones so a PAN isn't half-eaten as a phone number.
  out = replaceCounting(out, CARD_RE, (m) => (luhn(m.replace(/\D/g, '')) ? '[card]' : m), counter)
  out = replaceCounting(out, DIN_RE, 'DIN [redacted]', counter)
  // Phones and postal codes first so the address pattern (digits + words + suffix) can't swallow them.
  out = replaceCounting(out, PHONE_RE, '[phone]', counter)
  out = replaceCounting(out, POSTAL_RE, '[postal]', counter)
  out = replaceCounting(out, ADDRESS_RE, '[address]', counter)
  out = replaceCounting(out, PO_BOX_RE, '[address]', counter)
  if (nameRe) out = replaceCounting(out, nameRe, '[name]', counter)
  // A bare 8-digit number (possible DIN) in customer/Rx context is redacted too.
  if (CUSTOMER_CONTEXT.test(text) || out.includes('[name]')) {
    out = replaceCounting(out, EIGHT_DIGIT_RE, '[number]', counter)
  }
  return out
}

/** Scrub a single free-text string (log line, error message). */
export function scrubText(text: string, ctx: ScrubContext): ScrubResult<string> {
  const counter = { n: 0 }
  const value = scrubTextInternal(text, buildNameRegex(ctx.knownNames), counter)
  return { value, redactions: counter.n }
}

function scrubValue(
  value: unknown,
  nameRe: RegExp | null,
  counter: { n: number },
  forceRedact: boolean
): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') {
    if (forceRedact && value.length > 0) {
      counter.n++
      return '[redacted]'
    }
    return scrubTextInternal(value, nameRe, counter)
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    if (forceRedact) {
      counter.n++
      return '[redacted]'
    }
    return value
  }
  if (typeof value === 'boolean') return value
  if (Array.isArray(value)) {
    if (forceRedact && value.length > 0) {
      counter.n++
      return '[redacted]'
    }
    return value.map((v) => scrubValue(v, nameRe, counter, false))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const sensitive = isSensitiveKey(k)
      // Customer-ish container objects (e.g. { customer: {...} }) are redacted wholesale.
      out[k] = scrubValue(v, nameRe, counter, sensitive || forceRedact)
    }
    return out
  }
  return value
}

/** Scrub arbitrary structured diagnostics (sensitive keys redacted; every string text-scrubbed). */
export function scrubStructured<T>(value: T, ctx: ScrubContext): ScrubResult<T> {
  const counter = { n: 0 }
  const out = scrubValue(value, buildNameRegex(ctx.knownNames), counter, false) as T
  return { value: out, redactions: counter.n }
}

/** Scrub log lines: JSON lines are scrubbed structurally first, then every line as text. */
export function scrubLogLines(lines: string[], ctx: ScrubContext): ScrubResult<string[]> {
  const counter = { n: 0 }
  const nameRe = buildNameRegex(ctx.knownNames)
  const out = lines.map((line) => {
    let working = line
    const trimmed = line.trim()
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed)
        working = JSON.stringify(scrubValue(parsed, nameRe, counter, false))
      } catch {
        // not JSON — fall through to text scrubbing
      }
    }
    return scrubTextInternal(working, nameRe, counter)
  })
  return { value: out, redactions: counter.n }
}

export interface DiagnosticsToScrub {
  structured: Record<string, unknown>
  logLines: string[]
}

/**
 * Scrubs structured diagnostics and log lines together.
 * Returns the scrubbed copies plus how many things were redacted.
 */
export function scrubDiagnostics(
  input: DiagnosticsToScrub,
  ctx: ScrubContext
): { structured: Record<string, unknown>; logLines: string[]; redactions: number } {
  const s = scrubStructured(input.structured, ctx)
  const l = scrubLogLines(input.logLines, ctx)
  return { structured: s.value, logLines: l.value, redactions: s.redactions + l.redactions }
}
