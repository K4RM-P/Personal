import { OrderingError } from '../types'
import { createFakeAdapter } from './fake'
import { kfFtpAdapter } from './kfFtp'
import { manualAdapter } from './manual'
import { mckessonDirectAdapter } from './mckessonDirect'
import { mckessonFileAdapter } from './mckessonFile'
import type { SupplierAdapter } from './types'

let packaged = true
/** Called once from main/index.ts with app.isPackaged. Defaults to packaged (fake blocked). */
export function setPackagedBuild(isPackaged: boolean): void {
  packaged = isPackaged
}

export function fakeAllowed(): boolean {
  return !packaged
}

export function listAdapterKeys(): { key: string; label: string }[] {
  const base = [
    { key: 'manual', label: 'Manual / export' },
    { key: 'mckesson-file', label: 'McKesson order file' },
    { key: 'mckesson-direct', label: 'McKesson direct (Web Services / Hub API)' },
    { key: 'kf-ftp', label: 'Kohl & Frisch FTP' }
  ]
  return fakeAllowed() ? [...base, { key: 'fake', label: 'Fake supplier (demo)' }] : base
}

export function getAdapter(key: string): SupplierAdapter {
  switch (key) {
    case 'manual':
      return manualAdapter
    case 'mckesson-file':
      return mckessonFileAdapter
    case 'mckesson-direct':
      return mckessonDirectAdapter
    case 'kf-ftp':
      return kfFtpAdapter
    case 'fake':
      return createFakeAdapter(fakeAllowed())
    default:
      throw new OrderingError(`Unknown ordering method: ${key}`)
  }
}
