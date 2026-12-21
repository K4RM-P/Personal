# Code signing (Azure Artifact Signing)

Builds are unsigned today, so Windows shows a SmartScreen warning on first install
(see the help page `windows-warning`). The release workflow is ready to sign with
Azure Artifact Signing (formerly Trusted Signing). It switches on by itself when the
secrets below exist. With none of them, the build is unsigned and still succeeds.

## One-time Azure setup
1. Create an Artifact Signing account and complete identity validation for Vantis.
2. Create a certificate profile (type: Public Trust).
3. Create an app registration (service principal) and give it the role
   **Artifact Signing Certificate Profile Signer** on the account.

## GitHub settings (repository, Settings, Secrets and variables, Actions)
Secrets (all six must exist, or signing stays off):

| Name | Value |
| --- | --- |
| `AZURE_TENANT_ID` | Directory (tenant) ID |
| `AZURE_CLIENT_ID` | App registration client ID |
| `AZURE_CLIENT_SECRET` | App registration secret |
| `AZURE_SIGNING_ENDPOINT` | Regional endpoint, e.g. `https://eus.codesigning.azure.net` |
| `AZURE_SIGNING_ACCOUNT` | Signing account name |
| `AZURE_CERT_PROFILE` | Certificate profile name |

Variable: `AZURE_PUBLISHER_NAME`, the certificate subject exactly as validated. electron-builder
requires it. If the secrets are set but this is missing, the release fails with a clear message
instead of shipping a bad update chain.

## What happens
The workflow passes `win.azureSignOptions` to electron-builder on the command line. Once builds are
signed, electron-updater verifies each update's signature against the publisher name, so after the
first signed release, unsigned builds will no longer be accepted as updates. Already installed
unsigned copies accept the first signed update normally.

To check the result, download the installer and open its Properties, Digital Signatures tab.
