// Google access tokens for the web / WebView build: Google Identity Services
// (GIS), OAuth 2.0 token model, scope drive.file. The GIS script is loaded
// only when the user starts signing in. Tokens stay in memory: a reload
// forgets them, and the next sync asks GIS again without a prompt
// (prompt: ''), which needs no clicks once the user has agreed.
//
// The provider is the token half of the interface DriveRemote needs:
// getAccessToken({ force }) -> access token, with error codes that
// src/core/sync.js and the cloud service understand.

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const GIS_SRC = 'https://accounts.google.com/gsi/client';
const EXPIRY_MARGIN_MS = 60 * 1000;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

function authError(message, code) { return Object.assign(new Error(message), { code }); }

// GIS renews a token in a pop-up, even without a prompt. Browsers block
// pop-ups that do not follow a click. (Timers never get here: background
// syncs pass allowPrompt: false.)
function hasUserActivation() {
  const ua = globalThis.navigator && globalThis.navigator.userActivation;
  return !ua || ua.isActive;
}
const expired = () => authError('Google sign-in expired – click Sync now to continue', 'NOT_SIGNED_IN');
const blocked = () => authError('The Google sign-in window was blocked. Allow pop-ups for this site and try again.', 'AUTH_POPUP_BLOCKED');
// Silent renewal failed because Google wants to see the user. A renewal never
// opens the account chooser itself (the user could pick another account while
// the app still shows the old one): it asks for a real sign-in instead.
const NEEDS_USER = new Set(['consent_required', 'login_required', 'interaction_required', 'access_denied']);
const signInAgain = () => authError('Google needs you to sign in again', 'AUTH_SIGN_IN_REQUIRED');

let gisLoading = null;

/** Adds the GIS script once and resolves with `google.accounts.oauth2`. */
export function loadGis({ doc = globalThis.document, src = GIS_SRC, timeoutMs = 30000 } = {}) {
  const ready = () => globalThis.google && globalThis.google.accounts && globalThis.google.accounts.oauth2;
  if (ready()) return Promise.resolve(ready());
  if (!gisLoading) {
    gisLoading = new Promise((resolve, reject) => {
      if (!doc) { reject(authError('Google sign-in is not available here', 'AUTH_FAILED')); return; }
      const script = doc.createElement('script');
      const timer = setTimeout(() => fail(), timeoutMs);
      const fail = () => {
        clearTimeout(timer);
        script.remove();
        reject(authError('Could not load Google sign-in. Check your connection and try again.', 'AUTH_UNAVAILABLE'));
      };
      script.src = src;
      script.async = true;
      script.onload = () => { clearTimeout(timer); if (ready()) resolve(ready()); else fail(); };
      script.onerror = fail;
      doc.head.append(script);
    }).catch((err) => { gisLoading = null; throw err; });
  }
  return gisLoading;
}

/**
 * @param {object} o
 * @param {string} o.clientId                  Web OAuth client id
 * @param {() => Promise<object>} [o.loadGis]   resolves with google.accounts.oauth2 (fake in tests)
 * @param {() => number} [o.now]
 * @param {number} [o.timeoutMs]               an unanswered request fails after this long
 * @param {() => boolean} [o.canPrompt]         false = renewing now would open a pop-up the browser blocks
 */
export function createGisTokenProvider({
  clientId, loadGis: load = () => loadGis(), now = Date.now, timeoutMs = DEFAULT_TIMEOUT_MS, canPrompt = hasUserActivation,
} = {}) {
  if (!clientId) throw new TypeError('createGisTokenProvider requires a clientId');
  let client = null;
  let token = null;     // { accessToken, expiresAt }
  let signedIn = false; // the user agreed once; silent renewal may work
  let hint = '';
  let pending = null;   // one GIS request at a time
  let generation = 0;   // bumped by signOut: requests from before are void
  let settle = null;

  const finish = (fn) => { const s = settle; settle = null; if (s) fn(s); };

  async function tokenClient() {
    if (client) return client;
    const oauth2 = await load();
    client = oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: (resp) => finish((s) => s.onToken(resp || {})),
      error_callback: (err) => finish((s) => s.onError(err || {})),
    });
    return client;
  }

  function request({ interactive }) {
    if (pending) return pending;
    const gen = generation;
    pending = (async () => {
      const c = await tokenClient();
      // signed out while the Google script was loading
      if (gen !== generation) throw authError('Signed out of Google', 'NOT_SIGNED_IN');
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish((s) => s.reject(authError('Google sign-in timed out', 'AUTH_TIMEOUT'))), timeoutMs);
        settle = {
          reject: (err) => { clearTimeout(timer); reject(err); },
          onToken: (resp) => {
            clearTimeout(timer);
            if (resp.error || !resp.access_token) {
              const code = resp.error === 'access_denied' ? 'AUTH_CANCELLED' : 'AUTH_FAILED';
              if (interactive) reject(authError(`Sign-in did not complete (${resp.error_description || resp.error || 'no token'})`, code));
              else if (NEEDS_USER.has(resp.error)) { token = null; signedIn = false; reject(signInAgain()); }
              else reject(expired());
              return;
            }
            const scopes = String(resp.scope || '').split(/\s+/);
            if (!scopes.includes(DRIVE_SCOPE)) {
              reject(authError('Allow StudyNotes to see the files it creates in your Google Drive to sync.', 'AUTH_SCOPE'));
              return;
            }
            token = { accessToken: resp.access_token, expiresAt: now() + (Number(resp.expires_in) || 3600) * 1000 };
            signedIn = true;
            resolve(token.accessToken);
          },
          onError: (err) => {
            clearTimeout(timer);
            const type = err.type || '';
            if (type === 'popup_failed_to_open') reject(blocked());
            else if (!interactive) reject(expired());
            else if (type === 'popup_closed') reject(authError('Sign-in cancelled', 'AUTH_CANCELLED'));
            else reject(authError(`Sign-in failed${err.message ? ': ' + err.message : ''}`, 'AUTH_FAILED'));
          },
        };
        try {
          c.requestAccessToken({
            prompt: interactive ? 'select_account' : '',
            ...(hint ? { login_hint: hint } : {}),
          });
        } catch (err) {
          finish((s) => s.reject(authError(`Sign-in failed: ${err.message}`, 'AUTH_FAILED')));
        }
      });
    })().finally(() => { pending = null; });
    return pending;
  }

  return {
    /** Interactive sign-in (call from a click: GIS opens a pop-up). */
    async signIn() {
      return request({ interactive: true });
    },
    /**
     * A valid token. It is renewed when it expires within a minute, or with
     * force=true (after a 401, which also drops the cached one). Renewing
     * opens a Google pop-up, so it happens only with allowPrompt (a sync the
     * user clicked); background syncs fail with NOT_SIGNED_IN instead. When
     * Google wants the user, it fails with AUTH_SIGN_IN_REQUIRED and the app
     * must run signIn() again.
     */
    async getAccessToken({ force = false, allowPrompt = false } = {}) {
      if (force) token = null;
      if (token && token.expiresAt - EXPIRY_MARGIN_MS > now()) return token.accessToken;
      if (!signedIn) throw authError('Not signed in to Google', 'NOT_SIGNED_IN');
      if (pending) return pending;
      if (!allowPrompt || !canPrompt()) throw expired();
      return request({ interactive: false });
    },
    /** Remember that this account agreed before (after a reload): renewal may work without a prompt. */
    restore(account) {
      signedIn = true;
      hint = (account && account.email) || '';
    },
    setHint(email) { hint = email || ''; },
    get signedIn() { return signedIn; },
    /** Forget the token. It expires on its own within the hour. */
    signOut() {
      token = null;
      signedIn = false;
      hint = '';
      generation++;
      finish((s) => s.reject(authError('Signed out of Google', 'NOT_SIGNED_IN')));
    },
  };
}
