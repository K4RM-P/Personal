import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'fs'
import { basename, join } from 'path'
import { sha256File } from '../backup/checksum'
import type { UpdateStore } from './updateStore'

/**
 * Database safety on update. Runs on every launch before the app becomes usable:
 *
 *   1. If the app version changed since the last successful run (or migrations are
 *      pending), copy the SQLite file into `pre-update-backups/` with both versions in
 *      its name and verify the copy byte for byte (SHA-256). Keep the newest 5.
 *   2. Run the bundled migrations (the `prisma migrate deploy` equivalent).
 *   3. If a migration throws, restore the backup over the live file and report failure.
 *      The caller must NOT start the normal app on a half-migrated database.
 *   4. Only after success is lastRunVersion written.
 *
 * All side effects are injected so the whole flow is unit-testable without Electron.
 */

export const PRE_UPDATE_BACKUPS_TO_KEEP = 5
const BACKUP_PREFIX = 'pre-update-'

export interface StartupGuardDeps {
  currentVersion: string
  dbPath: string
  backupDir: string
  store: UpdateStore
  /** Number of bundled migrations not yet applied. */
  countPendingMigrations: () => Promise<number>
  /** Applies pending migrations; throws on failure. */
  runMigrations: () => Promise<void>
  /** Closes every open connection to the DB file so it can be replaced safely. */
  closeDb: () => Promise<void>
  log: (details: Record<string, unknown>) => void
  now?: () => Date
}

export type StartupGuardResult =
  | { ok: true; backupPath: string | null; migrated: boolean }
  | {
      ok: false
      error: string
      /** True when the pre-update backup was copied back over the live database. */
      restored: boolean
      backupPath: string | null
    }

function safeVersion(v: string | null): string {
  return (v ?? 'unknown').replace(/[^0-9A-Za-z.+-]/g, '_')
}

/** `pre-update-1.3.0-to-1.3.1-2026-08-27T01-02-03-000Z.db` */
export function backupFileName(from: string | null, to: string, at: Date): string {
  const stamp = at.toISOString().replace(/[:.]/g, '-')
  return `${BACKUP_PREFIX}${safeVersion(from)}-to-${safeVersion(to)}-${stamp}.db`
}

export function listPreUpdateBackups(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((n) => n.startsWith(BACKUP_PREFIX) && n.endsWith('.db'))
    .map((n) => join(dir, n))
    .sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs || a.localeCompare(b))
}

function pruneBackups(dir: string, keep: number): void {
  const all = listPreUpdateBackups(dir)
  for (const old of all.slice(0, Math.max(0, all.length - keep))) {
    try {
      unlinkSync(old)
    } catch {
      // best-effort
    }
  }
}

async function copyVerified(src: string, dest: string): Promise<void> {
  copyFileSync(src, dest)
  const [a, b] = await Promise.all([sha256File(src), sha256File(dest)])
  if (a !== b) {
    try {
      unlinkSync(dest)
    } catch {
      // ignore
    }
    throw new Error(`Backup verification failed for ${basename(dest)} (checksum mismatch).`)
  }
}

function removeSidecars(dbPath: string): void {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix)
    } catch {
      // ignore
    }
  }
}

export async function runStartupGuard(deps: StartupGuardDeps): Promise<StartupGuardResult> {
  const { currentVersion, dbPath, backupDir, store, log } = deps
  const now = deps.now ?? ((): Date => new Date())
  const lastRun = store.get().lastRunVersion
  const versionChanged = lastRun !== currentVersion
  const dbExists = existsSync(dbPath)

  const pending = await deps.countPendingMigrations()
  let backupPath: string | null = null

  if (dbExists && (versionChanged || pending > 0)) {
    try {
      mkdirSync(backupDir, { recursive: true })
      backupPath = join(backupDir, backupFileName(lastRun, currentVersion, now()))
      await copyVerified(dbPath, backupPath)
      pruneBackups(backupDir, PRE_UPDATE_BACKUPS_TO_KEEP)
      log({ source: 'startupGuard', event: 'pre-update-backup', backupPath, from: lastRun })
    } catch (err) {
      backupPath = null
      const message = err instanceof Error ? err.message : String(err)
      log({ source: 'startupGuard', event: 'pre-update-backup-failed', message })
      // With nothing to migrate the backup is a nice-to-have; with a migration pending,
      // refusing to touch the database is the only safe choice. Nothing has changed yet.
      if (pending > 0) {
        return {
          ok: false,
          error: `Could not back up your data first: ${message}`,
          restored: false,
          backupPath: null
        }
      }
    }
  }

  try {
    await deps.runMigrations()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    log({ source: 'startupGuard', event: 'migration-failed', message })
    let restored = false
    if (backupPath) {
      try {
        await deps.closeDb()
        removeSidecars(dbPath)
        await copyVerified(backupPath, dbPath)
        restored = true
        log({ source: 'startupGuard', event: 'restored-from-backup', backupPath })
      } catch (restoreErr) {
        log({
          source: 'startupGuard',
          event: 'restore-failed',
          message: restoreErr instanceof Error ? restoreErr.message : String(restoreErr)
        })
      }
    } else if (!dbExists) {
      // Fresh install: nothing to preserve. Remove the partial file so the next launch
      // starts from a clean slate instead of a half-built schema.
      try {
        await deps.closeDb()
        for (const f of [dbPath]) if (existsSync(f)) unlinkSync(f)
        removeSidecars(dbPath)
        restored = true
      } catch {
        // ignore
      }
    }
    return { ok: false, error: message, restored, backupPath }
  }

  // Success: only now is it safe to say this version has run.
  const patch: Parameters<UpdateStore['update']>[0] = { lastRunVersion: currentVersion }
  if (lastRun && lastRun !== currentVersion) {
    const dl = store.get().downloadedNotes
    patch.pendingToast = {
      version: currentVersion,
      notes: dl && dl.version === currentVersion ? dl.notes : null
    }
    patch.downloadedNotes = null
  }
  store.update(patch)
  return { ok: true, backupPath, migrated: pending > 0 }
}
