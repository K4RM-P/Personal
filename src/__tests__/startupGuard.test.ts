import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listPendingMigrations, runPendingMigrations } from '../main/db/migrate'
import {
  PRE_UPDATE_BACKUPS_TO_KEEP,
  backupFileName,
  listPreUpdateBackups,
  runStartupGuard
} from '../main/update/startupGuard'
import { UpdateStore } from '../main/update/updateStore'

let dir: string
let dbPath: string
let migDir: string
let db: PrismaClient
let store: UpdateStore
let logs: Record<string, unknown>[]

function addMigration(name: string, sql: string): void {
  mkdirSync(join(migDir, name), { recursive: true })
  writeFileSync(join(migDir, name, 'migration.sql'), sql)
}

function makeDb(): PrismaClient {
  return new PrismaClient({ datasources: { db: { url: `file:${dbPath}` } } })
}

function guard(
  version: string,
  opts: { now?: () => Date } = {}
): ReturnType<typeof runStartupGuard> {
  return runStartupGuard({
    currentVersion: version,
    dbPath,
    backupDir: join(dir, 'pre-update-backups'),
    store,
    countPendingMigrations: async () => (await listPendingMigrations(db, migDir)).length,
    runMigrations: () => runPendingMigrations(db, migDir),
    closeDb: async () => {
      await db.$disconnect()
      db = makeDb() // reconnect so the test can read the restored file
    },
    log: (d) => logs.push(d),
    now: opts.now
  })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'guard-'))
  dbPath = join(dir, 'pharmapos.db')
  migDir = join(dir, 'migrations')
  mkdirSync(migDir)
  db = makeDb()
  store = new UpdateStore(join(dir, 'update-state.json'))
  logs = []
  addMigration('001_init', 'CREATE TABLE Item (id INTEGER PRIMARY KEY, name TEXT NOT NULL);')
})

afterEach(async () => {
  await db.$disconnect()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

describe('startup guard', () => {
  it('fresh install: no backup, migrates, records the version', async () => {
    const r = await guard('1.3.0')
    expect(r).toMatchObject({ ok: true, backupPath: null, migrated: true })
    expect(store.get().lastRunVersion).toBe('1.3.0')
    expect(existsSync(join(dir, 'pre-update-backups'))).toBe(false)
  })

  it('version change: backs up first (both versions in the name), migrates, keeps the data', async () => {
    await guard('1.3.0')
    await db.$executeRawUnsafe("INSERT INTO Item (name) VALUES ('aspirin')")
    addMigration('002_add_col', 'ALTER TABLE Item ADD COLUMN price INTEGER NOT NULL DEFAULT 5;')

    const r = await guard('1.3.1')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.backupPath).toMatch(/pre-update-1\.3\.0-to-1\.3\.1-.*\.db$/)
    expect(existsSync(r.backupPath!)).toBe(true)
    expect(r.migrated).toBe(true)

    const rows = await db.$queryRawUnsafe<{ name: string; price: number }[]>(
      'SELECT name, price FROM Item'
    )
    expect(rows).toEqual([{ name: 'aspirin', price: 5 }])
    expect(store.get().lastRunVersion).toBe('1.3.1')
    expect(store.get().pendingToast?.version).toBe('1.3.1')
  })

  it('failed migration: restores the backup, reports failure, does NOT record the version', async () => {
    await guard('1.3.0')
    await db.$executeRawUnsafe("INSERT INTO Item (name) VALUES ('aspirin')")
    // Half-applies (adds the column) and then fails: the classic half-migrated database.
    addMigration(
      '002_broken',
      'ALTER TABLE Item ADD COLUMN price INTEGER;\nINSERT INTO NoSuchTable (x) VALUES (1);'
    )

    const r = await guard('1.3.2')
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.restored).toBe(true)
    expect(r.error).toMatch(/NoSuchTable|no such table/i)

    // Back to the exact pre-update schema: no `price` column, data intact, no 002 recorded.
    const cols = await db.$queryRawUnsafe<{ name: string }[]>(
      "SELECT name FROM pragma_table_info('Item')"
    )
    expect(cols.map((c) => c.name)).toEqual(['id', 'name'])
    const rows = await db.$queryRawUnsafe<{ name: string }[]>('SELECT name FROM Item')
    expect(rows).toEqual([{ name: 'aspirin' }])
    expect(await listPendingMigrations(db, migDir)).toEqual(['002_broken'])
    expect(store.get().lastRunVersion).toBe('1.3.0')
    expect(logs.some((l) => l.event === 'restored-from-backup')).toBe(true)
  })

  it('same version and nothing pending: no new backup', async () => {
    await guard('1.3.0')
    const r = await guard('1.3.0')
    expect(r).toMatchObject({ ok: true, backupPath: null, migrated: false })
  })

  it('keeps only the newest 5 pre-update backups', async () => {
    await guard('1.0.0')
    for (let i = 1; i <= 7; i++) {
      await guard(`1.0.${i}`, { now: () => new Date(Date.UTC(2026, 0, i)) })
    }
    const backups = listPreUpdateBackups(join(dir, 'pre-update-backups'))
    expect(backups).toHaveLength(PRE_UPDATE_BACKUPS_TO_KEEP)
    expect(readdirSync(join(dir, 'pre-update-backups')).some((n) => n.includes('1.0.7'))).toBe(true)
    expect(readdirSync(join(dir, 'pre-update-backups')).some((n) => n.includes('-to-1.0.1-'))).toBe(
      false
    )
  })

  it('existing install that predates the updater (no lastRunVersion) still gets backed up', async () => {
    await guard('1.3.0')
    store.update({ lastRunVersion: null })
    const r = await guard('1.3.0')
    expect(r.ok && r.backupPath).toBeTruthy()
    if (r.ok) expect(r.backupPath).toMatch(/pre-update-unknown-to-1\.3\.0-/)
  })

  it('backup file name carries both versions', () => {
    expect(backupFileName('1.2.0', '1.3.0', new Date('2026-01-02T03:04:05.000Z'))).toBe(
      'pre-update-1.2.0-to-1.3.0-2026-01-02T03-04-05-000Z.db'
    )
  })
})
