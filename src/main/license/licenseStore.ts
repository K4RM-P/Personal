import type { PrismaClient } from '@prisma/client'
import { getSetting, setSetting } from '../db/queries/settingsQueries'
import { decryptSecret, encryptSecret, isSecureStorageAvailable } from '../payment/credentialStore'

/** Persistence seam so LicenseService can be tested without Electron or a database. */
export interface LicenseStore {
  get(key: string): Promise<string>
  set(key: string, value: string): Promise<void>
}

export interface SecretCodec {
  available(): boolean
  encrypt(plain: string): string
  decrypt(enc: string): string
}

export const LICENSE_KEYS = {
  keyEnc: 'license.keyEnc',
  tokenEnc: 'license.tokenEnc',
  deviceId: 'license.deviceId',
  firstLaunchAt: 'license.firstLaunchAt',
  lastSuccessfulCheckAt: 'license.lastSuccessfulCheckAt',
  portalUrlOverride: 'license.portalUrlOverride',
  bookingUrl: 'license.bookingUrl'
} as const

export function createSettingsLicenseStore(db: PrismaClient): LicenseStore {
  return {
    get: (key) => getSetting(db, key),
    set: (key, value) => setSetting(db, key, value)
  }
}

/** OS-keychain-backed codec (Electron safeStorage via credentialStore). Never plaintext. */
export const safeStorageCodec: SecretCodec = {
  available: () => {
    try {
      return isSecureStorageAvailable()
    } catch {
      return false
    }
  },
  encrypt: encryptSecret,
  decrypt: decryptSecret
}
