# Releasing Vantis POS

Pharmacies update themselves from GitHub Releases (this public repo). You only tag a version.
Prereleases (tag with a hyphen, e.g. `v1.4.0-beta.1`) go only to installs with
Settings > Updates > **Get updates early** ON. Everyone else gets normal releases only.

## 1. (Optional) Release notes
Edit `RELEASE_NOTES.md` (plain, short). It is shown above the auto-generated commit list and is the
"What's new" in the app. Commit it.

## 2. Test release on Altona first
```
npm version prerelease --preid beta     # 1.3.0 -> 1.3.1-beta.0, commits and tags
git push --follow-tags
```
GitHub Actions runs typecheck + tests, builds, and publishes a **prerelease**. Turn on
"Get updates early" at Altona; it updates within ~4 hours (or click Check for updates).

## 3. Release to everyone
```
npm version patch      # or: npm version minor
git push --follow-tags
```
(From a beta, `npm version patch` gives the plain next version, e.g. 1.3.1.)

## 4. Check it worked
- GitHub > Releases > the new version has the `.exe`, `.exe.blockmap` and `latest.yml`
  (prereleases: `beta.yml` instead of `latest.yml`; that is normal).
- Portal Devices list shows each pharmacy's app version moving to the new number.
- Locally on a pharmacy PC: Settings > Updates shows the version and last check result.

## Google Drive backup
Works only in releases built while the GitHub secrets `GOOGLE_DRIVE_CLIENT_ID` and
`GOOGLE_DRIVE_CLIENT_SECRET` exist. Setup steps: `docs/google-drive-setup.md`. The **Build app** log
says `Google Drive backup: ON` or `OFF`.

## Roll back
Never downgrade. Publish a **higher** version that reverts the change:
`git revert <bad commit>`, then `npm version patch`, `git push --follow-tags`.
Installed apps never go backwards automatically.

## Where data and backups live on a pharmacy PC
`%APPDATA%\vantispos\` (paste in Explorer):
- `pharmapos.db` live database
- `pre-update-backups\` the last 5 copies taken before an update, named
  `pre-update-<old>-to-<new>-<time>.db`
- `update-state.json` last run version, update settings
- `logs\` daily logs (search for `UPDATE`)
To restore by hand: close Vantis, copy a backup over `pharmapos.db`.
If an update's migration fails, Vantis restores the backup itself, shows
"Update couldn't finish. Your data is safe. Contact Vantis." and keeps looking for a fixed version.

## First install for a new pharmacy
1. Download `vantispos-<version>-setup.exe` from the latest GitHub Release (Chrome Remote Desktop or in person).
2. Windows warning: click **More info > Run anyway** (unsigned app; only the first install shows it).
3. Enter the license key.
From then on updates are automatic: downloaded in the background, installed when Vantis is closed,
or between 1:00 and 5:00 AM when no sale has been open for 30 minutes. Never during a sale.

## How updates behave
Check 30 s after start, then every 4 h. Install only with no sale open. Per-user install: no admin prompt.
Updates work even when the license is in read-only mode.
