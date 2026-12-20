# Code signing (not enabled yet)

Builds are **unsigned** today and work that way. Windows shows "More info > Run anyway" on the
first manual install only. Updates are not affected (the app updates itself, per user).

## Why `publisherName` stays off until you have a certificate
When `win.signtoolOptions.publisherName` is set, `electron-updater` checks the signature of every
downloaded update against that name. An unsigned installer then fails the check and updates stop.
So turn signing on in one step, never half way.

## What to do when you have a certificate
1. Buy a Windows code signing certificate.
   - **OV** (`.pfx` + password): cheap, SmartScreen reputation builds slowly.
   - **EV / cloud HSM** (DigiCert KeyLocker, Azure Trusted Signing, SSL.com eSigner): instant reputation,
     but the key cannot be exported as a `.pfx`; use the vendor's signing tool via
     `win.signtoolOptions.sign` (a custom sign script) or `win.azureSignOptions`.
2. Add GitHub repo secrets (Settings > Secrets and variables > Actions):
   - `CSC_LINK`: base64 of the `.pfx` (`base64 -w0 cert.pfx`) or an https URL to it
   - `CSC_KEY_PASSWORD`: its password
   (Azure Trusted Signing instead uses `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`.)
3. In `.github/workflows/release.yml`, uncomment the two `CSC_` env lines on the
   "Build installer and publish" step (and the same two in `build-check.yml` if you want PR builds signed).
4. In `electron-builder.yml`, uncomment the `signtoolOptions` block and set
   `publisherName` to the **exact Subject common name** on the certificate (e.g. `Vantis Inc.`).
   It is written into `app-update.yml`, and `electron-updater` then verifies each update's signature.
5. Ship one signed release. Pharmacies on unsigned builds can update to a signed build only if the
   old build has no `publisherName` (true for every build shipped before this step), so this works.
6. Verify: `signtool verify /pa /v dist\vantispos-<version>-setup.exe` on Windows.

Never commit the certificate or password. Secrets live only in GitHub Actions.
