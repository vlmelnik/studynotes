'use strict';
// Google sign-in for the desktop (OAuth 2.0 for installed apps, loopback
// redirect + PKCE) and the desktop flavour of the Drive client from
// src/core/drive.js (Drive layout and remote interface are described there).
//
// Both `fetch` implementations are injected so the integrator can pass
// Electron's net.fetch (system proxy / certificates) and tests can pass fakes.

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const {
  DriveRemote: CoreDriveRemote, DriveError, encodePath, decodePath, AREAS, API, UPLOAD_API, MAX_TRIES,
} = require('../core/drive');

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const EXPIRY_MARGIN_MS = 60 * 1000;

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function authError(message, code) { return Object.assign(new Error(message), { code }); }

// ---------------------------------------------------------------- OAuth

// PKCE pair: verifier = 43 chars of base64url randomness, challenge = base64url(sha256(verifier)).
function createPkce() {
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function buildAuthUrl({ clientId, redirectUri, challenge, state, openid = false }) {
  const u = new URL(AUTH_URL);
  u.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: openid ? `openid ${SCOPE}` : SCOPE,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    access_type: 'offline', // we want a refresh_token
    prompt: 'consent',      // ...every time, even on re-sign-in
    state,
  }).toString();
  return u.toString();
}

const DONE_PAGE = (msg) => `<!doctype html><meta charset="utf-8"><title>StudyNotes</title>
<body style="font-family:system-ui,sans-serif;text-align:center;padding-top:15vh">
<h2>${msg}</h2><p>You can close this tab and return to StudyNotes.</p></body>`;

/**
 * tokenStore: { load(): Promise<obj|null>, save(obj): Promise<void>, clear(): Promise<void> }
 * Stored object: { access_token, refresh_token, expires_at (ms epoch), email, name }
 */
class GoogleAuth {
  constructor({ clientId, clientSecret, tokenStore, openExternal, fetch = globalThis.fetch, timeoutMs = 5 * 60 * 1000, now = Date.now, openid = false }) {
    if (!clientId) throw new Error('GoogleAuth: clientId required');
    this.clientId = clientId;
    // Google issues a "secret" for desktop clients too; it is not really
    // secret (it ships in the app) but the token endpoint still wants it.
    this.clientSecret = clientSecret;
    this.store = tokenStore;
    this.openExternal = openExternal;
    this.fetch = fetch;
    this.timeoutMs = timeoutMs;
    this.now = now;
    this.openid = openid;
    this.tokens = undefined; // undefined = not loaded yet, null = signed out
    this._refreshing = null;
    this._pendingSignIn = null;
  }

  async _load() {
    if (this.tokens === undefined) this.tokens = (await this.store.load()) || null;
    return this.tokens;
  }

  async isSignedIn() {
    const t = await this._load();
    return !!(t && (t.refresh_token || t.access_token));
  }

  async getAccount() {
    const t = await this._load();
    return t ? { email: t.email || null, name: t.name || null } : null;
  }

  // Interactive sign-in. Resolves with { email, name }.
  async signIn() {
    if (this._pendingSignIn) return this._pendingSignIn; // second click: same flow
    this._pendingSignIn = this._signIn().finally(() => { this._pendingSignIn = null; });
    return this._pendingSignIn;
  }

  async _signIn() {
    const { verifier, challenge } = createPkce();
    const state = b64url(crypto.randomBytes(16));
    const { code, redirectUri } = await this._waitForCode(state, (redirectUri) =>
      buildAuthUrl({ clientId: this.clientId, redirectUri, challenge, state, openid: this.openid }));

    const tok = await this._tokenRequest({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    });
    if (!tok.refresh_token) throw authError('Google did not return a refresh token', 'AUTH_FAILED');
    this.tokens = this._fromResponse(tok, null);

    // drive.file gives no access to the userinfo endpoint; Drive's "about" works.
    try {
      const res = await this.fetch(`${API}/about?fields=${encodeURIComponent('user(emailAddress,displayName)')}`, {
        headers: { Authorization: `Bearer ${this.tokens.access_token}` },
      });
      if (res.ok) {
        const { user = {} } = await res.json();
        this.tokens.email = user.emailAddress || null;
        this.tokens.name = user.displayName || null;
      }
    } catch { /* the account label is cosmetic */ }

    await this.store.save(this.tokens);
    return { email: this.tokens.email || null, name: this.tokens.name || null };
  }

  // Start a loopback server on 127.0.0.1:<random port>, open the browser and
  // wait for Google's redirect. Resolves { code, redirectUri }.
  _waitForCode(state, makeUrl) {
    return new Promise((resolve, reject) => {
      let finished = false;
      let timer;
      const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname !== '/') { res.writeHead(404); res.end(); return; } // e.g. /favicon.ico
        const p = url.searchParams;
        let err = null;
        if (p.get('state') !== state) err = authError('Sign-in failed (state mismatch)', 'AUTH_FAILED');
        else if (p.get('error')) err = authError(`Sign-in cancelled (${p.get('error')})`, 'AUTH_CANCELLED');
        else if (!p.get('code')) err = authError('Sign-in failed (no code)', 'AUTH_FAILED');
        res.writeHead(err ? 400 : 200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
        // A wrong-state request (stray tab) must not abort a valid pending flow.
        const stray = err && err.message.includes('state mismatch');
        // Shut the server down only once the page has been flushed to the browser.
        res.end(DONE_PAGE(err ? 'Sign-in did not complete.' : 'Signed in to StudyNotes.'), () => {
          if (!stray) finish(err, err ? null : { code: p.get('code'), redirectUri });
        });
      });
      let redirectUri;
      const finish = (err, value) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        server.close();
        server.closeAllConnections?.();
        err ? reject(err) : resolve(value);
      };
      server.on('error', (e) => finish(e));
      server.listen(0, '127.0.0.1', async () => {
        redirectUri = `http://127.0.0.1:${server.address().port}`;
        timer = setTimeout(() => finish(authError('Sign-in timed out', 'AUTH_TIMEOUT')), this.timeoutMs);
        try { await this.openExternal(makeUrl(redirectUri)); } catch (e) { finish(e); }
      });
    });
  }

  async _tokenRequest(params) {
    const body = new URLSearchParams({ client_id: this.clientId, ...params });
    if (this.clientSecret) body.set('client_secret', this.clientSecret);
    const res = await this.fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      // invalid_grant = refresh token revoked/expired: the user must sign in again.
      const code = json.error === 'invalid_grant' ? 'AUTH_REVOKED' : 'AUTH_FAILED';
      throw authError(`Token request failed: ${json.error_description || json.error || res.status}`, code);
    }
    return json;
  }

  _fromResponse(tok, prev) {
    return {
      ...(prev || {}),
      access_token: tok.access_token,
      id_token: tok.id_token || null,
      // Refresh responses usually omit refresh_token: keep the old one.
      refresh_token: tok.refresh_token || (prev && prev.refresh_token),
      expires_at: this.now() + (Number(tok.expires_in) || 3600) * 1000,
    };
  }

  // Valid access token, refreshed when it expires within 60 s (or when force=true,
  // used after a 401). Concurrent callers share one refresh request.
  async getAccessToken({ force = false } = {}) {
    const t = await this._load();
    if (!t || !(t.access_token || t.refresh_token)) throw authError('Not signed in to Google', 'NOT_SIGNED_IN');
    if (!force && t.access_token && t.expires_at - EXPIRY_MARGIN_MS > this.now()) return t.access_token;
    if (!t.refresh_token) throw authError('Not signed in to Google', 'NOT_SIGNED_IN');
    if (!this._refreshing) {
      this._refreshing = (async () => {
        try {
          const tok = await this._tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
          this.tokens = this._fromResponse(tok, t);
          await this.store.save(this.tokens);
          return this.tokens.access_token;
        } catch (err) {
          if (err.code === 'AUTH_REVOKED') { this.tokens = null; await this.store.clear(); }
          throw err;
        } finally {
          this._refreshing = null;
        }
      })();
    }
    return this._refreshing;
  }

  async getIdToken() {
    // Always refresh so clock skew cannot send a cached expired ID token and
    // an older Drive-only grant without OpenID is detected cleanly.
    const accessToken = await this.getAccessToken({ force: true });
    const idToken = this.tokens?.id_token;
    if (!idToken || this.tokens?.access_token !== accessToken) {
      throw authError('Sign in to Google Drive again to activate Pro', 'GOOGLE_SIGN_IN');
    }
    return idToken;
  }

  async signOut() {
    const t = await this._load();
    const token = t && (t.refresh_token || t.access_token);
    if (token) {
      // Revoking the refresh token also revokes its access tokens. Best effort:
      // signing out locally must work offline too.
      try {
        await this.fetch(REVOKE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token }).toString(),
        });
      } catch { /* ignore */ }
    }
    this.tokens = null;
    await this.store.clear();
  }
}

// ---------------------------------------------------------------- Drive

// The Drive client itself lives in src/core/drive.js (shared with the web
// build). The desktop adds absolute file paths as upload sources (read in
// chunks, never whole), streamed downloads and text recognition.
class DriveRemote extends CoreDriveRemote {
  async _sourceSize(src) { return src instanceof Uint8Array ? src.length : (await fsp.stat(src)).size; }
  async _readSource(src) { return src instanceof Uint8Array ? src : fsp.readFile(src); }
  async _openSource(src) {
    if (src instanceof Uint8Array) return super._openSource(src);
    const fh = await fsp.open(src, 'r');
    return {
      read: async (offset, len) => {
        const chunk = Buffer.alloc(len);
        const { bytesRead } = await fh.read(chunk, 0, len, offset);
        if (bytesRead !== len) throw new Error('File changed while uploading');
        return chunk;
      },
      close: () => fh.close(),
    };
  }

  /**
   * Text in a picture, read by Google (handwriting too): the picture is
   * uploaded as a Google Doc with text recognition, the text read back and
   * the doc deleted again at once. lang: 'de' | 'en' | 'ru' | ''.
   */
  async ocrImage(bytes, mimeType = 'image/png', lang = '') {
    const meta = { name: 'StudyNotes text recognition (temporary)', mimeType: 'application/vnd.google-apps.document', appProperties: { snOcr: '1' } };
    const { body, contentType } = this._multipartBody(meta, mimeType, Buffer.from(bytes));
    const q = new URLSearchParams({ uploadType: 'multipart', fields: 'id', ...(lang ? { ocrLanguage: lang } : {}) });
    // (one try: a retry after a lost answer would leave an unknown doc behind)
    const { id } = await this._json(`${UPLOAD_API}/files?${q}`, { method: 'POST', headers: { 'Content-Type': contentType }, body, tries: 1 });
    try {
      const res = await this._request(`${API}/files/${encodeURIComponent(id)}/export?mimeType=text%2Fplain`);
      // (Google's export starts with a separator line "________________"
      // under the picture: not text that was read)
      return (await res.text()).replace(/^\uFEFF/, '').replace(/\r/g, '').replace(/^(\s*_{4,}\s*\n)+/, '').trim();
    } finally {
      await this._request(`${API}/files/${encodeURIComponent(id)}`, { method: 'DELETE', okStatuses: [404] }).catch(() => {});
    }
  }

  /** Deletes temporary text-recognition docs left behind (lost connection). */
  async ocrCleanup() {
    const q = encodeURIComponent("appProperties has { key='snOcr' and value='1' } and trashed = false");
    const r = await this._json(`${API}/files?q=${q}&fields=files(id)&pageSize=100`);
    for (const f of r.files || []) await this._request(`${API}/files/${encodeURIComponent(f.id)}`, { method: 'DELETE', okStatuses: [404] }).catch(() => {});
  }

  async download(id) {
    return Buffer.from(await super.download(id));
  }

  // Stream to disk (for big PDFs). The caller (sync.js) passes a temp path and renames.
  async downloadToFile(id, file) {
    for (let attempt = 1; ; attempt++) {
      const res = await this._request(`${API}/files/${encodeURIComponent(id)}?alt=media`);
      try {
        await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file));
        return;
      } catch (err) {
        if (attempt >= MAX_TRIES) throw err; // connection dropped mid-body
        await this.sleep(this._backoff(attempt));
      }
    }
  }
}

module.exports = { GoogleAuth, DriveRemote, DriveError, createPkce, buildAuthUrl, encodePath, decodePath, SCOPE, AREAS };
