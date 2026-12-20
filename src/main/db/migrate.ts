import type { PrismaClient } from '@prisma/client'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'

function migrationsDir(): string {
  return join(app.getAppPath(), 'prisma', 'migrations')
}

function splitStatements(sql: string): string[] {
  const withoutComments = sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
  return withoutComments
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

/** Read-only: counting pending migrations must not modify the DB before it is backed up. */
async function appliedMigrationNames(db: PrismaClient): Promise<Set<string>> {
  const tables = await db.$queryRawUnsafe<{ name: string }[]>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='_app_migrations'"
  )
  if (tables.length === 0) return new Set()
  const rows = await db.$queryRawUnsafe<{ name: string }[]>('SELECT name FROM _app_migrations')
  return new Set(rows.map((r) => r.name))
}

function bundledMigrationNames(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => existsSync(join(dir, name, 'migration.sql')))
    .sort()
}

/** Bundled migrations not yet recorded in `_app_migrations`, in application order. */
export async function listPendingMigrations(
  db: PrismaClient,
  dir: string = migrationsDir()
): Promise<string[]> {
  const applied = await appliedMigrationNames(db)
  return bundledMigrationNames(dir).filter((n) => !applied.has(n))
}

/**
 * Applies any prisma/migrations/* not yet recorded, in filename (timestamp) order.
 * Stands in for `prisma migrate deploy` in production: that command needs Prisma's
 * native schema-engine binary, which would add tens of MB per platform to the
 * installer just to run CREATE TABLE statements once on first launch.
 *
 * The pre-update backup and the restore-on-failure live in update/startupGuard.ts, which
 * wraps this function; a throw here means "restore the backup".
 */
export async function runPendingMigrations(
  db: PrismaClient,
  dir: string = migrationsDir()
): Promise<void> {
  await db.$executeRawUnsafe(
    'CREATE TABLE IF NOT EXISTS _app_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)'
  )
  for (const name of await listPendingMigrations(db, dir)) {
    const sql = readFileSync(join(dir, name, 'migration.sql'), 'utf-8')
    for (const statement of splitStatements(sql)) {
      await db.$executeRawUnsafe(statement)
    }
    await db.$executeRawUnsafe('INSERT INTO _app_migrations (name) VALUES (?)', name)
  }
}
