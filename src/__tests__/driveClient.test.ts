import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { DriveClient } from '../main/backup/driveClient'
import { CREDENTIALS, FakeGoogle, type FakeRequest } from './helpers/fakeGoogle'

const MB = 1024 * 1024
let google: FakeGoogle
let dir: string
let path: string
let waits: number[]
let drive: DriveClient
const content = randomBytes(5 * MB + 123)

beforeEach(async () => {
  google = new FakeGoogle()
  await google.start()
  dir = mkdtempSync(join(tmpdir(), 'drive-client-'))
  path = join(dir, 'db')
  writeFileSync(path, content)
  waits = []
  drive = new DriveClient({
    refreshToken: 'refresh',
    credentials: CREDENTIALS,
    endpoints: google.endpoints,
    sleep: async (ms) => void waits.push(ms)
  })
})
afterEach(async () => {
  await google.stop()
  rmSync(dir, { recursive: true, force: true })
})

const isPiece = (r: FakeRequest): boolean => r.method === 'PUT' && /^bytes \d/.test(r.range ?? '')
const pieces = (): string[] => google.requests.filter(isPiece).map((r) => r.range!)
const stored = (id: string): Buffer => google.files.get(id)!.content

describe('resumable upload', () => {
  it('sends a big file in pieces', async () => {
    const id = await drive.upload(path, 'db', 'folder')
    expect(stored(id).equals(content)).toBe(true)
    expect(pieces().length).toBeGreaterThan(2)
  })

  it('carries on from what Google received after the connection drops', async () => {
    let count = 0
    google.fault = (r) =>
      isPiece(r) && ++count === 2 ? { drop: true, keepBytes: 256 * 1024 } : undefined
    const id = await drive.upload(path, 'db', 'folder')
    expect(stored(id).equals(content)).toBe(true)
    expect(google.requests.some((r) => r.range === `bytes */${content.length}`)).toBe(true)
    // The first piece (1 MB) plus the part of the second that arrived is never sent again.
    expect(pieces()[2]).toMatch(new RegExp(`^bytes ${MB + 256 * 1024}-`))
    expect(google.requests.filter((r) => r.method === 'POST' && r.path === '/upload/files')).toHaveLength(1)
  })

  it('retries server errors with growing waits', async () => {
    let count = 0
    google.fault = (r) => (isPiece(r) && ++count <= 4 ? { status: 503 } : undefined)
    const id = await drive.upload(path, 'db', 'folder')
    expect(stored(id).equals(content)).toBe(true)
    expect(waits).toHaveLength(4)
    expect(waits[3]).toBeGreaterThan(waits[0])
  })

  it('starts the file again when the upload session has expired', async () => {
    let count = 0
    google.fault = (r) => (isPiece(r) && ++count === 3 ? { status: 404 } : undefined)
    const id = await drive.upload(path, 'db', 'folder')
    expect(stored(id).equals(content)).toBe(true)
    expect(pieces()[3]).toMatch(/^bytes 0-/)
  })

  it('gives up with a clear message when nothing gets through', async () => {
    google.fault = (r) => (r.method === 'PUT' ? { drop: true } : undefined)
    await expect(drive.upload(path, 'db', 'folder')).rejects.toMatchObject({ kind: 'offline' })
  })

  it('stops at once when the account is full', async () => {
    google.fault = (r) => (isPiece(r) ? { status: 403, reason: 'storageQuotaExceeded' } : undefined)
    await expect(drive.upload(path, 'db', 'folder')).rejects.toMatchObject({ kind: 'storageFull' })
    expect(pieces()).toHaveLength(1)
  })
})

describe('download', () => {
  it('retries and checks the result', async () => {
    const id = await drive.upload(path, 'db', 'folder')
    let count = 0
    google.fault = (r) => (r.range?.startsWith('bytes=') && ++count === 2 ? { drop: true } : undefined)
    await drive.download(await drive.get(id), join(dir, 'copy'))
    expect(readFileSync(join(dir, 'copy')).equals(content)).toBe(true)
  })

  it('refuses a copy that does not match', async () => {
    const id = await drive.upload(path, 'db', 'folder')
    const remote = await drive.get(id)
    google.files.get(id)!.content = randomBytes(content.length)
    await expect(drive.download(remote, join(dir, 'copy'))).rejects.toMatchObject({
      kind: 'mismatch'
    })
  })
})

it('reports removed access', async () => {
  google.revoked = true
  await expect(drive.list("name='x'")).rejects.toMatchObject({ kind: 'revoked' })
})
