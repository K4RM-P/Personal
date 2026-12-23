import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'fs'
import { basename, join } from 'path'
import type { DriveBackupEntry } from '../../shared/types'
import { GoogleError } from './googleConfig'
import { FOLDER_MIME, matchesLocalFile, type DriveClient, type DriveFile } from './driveClient'

export const DRIVE_FOLDER_NAME = 'Vantis Backups'
/** What the folder was called before. Still searched, never written to. */
export const OLD_DRIVE_FOLDER_NAME = 'PharmacyPOS Backups'
const BACKUP_PREFIX = 'PHARMACY_POS_BACKUP_'
const DATABASE_FILE = 'backup.sqlite'
const METADATA_FILE = 'backup-metadata.json'
const DAY_MS = 24 * 60 * 60 * 1000

interface BackupFolder extends DriveFile {
  /** Every file was compared with Google's copy after uploading. */
  checked: boolean
  fromOldFolder: boolean
}

const rootFolders = (drive: DriveClient, name: string): Promise<DriveFile[]> =>
  drive.list(`name='${name}' and mimeType='${FOLDER_MIME}'`)

/** Finds or creates the main folder. Also a cheap way to test the connection before a backup. */
export async function openBackupFolder(drive: DriveClient): Promise<string> {
  const [found] = await rootFolders(drive, DRIVE_FOLDER_NAME)
  return found?.id ?? drive.createFolder(DRIVE_FOLDER_NAME)
}

async function listBackupFolders(drive: DriveClient): Promise<BackupFolder[]> {
  const backups: BackupFolder[] = []
  for (const name of [DRIVE_FOLDER_NAME, OLD_DRIVE_FOLDER_NAME]) {
    for (const root of await rootFolders(drive, name)) {
      const children = await drive.list(`'${root.id}' in parents and mimeType='${FOLDER_MIME}'`)
      for (const child of children) {
        if (!child.name.startsWith(BACKUP_PREFIX)) continue
        backups.push({
          ...child,
          checked: child.appProperties?.vantisChecked === '1',
          fromOldFolder: name === OLD_DRIVE_FOLDER_NAME
        })
      }
    }
  }
  return backups
}

const filesIn = (drive: DriveClient, folderId: string): Promise<DriveFile[]> =>
  drive.list(`'${folderId}' in parents and mimeType!='${FOLDER_MIME}'`)

/**
 * Uploads every file of a finished local backup into its own dated folder, then compares size and
 * checksum of each one with Google's copy. Only then is the folder marked as a good backup.
 */
export async function uploadBackup(
  drive: DriveClient,
  rootId: string,
  backupDir: string,
  onProgress: (percent: number) => void = () => undefined
): Promise<{ folderId: string; fileCount: number }> {
  const names = readdirSync(backupDir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name)
  const sizes = new Map(names.map((name) => [name, statSync(join(backupDir, name)).size]))
  const total = [...sizes.values()].reduce((sum, size) => sum + size, 0) || 1
  const metadata = JSON.parse(readFileSync(join(backupDir, METADATA_FILE), 'utf-8')) as {
    timestamp: string
    posVersion?: string
    backupHost?: string
    dataSnapshot?: Record<string, number>
  }

  const folderId = await drive.createFolder(basename(backupDir), rootId)
  try {
    let done = 0
    const ids = new Map<string, string>()
    for (const name of names) {
      const id = await drive.upload(join(backupDir, name), name, folderId, (sent) =>
        onProgress(Math.floor(((done + sent) / total) * 100))
      )
      ids.set(name, id)
      done += sizes.get(name) ?? 0
    }

    for (const name of names) {
      const path = join(backupDir, name)
      for (let attempt = 0; ; attempt++) {
        const id = ids.get(name)!
        if (await matchesLocalFile(await drive.get(id), path)) break
        if (attempt > 0)
          throw new GoogleError(
            'mismatch',
            `Google's copy of ${name} does not match this computer, so this backup was not kept.`
          )
        await drive.remove(id)
        ids.set(name, await drive.upload(path, name, folderId))
      }
    }

    await drive.setAppProperties(folderId, {
      vantisChecked: '1',
      vantisTime: metadata.timestamp,
      vantisVersion: metadata.posVersion ?? '',
      vantisComputer: (metadata.backupHost ?? '').slice(0, 30),
      vantisSales: String(metadata.dataSnapshot?.salesCount ?? 0),
      vantisCustomers: String(metadata.dataSnapshot?.customersCount ?? 0)
    })
  } catch (error) {
    // Best effort: an unfinished folder is never offered for restore and expires like any other.
    await drive.remove(folderId).catch(() => undefined)
    throw error
  }
  return { folderId, fileCount: names.length }
}

/**
 * Deletes backups over `retentionDays` old, except each computer's newest good one, whatever its
 * age. Ages use Google's dates and count back from the newest good backup at the latest, so a
 * wrong clock on this computer can't wipe the history.
 */
export async function deleteExpiredBackups(
  drive: DriveClient,
  retentionDays: number,
  now = Date.now()
): Promise<number> {
  const created = (f: BackupFolder): number => Date.parse(f.createdTime ?? '')
  const backups = (await listBackupFolders(drive))
    .filter((f) => !Number.isNaN(created(f)))
    .sort((a, b) => created(b) - created(a))
  const good = backups.filter((f) => f.checked)
  if (good.length === 0) return 0

  const keep = new Set<string>()
  const computers = new Set<string>()
  for (const f of good) {
    const computer = f.appProperties?.vantisComputer ?? ''
    if (!computers.has(computer)) keep.add(f.id)
    computers.add(computer)
  }

  const cutoff = Math.min(now, created(good[0])) - retentionDays * DAY_MS
  const expired = backups.filter((f) => !keep.has(f.id) && created(f) < cutoff)
  let firstError: unknown = null
  for (const f of expired) {
    try {
      await drive.remove(f.id)
    } catch (error) {
      firstError ??= error
    }
  }
  if (firstError) throw firstError
  return expired.length
}

/** `PHARMACY_POS_BACKUP_2026-12-01_14-05-09-123` -> ISO time, for backups made before labels. */
function timeFromName(name: string): string | null {
  const m = /(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)-(\d\d)-(\d{3})$/.exec(name)
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z` : null
}

/** Newest first. New backups that were never fully checked are left out. */
export async function listDriveBackups(drive: DriveClient): Promise<DriveBackupEntry[]> {
  return (await listBackupFolders(drive))
    .filter((f) => f.checked || f.fromOldFolder)
    .map((f) => {
      const p = f.appProperties ?? {}
      return {
        id: f.id,
        timestamp: p.vantisTime || timeFromName(f.name) || f.createdTime || '',
        posVersion: p.vantisVersion ?? '',
        computer: p.vantisComputer ?? '',
        dataSnapshot: f.checked
          ? { salesCount: Number(p.vantisSales), customersCount: Number(p.vantisCustomers) }
          : null,
        checked: f.checked
      }
    })
    .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1))
}

/**
 * Downloads what a restore needs (the database and its checksum list) into a new folder under
 * `intoDir`, each checked against Google's size and checksum. `restoreBackup` then checks the
 * database against the checksum recorded when the backup was made.
 */
export async function downloadBackup(
  drive: DriveClient,
  backupId: string,
  intoDir: string,
  onProgress: (percent: number) => void = () => undefined
): Promise<string> {
  // The id comes from the screen, so only accept a backup we can list ourselves.
  const backup = (await listBackupFolders(drive)).find((f) => f.id === backupId)
  const files = backup ? await filesIn(drive, backup.id) : []
  const wanted = files.filter((f) =>
    [DATABASE_FILE, `${DATABASE_FILE}-wal`, METADATA_FILE].includes(f.name)
  )
  for (const name of [DATABASE_FILE, METADATA_FILE]) {
    if (wanted.filter((f) => f.name === name).length !== 1)
      throw new GoogleError(
        'notFound',
        'That backup is not complete in Google Drive. Pick another.'
      )
  }

  const total = wanted.reduce((sum, f) => sum + Number(f.size ?? 0), 0) || 1
  const dir = join(intoDir, 'backup')
  mkdirSync(dir, { recursive: true })
  try {
    let done = 0
    for (const file of wanted) {
      await drive.download(file, join(dir, file.name), (received) =>
        onProgress(Math.floor(((done + received) / total) * 100))
      )
      done += Number(file.size ?? 0)
    }
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
  return dir
}
