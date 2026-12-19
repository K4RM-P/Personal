import {
  LICENSE_RESTRICTED_CODE,
  LICENSE_RESTRICTED_MESSAGE,
  isLicenseActionAllowed,
  type LicenseAction
} from '../../shared/license'
import type { LicenseService } from './licenseService'
import { saleTracker } from './saleTracker'

let service: LicenseService | null = null

export function setLicenseService(s: LicenseService | null): void {
  service = s
}

export function getLicenseService(): LicenseService | null {
  return service
}

export class LicenseRestrictedError extends Error {
  readonly code = LICENSE_RESTRICTED_CODE
  constructor() {
    // The code prefix survives Electron's IPC error wrapping so the renderer can detect it.
    super(`${LICENSE_RESTRICTED_CODE}: ${LICENSE_RESTRICTED_MESSAGE}`)
    this.name = 'LicenseRestrictedError'
  }
}

/**
 * Main-process license guard, used like requireManager(). Throws LICENSE_RESTRICTED only when
 * the signed-token-derived state is restricted and the action isn't part of an in-progress
 * sale. Fails open when the service isn't running.
 */
export function assertLicenseAllows(action: LicenseAction): void {
  if (!service) return
  const { state } = service.getStatus()
  if (!isLicenseActionAllowed(state, action, { saleInProgress: saleTracker.isInProgress() })) {
    throw new LicenseRestrictedError()
  }
}
