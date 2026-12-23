import { createHash } from 'crypto'
import { open } from 'fs/promises'
import { createReadStream } from 'fs'
import {
  DRIVE_NOT_AVAILABLE_MESSAGE,
  GOOGLE_ENDPOINTS,
  GoogleError,
  OFFLINE_MESSAGE,
  REVOKED_MESSAGE,
  getGoogleCredentials,
  type GoogleCredentials,
  type GoogleEndpoints
} from './googleConfig'

const KB = 1024
/** Google requires multiples of 256 KB. Small pieces keep slow connections inside the time limit. */
const MIN_CHUNK = 256 * KB
const MAX_CHUNK = 2 * KB * KB
const START_CHUNK = KB * KB
const REQUEST_TIMEOUT_MS = 60 * 1000
/** Per piece, never per file, so the size of the database does not matter. */
const CHUNK_TIMEOUT_MS = 3 * 60 * 1000
/** Tries in a row without any progress: about 8 minutes of waiting in total. */
const MAX_TRIES = 12
const MAX_BACKOFF_MS = 60 * 1000
const MAX_RESTARTS = 3
export const FOLDER_MIME = 'application/vnd.google-apps.folder'

export interface DriveFile {
  id: string
  name: string
  size?: string
  md5Checksum?: string
  sha256Checksum?: string
  createdTime?: string
  parents?: string[]
  appProperties?: Record<string, string>
}

export interface DriveClientOptions {
  refreshToken: string
  credentials?: GoogleCredentials | null
  endpoints?: GoogleEndpoints
  /** Awaited before each request that moves data. Waits out a sale, or throws to stop the job. */
  gate?: () => Promise<void>
  sleep?: (ms: number) => Promise<void>
  chunkTimeoutMs?: number
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const FILE_FIELDS = 'id,name,size,md5Checksum,sha256Checksum,createdTime,parents,appProperties'

/** True only when size and at least one checksum are known and match. */
export async function matchesLocalFile(remote: DriveFile, path: string): Promise<boolean> {
  const md5 = createHash('md5')
  const sha256 = createHash('sha256')
  let size = 0
  for await (const part of createReadStream(path)) {
    md5.update(part as Buffer)
    sha256.update(part as Buffer)
    size += (part as Buffer).length
  }
  if (Number(remote.size) !== size) return false
  if (remote.sha256Checksum) return remote.sha256Checksum === sha256.digest('hex')
  return !!remote.md5Checksum && remote.md5Checksum === md5.digest('hex')
}

/** A small Google Drive client with retries, resumable uploads and errors people can read. */
export class DriveClient {
  private readonly credentials: GoogleCredentials
  private readonly endpoints: GoogleEndpoints
  private readonly gate: () => Promise<void>
  private readonly sleep: (ms: number) => Promise<void>
  private readonly chunkTimeoutMs: number
  private token: { value: string; expiresAt: number } | null = null

  constructor(private readonly options: DriveClientOptions) {
    const credentials =
      options.credentials === undefined ? getGoogleCredentials() : options.credentials
    if (!credentials) throw new GoogleError('unavailable', DRIVE_NOT_AVAILABLE_MESSAGE)
    this.credentials = credentials
    this.endpoints = options.endpoints ?? GOOGLE_ENDPOINTS
    this.gate = options.gate ?? (async () => undefined)
    this.sleep = options.sleep ?? defaultSleep
    this.chunkTimeoutMs = options.chunkTimeoutMs ?? CHUNK_TIMEOUT_MS
  }

  // ---- requests ------------------------------------------------------------------------

  private backoff(attempt: number): Promise<void> {
    const ms = Math.min(1000 * 2 ** attempt, MAX_BACKOFF_MS)
    return this.sleep(ms / 2 + Math.random() * (ms / 2))
  }

  /** Null means the network failed or the request timed out. */
  private async send(url: string, init: RequestInit, timeoutMs: number): Promise<Response | null> {
    try {
      // 308 means "send more" during an upload, so redirects are never followed.
      const res = await fetch(url, {
        ...init,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs)
      })
      // Read the body here so a connection that drops halfway counts as a network failure.
      const body = await res.arrayBuffer()
      return new Response([204, 205, 304].includes(res.status) ? null : body, {
        status: res.status,
        headers: res.headers
      })
    } catch {
      return null
    }
  }

  private async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt) return this.token.value
    for (let attempt = 0; ; attempt++) {
      const res = await this.send(
        this.endpoints.token,
        {
          method: 'POST',
          body: new URLSearchParams({
            client_id: this.credentials.clientId,
            client_secret: this.credentials.clientSecret,
            refresh_token: this.options.refreshToken,
            grant_type: 'refresh_token'
          })
        },
        REQUEST_TIMEOUT_MS
      )
      if (res?.ok) {
        const body = (await res.json()) as { access_token: string; expires_in?: number }
        const lifeMs = ((body.expires_in ?? 3600) - 120) * 1000
        this.token = { value: body.access_token, expiresAt: Date.now() + lifeMs }
        return body.access_token
      }
      if (res && res.status < 500 && res.status !== 429) {
        const { error } = (await res.json().catch(() => ({}))) as { error?: string }
        if (error === 'invalid_grant') throw new GoogleError('revoked', REVOKED_MESSAGE)
        throw new GoogleError(
          'other',
          'Google did not accept this version of Vantis. Update Vantis or contact support.'
        )
      }
      if (attempt >= 4) throw new GoogleError('offline', OFFLINE_MESSAGE)
      await this.backoff(attempt)
    }
  }

  private async sendAuthed(
    url: string,
    init: RequestInit,
    timeoutMs: number
  ): Promise<Response | null> {
    for (let retried = false; ; retried = true) {
      const token = await this.accessToken()
      const headers = new Headers(init.headers)
      headers.set('Authorization', `Bearer ${token}`)
      const res = await this.send(url, { ...init, headers }, timeoutMs)
      if (res?.status !== 401) return res
      this.token = null
      if (retried) throw new GoogleError('revoked', REVOKED_MESSAGE)
    }
  }

  /** Turns a refused request into a clear error, or null when it is worth trying again. */
  private async refusal(res: Response): Promise<GoogleError | null> {
    if (res.status >= 500 || res.status === 429 || res.status === 408) return null
    const body = (await res
      .clone()
      .json()
      .catch(() => ({}))) as { error?: { errors?: { reason?: string }[] } }
    const reason = body.error?.errors?.[0]?.reason ?? ''
    if (/rateLimitExceeded/i.test(reason)) return null
    if (/quota/i.test(reason))
      return new GoogleError(
        'storageFull',
        'This Google account is out of storage. Free up space or connect another account.'
      )
    if (res.status === 404) return new GoogleError('notFound', 'Google Drive could not find that.')
    return new GoogleError('other', `Google Drive refused the request (${res.status}).`)
  }

  private async request(
    url: string,
    init: RequestInit = {},
    timeoutMs = REQUEST_TIMEOUT_MS
  ): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.sendAuthed(url, init, timeoutMs)
      if (res?.ok) return res
      const error = res && (await this.refusal(res))
      if (error) throw error
      if (attempt >= 5)
        throw res
          ? new GoogleError('other', 'Google Drive is busy right now. Vantis will try again.')
          : new GoogleError('offline', OFFLINE_MESSAGE)
      await this.backoff(attempt)
    }
  }

  private json(method: string, body: unknown): RequestInit {
    return {
      method,
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(body)
    }
  }

  // ---- files and folders ---------------------------------------------------------------

  async list(q: string): Promise<DriveFile[]> {
    const files: DriveFile[] = []
    let pageToken = ''
    do {
      const params = new URLSearchParams({
        q: `${q} and trashed=false`,
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        spaces: 'drive',
        pageSize: '1000'
      })
      if (pageToken) params.set('pageToken', pageToken)
      const res = await this.request(`${this.endpoints.drive}/files?${params}`)
      const body = (await res.json()) as { files?: DriveFile[]; nextPageToken?: string }
      files.push(...(body.files ?? []))
      pageToken = body.nextPageToken ?? ''
    } while (pageToken)
    return files
  }

  async get(id: string): Promise<DriveFile> {
    const res = await this.request(`${this.endpoints.drive}/files/${id}?fields=${FILE_FIELDS}`)
    return (await res.json()) as DriveFile
  }

  async createFolder(name: string, parent?: string): Promise<string> {
    const res = await this.request(
      `${this.endpoints.drive}/files?fields=id`,
      this.json('POST', { name, mimeType: FOLDER_MIME, ...(parent && { parents: [parent] }) })
    )
    return ((await res.json()) as DriveFile).id
  }

  async setAppProperties(id: string, appProperties: Record<string, string>): Promise<void> {
    await this.request(
      `${this.endpoints.drive}/files/${id}?fields=id`,
      this.json('PATCH', { appProperties })
    )
  }

  /** Already gone counts as deleted. */
  async remove(id: string): Promise<void> {
    try {
      await this.request(`${this.endpoints.drive}/files/${id}`, { method: 'DELETE' })
    } catch (error) {
      if (!(error instanceof GoogleError && error.kind === 'notFound')) throw error
    }
  }

  // ---- resumable upload ----------------------------------------------------------------

  /**
   * Uploads in small pieces. After any interruption it asks Google how much arrived and carries
   * on from there. It gives up only after MAX_TRIES tries in a row with no progress at all.
   * Returns the new file's id.
   */
  async upload(
    path: string,
    name: string,
    parent: string,
    onProgress: (sentBytes: number) => void = () => undefined
  ): Promise<string> {
    const file = await open(path, 'r')
    try {
      const { size } = await file.stat()
      const start = async (): Promise<string> => {
        const res = await this.request(
          `${this.endpoints.upload}/files?uploadType=resumable&fields=id`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json; charset=UTF-8',
              'X-Upload-Content-Type': 'application/octet-stream',
              'X-Upload-Content-Length': String(size)
            },
            body: JSON.stringify({ name, parents: [parent] })
          }
        )
        const location = res.headers.get('location')
        if (!location) throw new GoogleError('other', 'Google Drive did not start the upload.')
        return location
      }

      let session = await start()
      let offset = 0
      let chunk = START_CHUNK
      let failures = 0
      let restarts = 0
      let askFirst = false

      for (;;) {
        await this.gate()
        if (size > 0 && offset >= size) askFirst = true // all sent, but not confirmed yet
        let res: Response | null
        if (askFirst) {
          res = await this.sendAuthed(
            session,
            { method: 'PUT', headers: { 'Content-Range': `bytes */${size}` } },
            REQUEST_TIMEOUT_MS
          )
        } else {
          const length = Math.min(chunk, size - offset)
          const body = Buffer.alloc(length)
          await file.read(body, 0, length, offset)
          res = await this.sendAuthed(
            session,
            {
              method: 'PUT',
              headers: {
                'Content-Range':
                  size === 0 ? 'bytes */0' : `bytes ${offset}-${offset + length - 1}/${size}`
              },
              body
            },
            this.chunkTimeoutMs
          )
        }

        if (res?.ok) {
          onProgress(size)
          return ((await res.json()) as DriveFile).id
        }
        if (res?.status === 308) {
          const last = /bytes=0-(\d+)/.exec(res.headers.get('range') ?? '')
          const received = last ? Number(last[1]) + 1 : 0
          if (received > offset) {
            offset = received
            failures = 0
            if (!askFirst) chunk = Math.min(chunk * 2, MAX_CHUNK)
            askFirst = false
            onProgress(offset)
            continue
          }
          // Google has less than we thought (or no more than before): go by what it says.
          offset = received
          const wasAsking = askFirst
          askFirst = false
          if (wasAsking && offset < size) continue
        } else if (res && res.status < 500 && res.status !== 429 && res.status !== 408) {
          const error = await this.refusal(res)
          if (error) {
            if (error.kind === 'storageFull') throw error
            // The upload session has expired or is broken. Google says to start this file again.
            if (++restarts > MAX_RESTARTS)
              throw new GoogleError('other', `Google Drive would not accept "${name}".`)
            session = await start()
            offset = 0
            askFirst = false
            continue
          }
          askFirst = true
        } else {
          chunk = Math.max(MIN_CHUNK, chunk / 2)
          askFirst = true
        }

        if (++failures >= MAX_TRIES) throw new GoogleError('offline', OFFLINE_MESSAGE)
        await this.backoff(failures - 1)
      }
    } finally {
      await file.close()
    }
  }

  // ---- download ------------------------------------------------------------------------

  /** Downloads in pieces, each with its own retries, then checks size and checksum. */
  async download(
    remote: DriveFile,
    path: string,
    onProgress: (receivedBytes: number) => void = () => undefined
  ): Promise<void> {
    const size = Number(remote.size)
    if (!Number.isSafeInteger(size)) throw new GoogleError('mismatch', DOWNLOAD_MISMATCH)
    const file = await open(path, 'w')
    try {
      let offset = 0
      while (offset < size) {
        await this.gate()
        const end = Math.min(offset + MAX_CHUNK, size) - 1
        const res = await this.request(
          `${this.endpoints.drive}/files/${remote.id}?alt=media`,
          { headers: { Range: `bytes=${offset}-${end}` } },
          this.chunkTimeoutMs
        )
        const part = Buffer.from(await res.arrayBuffer())
        if (part.length !== end - offset + 1) throw new GoogleError('mismatch', DOWNLOAD_MISMATCH)
        await file.write(part, 0, part.length, offset)
        offset += part.length
        onProgress(offset)
      }
    } finally {
      await file.close()
    }
    if (!(await matchesLocalFile(remote, path)))
      throw new GoogleError('mismatch', DOWNLOAD_MISMATCH)
  }
}

const DOWNLOAD_MISMATCH =
  'The downloaded backup does not match the copy in Google Drive. Nothing was changed. Please try again.'
