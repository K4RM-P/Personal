import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCli } from './helpers/runCli'
import { CREDENTIALS, FakeGoogle, type FakeFile } from './helpers/fakeGoogle'
import { DriveBackup, retryDelayMs } from '../main/backup/driveBackupScheduler'
import { getLastBackupLog, pendingRestoreMarkerPath } from '../main/backup/backupService'
import { getDriveBackupSettings, getDriveBackupState } from '../main/db/queries/settingsQueries'
import { registerBackupHandlers } from '../main/ipc/backupHandlers'
import { clearSession, requireManager, setSession } from '../main/auth/session'
import { IPC } from '../shared/channels'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  app: {},
  dialog: {},
  shell: {},
  ipcMain: { handle: (c: string, fn: (...args: unknown[]) => unknown) => handlers.set(c, fn) },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => {
      if (b.toString() === 'other computer') throw new Error('cannot decrypt')
      return b.toString()
    }
  }
}))

const HOUR = 3600_000
const DAY = 24 * HOUR
const manager = { userId: 1, fullName: 'Pat', role: 'MANAGER' as const }

let db: PrismaClient
let workDir: string
let dbFilePath: string
let google: FakeGoogle
let now: number
let practice: boolean
let saleOpen: () => boolean
let sleeps: number[]
let service: DriveBackup

const create = (): DriveBackup =>
  new DriveBackup({
    db,
    env: () => ({ dbFilePath, posVersion: '9.9.9', migrationsDir: workDir, hostname: 'FRONT-PC' }),
    sales: { isInProgress: () => saleOpen() },
    isPractice: () => practice,
    now: () => now,
    sleep: async (ms) => void sleeps.push(ms),
    google: { credentials: CREDENTIALS, endpoints: google.endpoints }
  })

/** Signs in through the fake Google without starting the first backup. */
async function connect(): Promise<void> {
  saleOpen = () => true
  await service.connect((url) => {
    const { code, state, redirectUri } = google.authorize(url)
    void fetch(`${redirectUri}?${new URLSearchParams({ code, state })}`)
  })
  saleOpen = () => false
}
const backUp = (): Promise<{ fileCount: number }> => service.backUp(1, 'manual')
const backupFolders = (): FakeFile[] =>
  [...google.files.values()].filter((f) => f.name.startsWith('PHARMACY_POS_BACKUP_'))
const scratchFolders = (): string[] =>
  readdirSync(tmpdir()).filter((n) => n.startsWith('pharmacy-pos-drive-'))
const oldBackup = (
  days: number,
  parent: string,
  appProperties: Record<string, string> = {}
): FakeFile =>
  google.addFolder(`PHARMACY_POS_BACKUP_${days}`, parent, {
    createdTime: new Date(now - days * DAY).toISOString(),
    appProperties
  })
const checked = { vantisChecked: '1', vantisComputer: 'FRONT-PC' }

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'drive-it-'))
  dbFilePath = join(workDir, 'test.db')
  const url = `file:${dbFilePath}`
  runCli(['prisma', 'db', 'push', '--skip-generate', '--accept-data-loss'], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe'
  })
  db = new PrismaClient({ datasources: { db: { url } } })
  await db.user.create({ data: { fullName: 'Pat', passwordHash: 'x', role: 'MANAGER' } })
})
afterAll(async () => {
  await db.$disconnect()
  rmSync(workDir, { recursive: true, force: true })
})
beforeEach(async () => {
  google = new FakeGoogle()
  await google.start()
  await db.setting.deleteMany()
  now = Date.now()
  practice = false
  saleOpen = () => false
  sleeps = []
  service = create()
  await connect()
})
afterEach(async () => {
  clearSession()
  await google.stop()
  rmSync(pendingRestoreMarkerPath(dbFilePath), { force: true })
})

describe('Google Drive backup', () => {
  it('uploads to "Vantis Backups", checks every file, then saves the success', async () => {
    const before = scratchFolders()
    const { fileCount } = await backUp()
    const root = google.folder('Vantis Backups')!
    const [backup] = google.children(root.id)
    expect(google.children(backup.id)).toHaveLength(fileCount)
    expect(backup.appProperties).toMatchObject(checked)
    const status = await service.status()
    expect(status).toMatchObject({ connected: true, enabled: true, lastError: '', warning: '' })
    expect(Date.parse(status.lastBackupAt)).toBe(now)
    expect(Date.parse(status.nextRunAt)).toBe(now + DAY)
    // The temporary copy is gone and does not pose as the last local backup.
    expect(scratchFolders()).toEqual(before)
    expect(await getLastBackupLog(db)).toBeNull()
  })

  it('uploads a damaged file again, once', async () => {
    let times = 0
    google.corrupt = (name) => name === 'backup.sqlite' && ++times === 1
    await backUp()
    expect(times).toBe(2)
    expect((await service.listBackups())[0].checked).toBe(true)
  })

  it('is not a success when a checksum never matches', async () => {
    google.corrupt = (name) => name === 'backup.sqlite'
    await expect(backUp()).rejects.toThrow(/does not match/)
    const status = await service.status()
    expect(status.lastBackupAt).toBe('')
    expect(status.lastError).toMatch(/backup\.sqlite does not match/)
    expect(backupFolders()).toHaveLength(0)
  })

  it('keeps the success when deleting old backups fails, and does not upload again', async () => {
    await backUp()
    const root = google.folder('Vantis Backups')!
    const old = oldBackup(45, root.id, checked)
    google.fault = (r) => (r.method === 'DELETE' ? { status: 403 } : undefined)
    now += DAY
    await service.tick()
    let status = await service.status()
    expect(Date.parse(status.lastBackupAt)).toBe(now)
    expect(status).toMatchObject({ lastError: '', cleanupWarning: expect.stringMatching(/30 days/) })

    const count = backupFolders().length
    now += 15 * 60_000
    await service.tick()
    expect(backupFolders()).toHaveLength(count)

    google.fault = () => undefined
    now += DAY
    await service.tick()
    status = await service.status()
    expect(status.cleanupWarning).toBe('')
    expect(google.files.has(old.id)).toBe(false)
  })
})

describe('schedule', () => {
  it('waits longer after each failure', async () => {
    expect([1, 2, 3, 4, 5, 6, 50].map((n) => retryDelayMs(n) / 60_000)).toEqual([
      15, 30, 60, 120, 240, 360, 360
    ])
    google.fault = (r) => (r.path === '/token' ? { drop: true } : undefined)
    const tries = (): number => google.requests.filter((r) => r.path === '/token').length
    await service.tick()
    expect(await getDriveBackupState(db)).toMatchObject({ failures: 1 })
    expect((await service.status()).lastError).toMatch(/internet/)

    const afterFirst = tries()
    now += 14 * 60_000
    await service.tick()
    expect(tries()).toBe(afterFirst)
    now += 60_000
    await service.tick()
    expect(tries()).toBeGreaterThan(afterFirst)
    expect(await getDriveBackupState(db)).toMatchObject({ failures: 2 })
    expect(Date.parse((await service.status()).nextRunAt)).toBe(now + 30 * 60_000)

    google.fault = () => undefined
    now += 30 * 60_000
    await service.tick()
    expect(await getDriveBackupState(db)).toMatchObject({ failures: 0, lastError: '' })
  })

  it('warns after 2 days without a good backup', async () => {
    await backUp()
    google.fault = (r) => (r.path === '/token' ? { drop: true } : undefined)
    service = create()
    now += 47 * HOUR
    await service.tick()
    expect((await service.status()).warning).toBe('')
    now += 2 * HOUR
    expect((await service.status()).warning).toMatch(/no good Google Drive backup.*2 days/)
    google.fault = () => undefined
    await backUp()
    expect((await service.status()).warning).toBe('')
  })

  it('warns when no backup has ever worked', async () => {
    now += 49 * HOUR
    expect((await service.status()).warning).toMatch(/2 days/)
  })

  it('asks for a new connection when access was removed, and stops trying', async () => {
    google.revoked = true
    await service.tick()
    expect(await service.status()).toMatchObject({
      needsReconnect: true,
      nextRunAt: '',
      warning: expect.stringMatching(/Connect Google Drive again/)
    })
    const count = google.requests.length
    now += 7 * HOUR
    await service.tick()
    expect(google.requests).toHaveLength(count)

    google.revoked = false
    await connect()
    expect(await service.status()).toMatchObject({ needsReconnect: false, warning: '' })
    await service.tick()
    expect((await service.status()).lastBackupAt).not.toBe('')
  })

  it('asks for a new connection when the saved access is from another computer', async () => {
    await db.setting.update({
      where: { key: 'backup.driveRefreshTokenEnc' },
      data: { value: Buffer.from('other computer').toString('base64') }
    })
    await service.tick()
    expect((await service.status()).needsReconnect).toBe(true)
  })

  it('never starts during a sale and pauses an upload while one is open', async () => {
    const count = google.requests.length
    saleOpen = () => true
    await service.tick()
    expect(google.requests).toHaveLength(count)

    // A sale opens as the upload starts and stays open for three checks.
    let checks = 0
    saleOpen = () =>
      google.requests.some((r) => r.path === '/upload/files') && ++checks <= 3
    await backUp()
    expect(sleeps.filter((ms) => ms === 2000)).toHaveLength(3)
  })

  it('never uploads in Practice mode, even when it is turned on midway', async () => {
    const count = google.requests.length
    practice = true
    await service.tick()
    await service.onLogout()
    await expect(backUp()).rejects.toThrow(/Practice mode/)
    expect(google.requests).toHaveLength(count)
    expect((await service.status()).paused).toMatch(/Practice mode/)

    practice = false
    google.fault = (r) => {
      if (r.path === '/upload/files') practice = true
      return undefined
    }
    await expect(backUp()).rejects.toThrow(/stopped/)
    expect((await getDriveBackupSettings(db)).lastBackupAt).toBe('')
    expect(await getDriveBackupState(db)).toMatchObject({ failures: 0 })
  })

  it('runs on logout, but not again within the hour', async () => {
    await service.onLogout()
    expect(backupFolders()).toHaveLength(1)
    now += 50 * 60_000
    await service.onLogout()
    expect(backupFolders()).toHaveLength(1)
  })
})

describe('retention', () => {
  it('deletes backups over 30 days old in both folders and keeps newer ones', async () => {
    const root = google.addFolder('Vantis Backups')
    const oldRoot = google.addFolder('PharmacyPOS Backups')
    const gone = [oldBackup(31, root.id, checked), oldBackup(200, oldRoot.id)]
    const kept = [oldBackup(29, root.id, checked), oldBackup(20, oldRoot.id)]
    const notOurs = google.addFolder('Family photos', root.id, {
      createdTime: new Date(now - 400 * DAY).toISOString()
    })
    await backUp()
    for (const f of gone) expect(google.files.has(f.id)).toBe(false)
    for (const f of [...kept, notOurs]) expect(google.files.has(f.id)).toBe(true)
  })

  it("never deletes a computer's newest good backup, whatever its age", async () => {
    const root = google.addFolder('Vantis Backups')
    const other = { vantisChecked: '1', vantisComputer: 'BACK-PC' }
    const newest = oldBackup(90, root.id, other)
    const older = oldBackup(95, root.id, other)
    const unchecked = oldBackup(60, root.id)
    await backUp()
    expect(google.files.has(newest.id)).toBe(true)
    expect(google.files.has(older.id)).toBe(false)
    expect(google.files.has(unchecked.id)).toBe(false)
  })

  it('is not fooled by a wrong clock on this computer', async () => {
    const root = google.addFolder('Vantis Backups')
    const recent = oldBackup(3, root.id, checked)
    now += 400 * DAY
    await backUp()
    expect(google.files.has(recent.id)).toBe(true)
  })
})

describe('restore from Google Drive', () => {
  it('lists good backups and older ones, but not unfinished ones', async () => {
    await backUp()
    oldBackup(1, google.folder('Vantis Backups')!.id) // unfinished
    google.addFolder(
      'PHARMACY_POS_BACKUP_2026-01-02_03-04-05-678',
      google.addFolder('PharmacyPOS Backups').id
    )
    const list = await service.listBackups()
    expect(list.map((b) => b.checked)).toEqual([true, false])
    expect(list[0]).toMatchObject({ computer: 'FRONT-PC', posVersion: '9.9.9' })
    expect(list[1].timestamp).toBe('2026-01-02T03:04:05.678Z')
  })

  it('downloads, checks and stages the chosen backup without touching the live database', async () => {
    await db.featureFlag.deleteMany()
    await backUp()
    await db.user.create({ data: { fullName: 'Added later', passwordHash: 'x', role: 'CASHIER' } })
    const before = scratchFolders()
    setSession(manager)
    const [backup] = await service.listBackups()
    expect(await service.restore(backup.id, requireManager)).toMatchObject({
      restartRequired: true
    })
    expect(scratchFolders()).toEqual(before)

    const staged = join(workDir, 'opened.db')
    copyFileSync(pendingRestoreMarkerPath(dbFilePath), staged)
    const restored = new PrismaClient({ datasources: { db: { url: `file:${staged}` } } })
    expect(await restored.user.count({ where: { fullName: 'Added later' } })).toBe(0)
    expect(await restored.user.count()).toBeGreaterThan(0)
    await restored.$disconnect()
    expect(await db.user.count({ where: { fullName: 'Added later' } })).toBe(1)
  })

  it('refuses a backup whose database was changed after it was made', async () => {
    await backUp()
    setSession(manager)
    const [backup] = await service.listBackups()
    const file = google.children(backup.id).find((f) => f.name === 'backup.sqlite')!
    file.content = Buffer.from('not the same database')
    await expect(service.restore(backup.id, requireManager)).rejects.toThrow(/checksum/)
    expect(existsSync(pendingRestoreMarkerPath(dbFilePath))).toBe(false)
  })

  it('refuses during a sale, and ids that are not backups', async () => {
    await backUp()
    setSession(manager)
    const root = google.folder('Vantis Backups')!
    await expect(service.restore(root.id, requireManager)).rejects.toThrow(/not complete/)
    const [backup] = await service.listBackups()
    saleOpen = () => true
    await expect(service.restore(backup.id, requireManager)).rejects.toThrow(/current sale/)
  })

  it('stops if the manager logs out during the download', async () => {
    await backUp()
    setSession(manager)
    const [backup] = await service.listBackups()
    google.fault = (r) => {
      if (r.range?.startsWith('bytes=')) clearSession()
      return undefined
    }
    await expect(service.restore(backup.id, requireManager)).rejects.toThrow(/permission/)
    expect(existsSync(pendingRestoreMarkerPath(dbFilePath))).toBe(false)
  })
})

describe('main process permission checks', () => {
  const managerOnly = [
    IPC.BACKUP_DRIVE_CONNECT,
    IPC.BACKUP_DRIVE_CANCEL_CONNECT,
    IPC.BACKUP_DRIVE_DISCONNECT,
    IPC.BACKUP_DRIVE_SAVE_SETTINGS,
    IPC.BACKUP_DRIVE_RUN_NOW,
    IPC.BACKUP_DRIVE_LIST,
    IPC.BACKUP_DRIVE_RESTORE,
    IPC.BACKUP_LIST_RESTORABLE,
    IPC.BACKUP_RESTORE,
    IPC.BACKUP_RELAUNCH
  ]
  it.each(managerOnly)('%s refuses cashiers and signed-out callers', async (channel) => {
    registerBackupHandlers(db, service)
    const call = async (): Promise<unknown> => handlers.get(channel)!({}, { backupId: 'x' })
    await expect(call()).rejects.toThrow(/permission/)
    setSession({ ...manager, role: 'CASHIER' })
    await expect(call()).rejects.toThrow(/permission/)
  })

  it('lets a manager restore through the handler', async () => {
    registerBackupHandlers(db, service)
    await backUp()
    setSession(manager)
    const [backup] = (await handlers.get(IPC.BACKUP_DRIVE_LIST)!({})) as { id: string }[]
    await handlers.get(IPC.BACKUP_DRIVE_RESTORE)!({}, { backupId: backup.id })
    expect(existsSync(pendingRestoreMarkerPath(dbFilePath))).toBe(true)
  })
})
