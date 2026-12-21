/**
 * Ed25519 public key (base64 SPKI DER) used to verify license tokens issued by the Vantis portal.
 * This is the production key served by https://vantis-portal.vercel.app/api/license/public-key.
 *
 * Non-production builds may override it with MAIN_VITE_LICENSE_PUBLIC_KEY (e.g. a local portal's
 * key) — see docs/license-and-support.md. Production builds ignore the override.
 */
export const EMBEDDED_LICENSE_PUBLIC_KEY_BASE64 =
  'MCowBQYDK2VwAyEAZzlmoWMu2WhwTvvSAkYu2rdFajZnblCY2o2dNBGiqSU='

export function getLicensePublicKey(): string {
  const override = import.meta.env.MAIN_VITE_LICENSE_PUBLIC_KEY as string | undefined
  if (override && import.meta.env.MODE !== 'production') return override.trim()
  return EMBEDDED_LICENSE_PUBLIC_KEY_BASE64
}
