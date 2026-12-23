# Google Drive backup: owner setup

Do this once. It takes about 15 minutes. Every pharmacy then signs in with its own Google account,
and Vantis can only see the files it created itself.

Until both GitHub secrets exist, releases still build and the app says
"Google Drive isn't available in this version yet".

## 1. Create the Google project

1. Go to <https://console.cloud.google.com/> and sign in with the Google account that should own
   this for Vantis. Use a company account you will keep.
2. In the project menu at the top, choose **New project**. Name it `Vantis` and create it. Make sure
   it is the selected project.
3. Open <https://console.cloud.google.com/apis/library/drive.googleapis.com> and press **Enable**.

## 2. Set up the sign-in page

1. Open <https://console.cloud.google.com/auth/overview> (**Google Auth Platform**) and press
   **Get started**.
2. App name: `Vantis`. Support email: your support address.
3. Audience: choose **External**. Not Internal, and not Personal.
4. Add a contact email, accept the policy and create it.
5. Open **Data Access**, press **Add or remove scopes**, and add only these two:
   - `https://www.googleapis.com/auth/drive.file`
   - `https://www.googleapis.com/auth/userinfo.email`
6. Do not upload a logo. A logo or a verified app name needs Google's brand check. You can do that
   later.

## 3. Publish it (do not skip)

1. Open **Audience**. Under **Publishing status**, press **Publish app** and confirm.
2. Check that the status now says **In production**.

While the status is **Testing**, Google ends every sign-in after 7 days, and only the test users you
list can connect. Each pharmacy would have to reconnect every week.

`drive.file` is a non-sensitive permission, so Google does not require app verification for it.

## 4. Create the desktop client

1. Open **Clients** and press **Create client**.
2. Application type: **Desktop app**. Name: `Vantis desktop`. Press **Create**.
3. Copy the **Client ID** and the **Client secret** right away. Google shows the full secret only
   once. If you lose it, add a new secret to the same client.

Do not paste them in chat, email, code or an issue.

## 5. Add the two GitHub secrets

1. Open <https://github.com/K4RM-P/Personal/settings/secrets/actions>.
2. Press **New repository secret**. Name: `GOOGLE_DRIVE_CLIENT_ID`. Paste the client ID. Save.
3. Press **New repository secret** again. Name: `GOOGLE_DRIVE_CLIENT_SECRET`. Paste the client
   secret. Save.

The next release includes them. In that release's **Build app** step, the log says
`Google Drive backup: ON`. The values are never printed.

## 6. Check it on one pharmacy PC

1. Settings > Google Drive backup > **Connect Google Drive**. Sign in and leave the Google Drive box
   ticked.
2. Press **Back up now**. Wait for "Backed up and checked".
3. In Google Drive, open the **Vantis Backups** folder and look for today's backup.
4. Come back after 8 days. If it still says connected and has a recent good backup, the publishing
   status is right.

## Good to know

- The client secret of a desktop app is not truly secret: anyone with the installer can dig it out.
  Google expects this. It gives nobody access to a pharmacy's Drive. PKCE and each person's own
  sign-in protect that.
- Google deletes clients that nobody uses for 6 months, and ends a sign-in that is not used for
  6 months.
- One Google account can have 100 active sign-ins per client. After that the oldest stops working.
- Backups hold customer and sales records and are not encrypted by Vantis before upload. Use a
  pharmacy-owned Google account with 2-step verification.
- Developers: put the same two names in `.env`. Pull request builds never get the secrets.

## Google's own pages (checked 2026-12-23)

- Publishing status, 7-day limit, test users: <https://support.google.com/cloud/answer/15549945>
- When sign-ins expire: <https://developers.google.com/identity/protocols/oauth2#expiration>
- Desktop app sign-in and PKCE: <https://developers.google.com/identity/protocols/oauth2/native-app>
- Creating clients, secret shown once: <https://support.google.com/cloud/answer/15549257>
- Drive permissions: <https://developers.google.com/workspace/drive/api/guides/api-specific-auth>
- When verification is needed: <https://support.google.com/cloud/answer/13463073>
- Resumable uploads: <https://developers.google.com/workspace/drive/api/guides/manage-uploads>
