import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHash, randomUUID } from 'node:crypto'
import type { GoogleEndpoints } from '../../main/backup/googleConfig'

/** A stand-in for Google sign-in and Drive, close enough to test every way an upload can fail. */
export interface FakeFile {
  id: string
  name: string
  mimeType: string
  parents: string[]
  createdTime: string
  appProperties: Record<string, string>
  content: Buffer
}

export interface FakeRequest {
  method: string
  path: string
  /** Name of the file being uploaded or deleted, when known. */
  file?: string
  range?: string
}

/** What to do instead of answering normally. `keepBytes` of a dropped piece still arrive. */
export type Fault = { status: number; reason?: string } | { drop: true; keepBytes?: number }

const FOLDER = 'application/vnd.google-apps.folder'
export const CREDENTIALS = { clientId: 'test-client', clientSecret: 'test-value' }

export class FakeGoogle {
  readonly files = new Map<string, FakeFile>()
  readonly requests: FakeRequest[] = []
  revoked = false
  grantedScope: string | null = null
  tokenRequests: URLSearchParams[] = []
  /** Damages the stored copy of an upload while this returns true. */
  corrupt: (name: string) => boolean = () => false
  fault: (req: FakeRequest) => Fault | undefined = () => undefined

  private readonly challenges = new Map<string, string>()
  private readonly sessions = new Map<string, { file: FakeFile; size: number }>()
  private readonly server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => this.handle(req, res, Buffer.concat(chunks)))
  })
  private origin = ''

  async start(): Promise<void> {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r))
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise((r) => this.server.close(r))
  }

  get endpoints(): GoogleEndpoints {
    const o = this.origin
    return {
      auth: `${o}/auth`,
      token: `${o}/token`,
      userInfo: `${o}/userinfo`,
      drive: `${o}/drive`,
      upload: `${o}/upload`,
      reachable: `${o}/reachable`
    }
  }

  /** Records the PKCE challenge of a sign-in page and returns a code for it. */
  authorize(authUrl: string): { code: string; state: string; redirectUri: string } {
    const params = new URL(authUrl).searchParams
    const code = randomUUID()
    this.challenges.set(code, params.get('code_challenge') ?? '')
    return { code, state: params.get('state')!, redirectUri: params.get('redirect_uri')! }
  }

  add(file: Partial<FakeFile> & { name: string }): FakeFile {
    const full: FakeFile = {
      id: randomUUID(),
      mimeType: 'application/octet-stream',
      parents: [],
      createdTime: new Date().toISOString(),
      appProperties: {},
      content: Buffer.alloc(0),
      ...file
    }
    this.files.set(full.id, full)
    return full
  }

  addFolder(name: string, parent?: string, extra: Partial<FakeFile> = {}): FakeFile {
    return this.add({ name, mimeType: FOLDER, parents: parent ? [parent] : [], ...extra })
  }

  folder(name: string): FakeFile | undefined {
    return [...this.files.values()].find((f) => f.name === name && f.mimeType === FOLDER)
  }

  children(id: string): FakeFile[] {
    return [...this.files.values()].filter((f) => f.parents.includes(id))
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse, body: Buffer): void {
    const url = new URL(req.url!, this.origin)
    const path = url.pathname
    const session = this.sessions.get(url.searchParams.get('session') ?? '')
    const fileId = /^\/drive\/files\/(.+)$/.exec(path)?.[1]
    const info: FakeRequest = {
      method: req.method!,
      path,
      file: session?.file.name ?? this.files.get(fileId ?? '')?.name,
      range: (req.headers['content-range'] ?? req.headers.range) as string | undefined
    }
    this.requests.push(info)
    const json = (status: number, value: unknown, headers = {}): void => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers })
      res.end(JSON.stringify(value))
    }

    const fault = this.fault(info)
    if (fault && 'drop' in fault) {
      if (session && fault.keepBytes)
        session.file.content = Buffer.concat([
          session.file.content,
          body.subarray(0, fault.keepBytes)
        ])
      req.socket.destroy()
      return
    }
    if (fault) return json(fault.status, { error: { errors: [{ reason: fault.reason }] } })

    if (path === '/reachable') return json(200, {})
    if (path === '/token') return this.token(new URLSearchParams(body.toString()), json)
    if (this.revoked || req.headers.authorization !== 'Bearer access') return json(401, {})
    if (path === '/userinfo') return json(200, { email: 'owner@example.com' })

    if (path === '/upload/files' && session) {
      const { file, size } = session
      const range = /bytes (\d+)-(\d+)\/(\d+)/.exec(info.range ?? '')
      if (range) {
        const from = Number(range[1])
        const last = Number(range[2]) + 1 === size
        // Google's rules: pieces follow on from each other in multiples of 256 KB.
        if (from !== file.content.length || (!last && body.length % (256 * 1024) !== 0))
          return json(400, {})
        file.content = Buffer.concat([file.content, body])
      }
      const got = file.content.length
      if (got < size)
        return json(308, {}, got ? { range: `bytes=0-${got - 1}` } : {})
      if (!this.files.has(file.id)) {
        if (this.corrupt(file.name)) {
          file.content = Buffer.from(file.content)
          file.content[0] ^= 0xff
        }
        this.files.set(file.id, file)
      }
      return json(200, { id: file.id })
    }
    if (path === '/upload/files' && req.method === 'POST') {
      const id = randomUUID()
      const file = this.add({ ...JSON.parse(body.toString()) })
      this.files.delete(file.id) // appears in Drive only once complete
      this.sessions.set(id, { file, size: Number(req.headers['x-upload-content-length']) })
      return json(200, {}, { location: `${this.origin}/upload/files?session=${id}` })
    }
    if (path === '/upload/files') return json(404, {}) // unknown or expired session

    if (path === '/drive/files' && req.method === 'POST')
      return json(200, { id: this.add(JSON.parse(body.toString())).id })
    if (path === '/drive/files') return json(200, { files: this.search(url.searchParams.get('q')!) })

    const file = this.files.get(fileId ?? '')
    if (!file) return json(404, {})
    if (req.method === 'DELETE') {
      for (const child of this.children(file.id)) this.files.delete(child.id)
      this.files.delete(file.id)
      res.writeHead(204).end()
      return
    }
    if (req.method === 'PATCH') {
      Object.assign(file, JSON.parse(body.toString()))
      return json(200, { id: file.id })
    }
    if (url.searchParams.get('alt') !== 'media') return json(200, this.describe(file))
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(info.range ?? '')!
    res.writeHead(206).end(file.content.subarray(Number(from), Number(to) + 1))
  }

  private token(params: URLSearchParams, json: (status: number, value: unknown) => void): void {
    this.tokenRequests.push(params)
    if (params.get('grant_type') === 'refresh_token')
      return this.revoked
        ? json(400, { error: 'invalid_grant' })
        : json(200, { access_token: 'access', expires_in: 3600 })
    const challenge = createHash('sha256')
      .update(params.get('code_verifier') ?? '')
      .digest('base64url')
    if (this.challenges.get(params.get('code') ?? '') !== challenge)
      return json(400, { error: 'invalid_grant' })
    json(200, {
      access_token: 'access',
      refresh_token: 'refresh',
      ...(this.grantedScope !== null && { scope: this.grantedScope })
    })
  }

  private describe(file: FakeFile): Record<string, unknown> {
    const { content, ...rest } = file
    const hash = (kind: string): string => createHash(kind).update(content).digest('hex')
    return file.mimeType === FOLDER
      ? rest
      : {
          ...rest,
          size: String(content.length),
          md5Checksum: hash('md5'),
          sha256Checksum: hash('sha256')
        }
  }

  private search(q: string): Record<string, unknown>[] {
    const name = /name='([^']+)'/.exec(q)?.[1]
    const parent = /'([^']+)' in parents/.exec(q)?.[1]
    return [...this.files.values()]
      .filter((f) => !name || f.name === name)
      .filter((f) => !parent || f.parents.includes(parent))
      .filter((f) => (f.mimeType === FOLDER) !== q.includes('mimeType!='))
      .map((f) => this.describe(f))
  }
}
