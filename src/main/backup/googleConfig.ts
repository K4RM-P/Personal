/**
 * Google OAuth client for Drive backup. Release builds bake the values in from the GitHub Actions
 * secrets GOOGLE_DRIVE_CLIENT_ID and GOOGLE_DRIVE_CLIENT_SECRET (see docs/google-drive-setup.md).
 * Development falls back to the same names in .env. A build with neither still works; the
 * Google Drive card then says it isn't available yet.
 */
export interface GoogleCredentials {
  clientId: string
  clientSecret: string
}

export interface GoogleEndpoints {
  auth: string
  token: string
  userInfo: string
  drive: string
  upload: string
  /** Fetched before sign-in to tell "no internet" apart from a slow person. */
  reachable: string
}

export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  userInfo: 'https://www.googleapis.com/oauth2/v2/userinfo',
  drive: 'https://www.googleapis.com/drive/v3',
  upload: 'https://www.googleapis.com/upload/drive/v3',
  reachable: 'https://accounts.google.com/.well-known/openid-configuration'
}

export const DRIVE_NOT_AVAILABLE_MESSAGE = "Google Drive isn't available in this version yet"

/** Null unless both values are present. */
export function getGoogleCredentials(): GoogleCredentials | null {
  const env = import.meta.env
  const clientId = (
    env.MAIN_VITE_GOOGLE_DRIVE_CLIENT_ID ||
    process.env.GOOGLE_DRIVE_CLIENT_ID ||
    ''
  ).trim()
  const clientSecret = (
    env.MAIN_VITE_GOOGLE_DRIVE_CLIENT_SECRET ||
    process.env.GOOGLE_DRIVE_CLIENT_SECRET ||
    ''
  ).trim()
  return clientId && clientSecret ? { clientId, clientSecret } : null
}

export type GoogleErrorKind =
  | 'offline'
  | 'revoked'
  | 'cancelled'
  | 'timeout'
  | 'storageFull'
  | 'mismatch'
  | 'notFound'
  | 'unavailable'
  | 'other'

/** An error whose message is safe and clear enough to show on screen as is. */
export class GoogleError extends Error {
  constructor(
    readonly kind: GoogleErrorKind,
    message: string
  ) {
    super(message)
  }
}

export const OFFLINE_MESSAGE = 'Vantis could not reach Google. Check the internet connection.'
export const REVOKED_MESSAGE =
  'Google access was removed or has expired. Connect Google Drive again.'
