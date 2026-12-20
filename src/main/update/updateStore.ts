import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import type { UpdateSettings, UpdatedToast } from '../../shared/types'

/**
 * Small JSON state file under userData (never the install folder, which every update
 * replaces). Kept outside the SQLite database on purpose: the update startup guard has to
 * read lastRunVersion BEFORE the database is opened or migrated, and it must still work
 * when a migration has failed and the database was just restored.
 */
export interface UpdateStoreData {
  /** App version that last started successfully (written only after migrations succeed). */
  lastRunVersion: string | null
  settings: UpdateSettings
  lastCheckAt: string | null
  lastCheckResult: 'up_to_date' | 'update_found' | 'error' | null
  lastError: string | null
  /** Release notes captured when a download finished, shown as "What's new" after the swap. */
  downloadedNotes: { version: string; notes: string | null } | null
  /** Set after a successful version change; taken (and cleared) by the renderer once. */
  pendingToast: UpdatedToast | null
}

export const DEFAULT_UPDATE_SETTINGS: UpdateSettings = {
  installAfterHours: true,
  getUpdatesEarly: false
}

function defaults(): UpdateStoreData {
  return {
    lastRunVersion: null,
    settings: { ...DEFAULT_UPDATE_SETTINGS },
    lastCheckAt: null,
    lastCheckResult: null,
    lastError: null,
    downloadedNotes: null,
    pendingToast: null
  }
}

export class UpdateStore {
  private data: UpdateStoreData

  constructor(private readonly filePath: string) {
    this.data = this.load()
  }

  private load(): UpdateStoreData {
    try {
      if (!existsSync(this.filePath)) return defaults()
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf-8')) as Partial<UpdateStoreData>
      const base = defaults()
      return {
        ...base,
        ...parsed,
        settings: { ...base.settings, ...(parsed.settings ?? {}) }
      }
    } catch {
      // A corrupt state file must never stop the POS from starting.
      return defaults()
    }
  }

  get(): Readonly<UpdateStoreData> {
    return this.data
  }

  update(patch: Partial<UpdateStoreData>): void {
    this.data = { ...this.data, ...patch }
    this.persist()
  }

  /** Atomic write (temp file + rename) so a crash mid-write can't leave half a JSON file. */
  private persist(): void {
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      const tmp = `${this.filePath}.tmp`
      writeFileSync(tmp, JSON.stringify(this.data, null, 2))
      renameSync(tmp, this.filePath)
    } catch {
      // best-effort: losing a status field is better than crashing the register
    }
  }
}
