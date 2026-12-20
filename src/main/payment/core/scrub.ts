/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
/**
 * Scrubs raw provider responses before they are persisted or logged.
 *
 * Policy: the POS never stores a full card number, track data, CVV, PIN block,
 * cardholder name or any secret/token. Anything whose KEY looks sensitive is dropped,
 * and any long digit run that could be a PAN in a VALUE is masked to its last 4.
 */
const SENSITIVE_KEY =
  /(^|_|\b)(pan|track\d?|cvv|cvc|cvv2|pin|pinblock|pin_block|cardnumber|card_number|number|cardholder|cardholder_?name|cardholdername|name|secret|token|password|api_?key|apitoken|authorization|signature|email|receipt_?email|ksn|emv_?auth_?data|fingerprint|first6|bin)(_|$|\b)/i

/** Keys that look sensitive by pattern but are explicitly safe and wanted. */
const ALLOW_KEYS = new Set([
  'last4',
  'last_4',
  'maskedpan',
  'application_preferred_name',
  'dedicated_file_name',
  'applicationidentifier',
  'application_identifier',
  'authorization_code',
  'authorization_response_code',
  'authcode',
  'auth_code',
  'auth_result_code',
  'cardtype',
  'card_type',
  'card_brand',
  'brand',
  'tokenless'
])

const PAN_RUN = /\b\d{12,19}\b/g

function maskPanRuns(s: string): string {
  return s.replace(PAN_RUN, (m) => `${'*'.repeat(m.length - 4)}${m.slice(-4)}`)
}

export function scrub(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[depth]'
  if (value == null) return value
  if (typeof value === 'string') return maskPanRuns(value)
  if (typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const lk = k.toLowerCase()
    if (!ALLOW_KEYS.has(lk) && SENSITIVE_KEY.test(k)) {
      out[k] = '[scrubbed]'
      continue
    }
    out[k] = scrub(v, depth + 1)
  }
  return out
}

/** Keep stored raw JSON bounded. */
export function scrubToJson(value: unknown, maxLen = 8000): string {
  const s = JSON.stringify(scrub(value))
  return s.length > maxLen ? s.slice(0, maxLen) + '…[truncated]' : s
}
