/* eslint-disable @typescript-eslint/no-explicit-any -- provider JSON wire shapes are untyped by nature */
import http from 'node:http'
import https from 'node:https'

/**
 * Tiny HTTP layer shared by every REST adapter. Injectable (HttpClient) so adapters are
 * tested against recorded fixtures with no network.
 */
export interface HttpRequest {
  method: 'GET' | 'POST' | 'DELETE'
  url: string
  headers?: Record<string, string>
  /** JSON body. */
  json?: unknown
  /** application/x-www-form-urlencoded body (Stripe). Pre-encoded via encodeForm(). */
  form?: string
  timeoutMs?: number
  /** PEM CA to trust (Clover local REST Pay Display device certificate). */
  ca?: string
}

export interface HttpResponse {
  status: number
  body: any
  headers: Record<string, string>
}

export type HttpClient = (req: HttpRequest) => Promise<HttpResponse>

/**
 * kind:
 *  - 'connect': failed before any bytes could have reached the server (DNS, refused). Safe to retry.
 *  - 'timeout' | 'reset': the request may have been delivered. Outcome is AMBIGUOUS.
 */
export class TransportError extends Error {
  constructor(
    message: string,
    readonly kind: 'connect' | 'timeout' | 'reset'
  ) {
    super(message)
    this.name = 'TransportError'
  }
}

const CONNECT_CODES = new Set([
  'ENOTFOUND',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN'
])

export const nodeHttpClient: HttpClient = (req) =>
  new Promise((resolve, reject) => {
    const url = new URL(req.url)
    const lib = url.protocol === 'http:' ? http : https
    const payload = req.json !== undefined ? JSON.stringify(req.json) : req.form
    const headers: Record<string, string> = { Accept: 'application/json', ...(req.headers ?? {}) }
    if (req.json !== undefined) headers['Content-Type'] = 'application/json'
    if (req.form !== undefined) headers['Content-Type'] = 'application/x-www-form-urlencoded'
    if (payload !== undefined) headers['Content-Length'] = String(Buffer.byteLength(payload))

    let sent = false
    const r = lib.request(
      {
        method: req.method,
        hostname: url.hostname,
        port: url.port || undefined,
        path: url.pathname + url.search,
        headers,
        ca: req.ca,
        timeout: req.timeoutMs ?? 30_000
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('error', (e) => reject(new TransportError(e.message, 'reset')))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let body: unknown = text
          try {
            body = text ? JSON.parse(text) : null
          } catch {
            /* keep text */
          }
          const h: Record<string, string> = {}
          for (const [k, v] of Object.entries(res.headers)) h[k.toLowerCase()] = String(v)
          resolve({ status: res.statusCode ?? 0, body, headers: h })
        })
      }
    )
    r.on('socket', (s) => {
      s.once('connect', () => (sent = true))
    })
    r.on('timeout', () => {
      r.destroy()
      reject(new TransportError('Request timed out', 'timeout'))
    })
    r.on('error', (e: NodeJS.ErrnoException) => {
      if (e instanceof TransportError) return
      if (!sent && e.code && CONNECT_CODES.has(e.code))
        reject(new TransportError(e.message, 'connect'))
      else reject(new TransportError(e.message, 'reset'))
    })
    if (payload !== undefined) r.write(payload)
    r.end()
  })

/** Stripe-style bracket form encoding: {a:{b:1},c:['x']} -> a[b]=1&c[0]=x ... Stripe accepts c[]=x. */
export function encodeForm(obj: Record<string, unknown>): string {
  const parts: string[] = []
  const walk = (prefix: string, v: unknown): void => {
    if (v === undefined || v === null) return
    if (Array.isArray(v)) v.forEach((x) => walk(`${prefix}[]`, x))
    else if (typeof v === 'object')
      for (const [k, x] of Object.entries(v)) walk(`${prefix}[${k}]`, x)
    else parts.push(`${encodeURIComponent(prefix)}=${encodeURIComponent(String(v))}`)
  }
  for (const [k, v] of Object.entries(obj)) walk(k, v)
  return parts.join('&')
}
