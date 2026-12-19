import { generateKeyPairSync, sign, createHmac } from 'node:crypto'

export function makeKeys(): {
  publicKeyBase64: string
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']
} {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKeyBase64: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKey
  }
}

const b64u = (b: Buffer | string): string =>
  Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export function signToken(
  privateKey: ReturnType<typeof makeKeys>['privateKey'],
  payload: Record<string, unknown>,
  header: Record<string, unknown> = { alg: 'EdDSA', typ: 'JWT', kid: 'v1' }
): string {
  const h = b64u(JSON.stringify(header))
  const p = b64u(JSON.stringify(payload))
  const sig = sign(null, Buffer.from(`${h}.${p}`), privateKey)
  return `${h}.${p}.${b64u(sig)}`
}

export function hs256Token(secret: string, payload: Record<string, unknown>): string {
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const p = b64u(JSON.stringify(payload))
  return `${h}.${p}.${b64u(createHmac('sha256', secret).update(`${h}.${p}`).digest())}`
}

export function noneToken(payload: Record<string, unknown>): string {
  return `${b64u(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${b64u(JSON.stringify(payload))}.`
}

export function claims(
  dev: string,
  now: Date,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  const iat = Math.floor(now.getTime() / 1000)
  return { org: 'org-1', dev, state: 'active', reason: 'ok', iat, exp: iat + 7 * 86400, ...extra }
}
