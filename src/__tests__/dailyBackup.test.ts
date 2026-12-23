import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCli } from './helpers/runCli'
import { DailyBackup } from '../main/backup/dailyBackupScheduler'
import { getLastBackupLog, verifyBackupFolder } from '../main/backup/backupService'
import { saveBackupDestination } from '../main/db/queries/settingsQueries'
import { registerBackupHandlers } from '../main/ipc/backupHandlers'
import { clearSession, setSession } from '../main/auth/session'
import { IPC } from '../shared/channels'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  app: {},
  dialog: {},
  shell: {},
  safeStorage: {},
  ipcMain: { handle: (c: string, fn: (...args: unknown[]) => unknown) => handlers.set(c, fn) }
}))

let db: PrismaClient
let workDir: string
let usb: string
let now: number
let practice: boolean
let saleOpen: () => boolean
let sleeps: number
let service: DailyBackup

const at = (time: string, day = '2026-03-02'): number => Date.parse(`${day}T${time}:00`)
const create = (): DailyBackup =>
  new DailyBackup({
    db,
    env: () => ({
      dbFilePath: join(workDir, 'test.db'),
      posVersion: '9.9.9',
      migrationsDir: workDir,
      hostname: 'FRONT-PC'
    }),
    sales: { isInProgress: () => saleOpen() },
    isPractice: () => practice,
    now: () => now,
    sleep: async () => void sleeps++
  })
const tickAt = async (time: string, day?: string): Promise<void> => {
  now = at(time, day)
  await service.tick()
}
const onUsb = (): string[] => readdirSync(usb)
const scratch = (): string[] =>
  readdirSync(tmpdir()).filter((n) => n.startsWith('pharmacy-pos-daily-'))

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'daily-it-'))
  const url = `file:${join(workDir, 'test.db')}`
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
  await db.setting.deleteMany()
  await db.backupLog.deleteMany()
  usb = join(workDir, 'USB STICK')
  mkdirSync(usb)
  practice = false
  saleOpen = () => false
  sleeps = 0
  now = at('09:00')
  service = create()
  await saveBackupDestination(db, usb, 'USB STICK')
  await service.saveSettings(true, '18:00')
})
afterEach(() => {
  clearSession()
  rmSync(usb, { recursive: true, force: true })
})

describe('daily backup to the chosen drive', () => {
  it('runs once at the set time and leaves a complete, checked backup', async () => {
    await tickAt('17:59')
    expect(onUsb()).toEqual([])
    await tickAt('18:00')
    const [folder, ...others] = onUsb()
    expect(others).toEqual([])
    expect(folder).toMatch(/^PHARMACY_POS_BACKUP_/)
    expect(await verifyBackupFolder(join(usb, folder))).toMatchObject({ ok: true })
    expect(await getLastBackupLog(db)).toMatchObject({
      status: 'SUCCESS',
      backupPath: join(usb, folder),
      drivePath: usb
    })
    expect(scratch()).toEqual([])
    await tickAt('18:05')
    await tickAt('23:59')
    expect(onUsb()).toHaveLength(1)
    const status = await service.status()
    expect(status).toMatchObject({ lastError: '', warning: '', driveConnected: true })
    expect(Date.parse(status.nextRunAt)).toBe(at('18:00', '2026-03-03'))
    await tickAt('18:00', '2026-03-03')
    expect(onUsb()).toHaveLength(2)
  })

  it('catches up when the computer was off at the set time', async () => {
    await tickAt('08:30', '2026-03-03')
    expect(onUsb()).toHaveLength(1)
  })

  it('does not run at once when turned on after the set time', async () => {
    now = at('20:00')
    await service.saveSettings(false, '18:00')
    await service.saveSettings(true, '18:00')
    await tickAt('20:01')
    expect(onUsb()).toEqual([])
    await tickAt('18:00', '2026-03-03')
    expect(onUsb()).toHaveLength(1)
  })

  it('follows a changed time', async () => {
    await service.saveSettings(true, '21:30')
    await tickAt('18:00')
    expect(onUsb()).toEqual([])
    await tickAt('21:30')
    expect(onUsb()).toHaveLength(1)
  })

  it('warns when the drive is missing, makes no stray folder, and runs once it is back', async () => {
    rmSync(usb, { recursive: true })
    expect((await service.status()).driveConnected).toBe(false)
    expect((await service.status()).warning).toBe('')
    await tickAt('18:00')
    expect(existsSync(usb)).toBe(false)
    expect((await service.status()).warning).toBe(
      'Today\'s backup did not run because "USB STICK" was not found. Plug the drive in and Vantis will back up by itself.'
    )
    await tickAt('09:00', '2026-03-03')
    expect((await service.status()).warning).toContain('The last daily backup did not run')
    mkdirSync(usb)
    await tickAt('09:01', '2026-03-03')
    expect(onUsb()).toHaveLength(1)
    expect((await service.status()).warning).toBe('')
  })

  it('does not start during a sale', async () => {
    saleOpen = () => true
    await tickAt('18:00')
    expect(onUsb()).toEqual([])
    saleOpen = () => false
    await tickAt('18:10')
    expect(onUsb()).toHaveLength(1)
  })

  it('pauses between steps when a sale starts part-way, then finishes', async () => {
    let checks = 0
    // A sale opens after the backup started, at a different step each time it is asked.
    saleOpen = () => ++checks > 1 && checks % 3 === 0
    await tickAt('18:00')
    expect(sleeps).toBeGreaterThan(5)
    expect(onUsb()).toHaveLength(1)
  })

  it('never runs in Practice mode', async () => {
    practice = true
    await tickAt('18:00')
    expect(onUsb()).toEqual([])
    expect(await service.status()).toMatchObject({
      paused: 'Paused while Practice mode is on.',
      warning: ''
    })
  })

  it('stops part-way if Practice mode is turned on, leaving nothing half-made', async () => {
    let checks = 0
    saleOpen = () => {
      if (++checks === 8) practice = true
      return false
    }
    await tickAt('18:00')
    expect(onUsb()).toEqual([])
    expect(scratch()).toEqual([])
    expect((await service.status()).lastError).toBe('')
  })

  it('reports a failed copy, waits, tries again, and clears half-made folders', async () => {
    // A file where the drive should be: reachable, but nothing can be written to it.
    rmSync(usb, { recursive: true })
    writeFileSync(usb, '')
    await tickAt('18:00')
    expect((await service.status()).warning).toContain('could not be saved to "USB STICK"')
    rmSync(usb)
    mkdirSync(join(usb, '.vantis-unfinished-old'), { recursive: true })
    writeFileSync(join(usb, 'family photo.jpg'), 'keep me')
    await tickAt('18:10')
    expect(onUsb()).toHaveLength(2)
    await tickAt('18:31')
    expect(onUsb().sort()).toEqual([
      expect.stringMatching(/^PHARMACY_POS_BACKUP_/),
      'family photo.jpg'
    ])
    expect((await service.status()).warning).toBe('')
  })

  it('needs a drive and a real time before it can be turned on', async () => {
    await expect(service.saveSettings(true, '25:00')).rejects.toThrow('Pick a time')
    await saveBackupDestination(db, '', '')
    await expect(service.saveSettings(true, '18:00')).rejects.toThrow(
      'Choose a USB drive or folder'
    )
  })

  it('only lets a manager change it', async () => {
    registerBackupHandlers(db, undefined, service)
    const save = (): unknown =>
      handlers.get(IPC.BACKUP_DAILY_SAVE_SETTINGS)!(null, { enabled: false, time: '19:15' })
    setSession({ userId: 2, fullName: 'Casey', role: 'CASHIER' })
    await expect(Promise.resolve().then(save)).rejects.toThrow()
    setSession({ userId: 1, fullName: 'Pat', role: 'MANAGER' })
    expect(await save()).toMatchObject({ enabled: false, time: '19:15' })
  })
})
