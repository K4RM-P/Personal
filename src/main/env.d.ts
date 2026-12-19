/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Portal origin baked in at build time. Defaults to the placeholder in licenseService.ts. */
  readonly MAIN_VITE_PORTAL_URL?: string
  /** Non-production builds only: override the embedded license public key (local portal testing). */
  readonly MAIN_VITE_LICENSE_PUBLIC_KEY?: string
}
interface ImportMeta {
  readonly env: ImportMetaEnv
}
