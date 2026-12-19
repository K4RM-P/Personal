# License checking and "Report a problem"

API contract with the portal: `docs/license-api.md` (copied from the portal repo; the lead syncs changes).

## How licensing works
- `src/main/license/`: `licenseService.ts` (activate / check / schedule), `verifyToken.ts` (pure Ed25519 verify, alg EdDSA only, `dev` must match, `exp` in future), `saleTracker.ts`, `licenseRuntime.ts` (`assertLicenseAllows`), `public-key.ts`.
- Pure decision logic is in `src/shared/license.ts`: `resolveEffectiveLicense` and `isLicenseActionAllowed`. Restriction can only come from a verified signed token, or from the offline / not-activated clocks below. There is no kill switch.
- Key and last token are stored encrypted with Electron `safeStorage` in the `Setting` table (`license.*`). If secure storage is unavailable, activation is refused (never plaintext). Only the last 4 characters of the key are ever logged or sent to the renderer.
- Checks: 5 s after startup, every 6 h, and Manager "Check now". 10 s timeout. Deferred while a sale is in progress (runs when it ends). 404 `device_not_activated` triggers activate. Network/5xx/401 never downgrade the state.
- States: valid token = its state. No usable token + key: grace "offline" until 30 days after last successful check, then restricted `offline_too_long`. No key: grace `not_activated` for 30 days from first launch of this version (`license.firstLaunchAt`), then restricted.
- Restricted ("read-only mode") blocks: new sales, completing sales, taking payments, refunds/voids, tab/credit charges, product/price/pricing-tier edits, catalogue import/promote. Always allowed: viewing, reports (view/export/print), backup/restore, Settings -> License, Report a problem, login.
- In-progress sale: the renderer calls `sale:setInProgress` (cart non-empty / tenders / pay modal). Main lets that sale's payment + completion pass even if the state flips; the next sale is refused (`sale.begin`). The flag expires 30 min after the last heartbeat (renderer heartbeats every 5 min).
- Errors cross IPC as `LICENSE_RESTRICTED: <friendly text>`; the renderer uses `friendlyErrorMessage()`.

## Testing against a local portal
1. In the portal repo: `npm run keys:generate`; run the portal on http://localhost:3000.
2. Build/run the POS with `.env`: `MAIN_VITE_PORTAL_URL=http://localhost:3000` and `MAIN_VITE_LICENSE_PUBLIC_KEY=<portal public key>` (the key override is ignored in production builds), then `npm run dev`. Or leave the build alone and set the portal address in Settings -> License -> Advanced (the public key still has to match).
3. Settings -> License: enter a key from the portal and Activate.

## Dev tokens without a portal
`.local/dev-license-private.pkcs8.b64` (gitignored) holds the private half of the DEV placeholder public key in `public-key.ts`.
`npx tsx scripts/dev-license-token.ts <deviceId> restricted subscription_canceled` prints a token (deviceId is shown in Settings -> License). Tests generate throwaway keys at run time.
Before release replace `EMBEDDED_LICENSE_PUBLIC_KEY_BASE64` with the production key.

## Report a problem
- Entry points: Help menu -> "Report a problem…" (Electron menu) and a header button; works for all roles and license states.
- Form: what happened (required), expected (optional), severity low/normal/urgent, optional screenshot (`webContents.capturePage()` of the Vantis window only, PNG <= 5 MB).
- Diagnostics (`src/main/support/diagnostics.ts`): app version, OS, device name, license state, printer/scanner/terminal types + status, DB size, last backup, last 200 log lines. Everything passes `scrubDiagnostics` (emails, phones, postal codes, street addresses, customer names from the Customer table, DINs, tab/credit/ledger fields, card numbers, user-profile paths). The typed description is not scrubbed; the form warns not to include patient info.
- "See what will be sent" shows the exact JSON; when opened, that same object is what gets POSTed.
- Sending: multipart POST to `${portalUrl}/api/tickets/from-device`; diagnostics capped to 256 KB by dropping the oldest log lines first.
- Offline queue: `userData/support-queue/*.json` (+ `.png`). Network/5xx/429/device_not_activated retry at 1m, 5m, 30m, 2h, 6h (cap), honouring Retry-After; a tick runs every minute and on startup. Other 4xx are not retried (kept, marked failed). With no license key the report waits and is sent once activated.

## License key input
Keys are `VNTS-` + 6 groups of 5 Crockford base32 characters. The POS normalises what is typed or pasted (case, spaces, dashes, underscores ignored; O to 0, I/L to 1) via `normalizeLicenseKeyInput` before sending/storing; input that doesn't match the shape is sent trimmed as-is (the server treats it as opaque).
