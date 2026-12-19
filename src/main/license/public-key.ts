/**
 * Ed25519 public key (base64 SPKI DER) used to verify license tokens issued by the Vantis portal.
 *
 * TODO(release): DEV PLACEHOLDER. This key was generated locally for development and tests; its
 * private half lives only in the gitignored file .local/dev-license-private.pkcs8.b64. Before
 * shipping, replace it with the production key printed by the portal's `npm run keys:generate`
 * (or fetched once from GET /api/license/public-key) and commit it here.
 *
 * Non-production builds may override it with MAIN_VITE_LICENSE_PUBLIC_KEY (e.g. a local portal's
 * key) — see docs/license-and-support.md. Production builds ignore the override.
 */
export const EMBEDDED_LICENSE_PUBLIC_KEY_BASE64 =
  'MCowBQYDK2VwAyEAwtzcxcr3Gti7NGUG8dm9v4350RsoI5GrFMl/DHetxSY='

export function getLicensePublicKey(): string {
  const override = import.meta.env.MAIN_VITE_LICENSE_PUBLIC_KEY as string | undefined
  if (override && import.meta.env.MODE !== 'production') return override.trim()
  return EMBEDDED_LICENSE_PUBLIC_KEY_BASE64
}
