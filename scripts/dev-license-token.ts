/**
 * Dev-only: mint a license token signed with the local DEV private key so the POS can be
 * exercised without the portal. Usage:
 *   npx tsx scripts/dev-license-token.ts <deviceId> [active|grace|restricted] [reason] [days=7]
 * Key file (gitignored): .local/dev-license-private.pkcs8.b64  (base64 PKCS8 DER, Ed25519)
 */
import { createPrivateKey, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'

const [deviceId, state = 'active', reason = 'ok', days = '7'] = process.argv.slice(2)
if (!deviceId) {
  console.error('usage: dev-license-token.ts <deviceId> [state] [reason] [days]')
  process.exit(1)
}
const key = createPrivateKey({
  key: Buffer.from(readFileSync('.local/dev-license-private.pkcs8.b64', 'utf8').trim(), 'base64'),
  format: 'der',
  type: 'pkcs8'
})
const b64u = (b: Buffer | string): string => Buffer.from(b).toString('base64url')
const iat = Math.floor(Date.now() / 1000)
const payload: Record<string, unknown> = {
  org: '00000000-0000-0000-0000-000000000000',
  dev: deviceId,
  state,
  reason,
  iat,
  exp: iat + Number(days) * 86400
}
if (state === 'grace') payload.graceEndsAt = new Date((iat + 5 * 86400) * 1000).toISOString()
const h = b64u(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: 'v1' }))
const p = b64u(JSON.stringify(payload))
console.log(`${h}.${p}.${b64u(sign(null, Buffer.from(`${h}.${p}`), key))}`)
