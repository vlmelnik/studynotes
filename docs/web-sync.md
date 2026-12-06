# Google Drive sync in the web build

The web build (`npm run build:web`, the same code Capacitor will wrap for
Android) syncs the library with Google Drive when it is built with a Google
OAuth client id for web applications:

```sh
STUDYNOTES_WEB_GOOGLE_CLIENT_ID=<id>.apps.googleusercontent.com npm run build:web
```

Without the variable, `capabilities.driveSync` is false and the Drive button
and settings stay hidden. The client id is public: a browser OAuth client has
no secret, so nothing secret goes into the build.

## How it works

- Sign-in uses Google Identity Services (GIS), OAuth 2.0 token model, scope
  `https://www.googleapis.com/auth/drive.file` only. The GIS script
  (`https://accounts.google.com/gsi/client`) is loaded when the user clicks
  "Sign in with Google", not before. Code: `src/renderer/google-token.js`.
- Access tokens live in memory only. App state (IndexedDB) keeps the account
  label (`drive-account.json`) and the sync state (`drive-sync-state.json`),
  never a token.
- A token lasts about an hour. GIS renews it in a pop-up with `prompt: ''`,
  which closes by itself once the user has agreed. Browsers block pop-ups
  that do not follow a click, so only a sync the user starts (Sync now, the
  cloud button, Ctrl+S) may renew it; the 15-minute timer passes
  `{ background: true }` and never opens Google. After expiry, and after every
  reload, the status asks for one click. A blocked pop-up is reported as a
  warning. A Google sign-in problem stops the whole pass at the first file
  (it would fail every file the same way).
- A renewal never opens the account chooser: the user could pick another
  account while the app still shows the old one. When Google answers a
  silent renewal with `consent_required`, `login_required`,
  `interaction_required` or `access_denied`, or rejects the token for good
  (401 after a renewal), the browser signs out and Settings offers "Sign in
  with Google" again. That sign-in records the chosen account; the sync
  state is kept for it.
- Signing out (and closing the page) ends a running sync: it can finish its
  current request, but it gets no new token and can no longer change a
  library file, write the sync state or report a status.
- The sync is the shared engine (`src/core/sync.js`) with the shared Drive
  client (`src/core/drive.js`): same folder layout, same appProperties, same
  three-way MD5 rules as the desktop. Code: `src/renderer/web-cloud.js`.
- The web build only syncs the library. It never reads or creates the
  desktop-only `PDF/` and `Backups/` folders.
- Linking StudyNotes Pro to the Google account needs an ID token (`openid`)
  and is not offered on the web yet.
- The build adds Google to the page's Content Security Policy only when a
  client id is set: `script-src https://accounts.google.com/gsi/client`,
  `style-src https://accounts.google.com/gsi/style`, `frame-src
  https://accounts.google.com/gsi/`, `connect-src https://accounts.google.com/gsi/
  https://www.googleapis.com/drive/v3/ https://www.googleapis.com/upload/drive/v3/`.

## What the maintainer creates in Google Cloud

Use the Google Cloud project that already holds the desktop client
(Drive API enabled, consent screen with the `drive.file` scope).

1. APIs & Services → Credentials → Create credentials → OAuth client ID →
   Application type **Web application**. Name it, for example,
   "StudyNotes Web".
2. **Authorised JavaScript origins**: every origin that serves the web build,
   exactly as the browser shows it: scheme, host and port, no path, no
   trailing slash, no wildcard. For example `https://notes.example.org` and,
   for local tests, `http://localhost:8080`. Redirect URIs are not needed
   for the token model.
3. OAuth consent screen → Authorised domains: add the domain of the hosted
   origin.
4. Build with `STUDYNOTES_WEB_GOOGLE_CLIENT_ID` set to the new client id.

The host must not send `Cross-Origin-Opener-Policy: same-origin`: the sign-in
pop-up needs `same-origin-allow-popups` or no COOP header.

## Same project, same files (to verify)

With `drive.file`, Google gives an app access only to files that the app
created or the user opened with it. Google grants this per Cloud project,
not per OAuth client, so files created by the desktop client should be
visible to the web client only when both clients belong to the **same**
project. A web client from another project sees an empty Drive and creates a
second "StudyNotes Library" folder.

This has not been checked against real Google accounts yet. To check:

1. Sign in on the desktop and sync a library with at least one notebook.
2. Open the web build (served from an authorised origin), sign in with the
   same Google account and click Sync now.
3. Expected: the notebook appears in the browser and Drive still has one
   "StudyNotes Library" folder. A second root folder means the clients are in
   different projects.

## Open points

- Large files: uploads above 5 MB use Drive's resumable upload, which reads
  the `Location` and `Range` response headers. Check in a real browser that
  Google exposes them to the page (CORS).
- Android: GIS pop-ups do not work inside a WebView. The Capacitor app needs
  a native Google sign-in that implements the same token provider interface
  (`signIn`, `getAccessToken({ force })`, `restore`, `setHint`, `signOut`).
- Sign-out only forgets the token; it does not revoke the grant (the revoke
  endpoint is outside the allowed CSP sources). The token expires within the
  hour.
