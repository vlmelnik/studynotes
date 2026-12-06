'use strict';
// Minimal Google Drive v3 REST client implementing the remote interface used
// by sync.js. Runs on the desktop (src/main/drive.js adds file-path sources,
// streamed downloads and text recognition) and in the browser / WebView.
//
// Drive layout (all inside one app folder, appProperties.snRoot=1):
//   StudyNotes Library/
//     PDF/                       readable PDF of every notebook   (snRole=pdf)
//     Backups/                   daily .studynotes per notebook   (snRole=backups)
//     Sync data (do not edit)/   the library files, same folders as on disk (snRole=sync)
// The relative path of every file lives in appProperties (snPath, split over
// snPath1.. if long) and is the source of truth; folders are only for people
// looking at their Drive. Every file also carries snRole and snLib (= the root
// folder id), so one query lists a whole area. Scope is drive.file, so the app
// only ever sees files it created itself.
//
// `fetch` and the token provider (`auth.getAccessToken({ force })`) are
// injected: Electron's net.fetch on the desktop, the page's fetch with Google
// Identity Services in the browser, fakes in tests.

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

const MULTIPART_LIMIT = 5 * 1024 * 1024; // <= 5 MB: single multipart request
const CHUNK = 8 * 1024 * 1024;           // resumable chunk; must be a multiple of 256 KiB
const MAX_TRIES = 5;

// Folder names shown in Drive for the three areas.
const AREAS = { sync: 'Sync data (do not edit)', pdf: 'PDF', backups: 'Backups' };

const utf8 = new TextEncoder();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function randomHex(bytes) {
  const b = new Uint8Array(bytes);
  if (globalThis.crypto && globalThis.crypto.getRandomValues) globalThis.crypto.getRandomValues(b);
  else for (let i = 0; i < bytes; i++) b[i] = Math.floor(Math.random() * 256);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

function concatBytes(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

class DriveError extends Error {
  constructor(message, status, reason) { super(message); this.status = status; this.reason = reason; }
}

// appProperties: key + value must fit in 124 bytes (UTF-8). Long paths are
// split over snPath, snPath1, snPath2, ... (at most ~3 KB of path).
const PROP_BYTES = 110;
function encodePath(p) {
  const parts = [];
  let cur = '';
  for (const ch of p) { // iterate code points: never split a UTF-8 sequence
    if (utf8.encode(cur + ch).length > PROP_BYTES) { parts.push(cur); cur = ''; }
    cur += ch;
  }
  parts.push(cur);
  if (parts.length > 26) throw new Error('Path too long for Drive: ' + p);
  const props = {};
  parts.forEach((v, i) => { props[i ? `snPath${i}` : 'snPath'] = v; });
  return props;
}
function decodePath(props) {
  if (!props || typeof props.snPath !== 'string') return null;
  let p = props.snPath;
  for (let i = 1; typeof props[`snPath${i}`] === 'string'; i++) p += props[`snPath${i}`];
  return p;
}

const MIME = { '.json': 'application/json', '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
const extName = (p) => { const b = baseName(p); const i = b.lastIndexOf('.'); return i <= 0 ? '' : b.slice(i); };
const mimeOf = (p) => MIME[extName(p).toLowerCase()] || 'application/octet-stream';
const q = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`; // Drive query string literal
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

// "Range: bytes=0-8388607" -> next offset 8388608 (no header = nothing received).
function rangeEnd(range) {
  const m = /bytes=\d+-(\d+)/.exec(range || '');
  return m ? Number(m[1]) + 1 : 0;
}

class DriveRemote {
  /**
   * @param {object} o
   * @param {{ getAccessToken(o?: { force?: boolean }): Promise<string> }} o.auth
   * @param {Function} [o.fetch]
   * @param {string} [o.rootName]
   * @param {object} [o.state]  plain object the integrator may persist; DriveRemote keeps state.rootId in it
   * @param {Function} [o.sleep] injectable for tests
   * @param {string[]} [o.roles]  area folders to find or create (the browser only syncs, so only 'sync')
   * @param {'manual'|'follow'} [o.redirect]  browsers turn a 308 into an opaque response under 'manual'
   */
  constructor({ auth, fetch = globalThis.fetch, rootName = 'StudyNotes Library', state = {}, sleep: sleepFn = sleep, roles = Object.keys(AREAS), redirect = 'manual' }) {
    this.auth = auth;
    this.fetch = fetch;
    this.rootName = rootName;
    this.state = state;
    this.sleep = sleepFn;
    this.roles = roles;
    this.redirect = redirect;
    this.rootId = null;
    this.areas = null;
    this.folderCache = new Map();
  }

  // One HTTP request with auth, 401 refresh-once and retry/backoff on 429/5xx,
  // 403 rate limits and network errors. `body` may be a function returning a
  // fresh body per attempt. Returns the Response (status < 400 or 308).
  async _request(url, { method = 'GET', headers = {}, body, okStatuses = [], tries = MAX_TRIES } = {}) {
    let refreshed = false;
    for (let attempt = 1; ; attempt++) {
      const token = await this.auth.getAccessToken();
      let res;
      try {
        res = await this.fetch(url, {
          method,
          headers: { Authorization: `Bearer ${token}`, ...headers },
          body: typeof body === 'function' ? await body() : body,
          redirect: this.redirect, // resumable uploads answer 308 "Resume Incomplete" without Location
        });
      } catch (err) {
        if (attempt >= tries) throw err;
        await this.sleep(this._backoff(attempt));
        continue;
      }
      if (res.ok || okStatuses.includes(res.status)) return res;

      let info = {};
      try { info = (await res.json()).error || {}; } catch { /* non-JSON error body */ }
      const reason = info.errors && info.errors[0] && info.errors[0].reason;
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        await this.auth.getAccessToken({ force: true });
        attempt--; // the refresh retry doesn't count against the backoff budget
        continue;
      }
      const retryable = res.status === 429 || res.status >= 500 ||
        (res.status === 403 && /rateLimitExceeded|userRateLimitExceeded/.test(reason || ''));
      if (retryable && attempt < tries) {
        const ra = Number(res.headers.get('retry-after'));
        await this.sleep(ra > 0 ? Math.min(ra * 1000, 60000) : this._backoff(attempt));
        continue;
      }
      const err = new DriveError(`Drive ${method} failed: ${res.status} ${info.message || res.statusText || ''}`.trim(), res.status, reason);
      if (res.status === 401) err.code = 'AUTH_REVOKED';
      throw err;
    }
  }

  _backoff(attempt) { return Math.min(32000, 500 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250); }

  async _json(url, opts) { return (await this._request(url, opts)).json(); }

  // Find (or create) the app's root folder and its area folders.
  async init() {
    let root = null;
    if (this.state.rootId) {
      try {
        const f = await this._json(`${API}/files/${encodeURIComponent(this.state.rootId)}?fields=id,trashed`);
        if (!f.trashed) root = f.id;
      } catch (err) { if (err.status !== 404) throw err; }
    }
    if (!root) {
      const query = `mimeType = '${FOLDER_MIME}' and appProperties has { key='snRoot' and value='1' } and trashed = false`;
      const found = await this._json(`${API}/files?${new URLSearchParams({ q: query, orderBy: 'createdTime', pageSize: '10', fields: 'files(id,name)', spaces: 'drive' })}`);
      root = found.files && found.files.length
        ? found.files[0].id // oldest wins if two devices raced
        : (await this._createFolder(this.rootName, null, { snRoot: '1' })).id;
    }
    // Folders are looked up again on every sync: the user (or the other PC)
    // may have deleted or trashed some, and new files must never go there.
    this.folderCache = new Map();
    this.rootId = root;
    this.state.rootId = root;
    this.areas = {};
    for (const role of this.roles) {
      const query = `${q(root)} in parents and mimeType = '${FOLDER_MIME}' and appProperties has { key='snRole' and value=${q(role)} } and trashed = false`;
      const found = await this._json(`${API}/files?${new URLSearchParams({ q: query, orderBy: 'createdTime', pageSize: '10', fields: 'files(id)', spaces: 'drive' })}`);
      this.areas[role] = found.files && found.files.length ? found.files[0].id : (await this._createFolder(AREAS[role], root, { snRole: role, snLib: root })).id;
    }
    return this.rootId;
  }

  async _createFolder(name, parent, appProperties) {
    return this._json(`${API}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parent ? { parents: [parent] } : {}), ...(appProperties ? { appProperties } : {}) }),
    });
  }

  // Folder for a '/'-separated directory inside an area, created on demand.
  async folderFor(role, relDir) {
    if (!this.areas) await this.init();
    if (!this.areas[role]) throw new Error(`Drive area ${role} is not available here`);
    if (!relDir || relDir === '.') return this.areas[role];
    const key = role + '|' + relDir;
    if (!this.folderCache.has(key)) {
      this.folderCache.set(key, (async () => {
        const parent = await this.folderFor(role, dirOf(relDir));
        const name = baseName(relDir);
        const query = `${q(parent)} in parents and name = ${q(name)} and mimeType = '${FOLDER_MIME}' and trashed = false`;
        const found = await this._json(`${API}/files?${new URLSearchParams({ q: query, pageSize: '10', fields: 'files(id)', spaces: 'drive' })}`);
        return found.files && found.files.length ? found.files[0].id : (await this._createFolder(name, parent, { snLib: this.rootId })).id;
      })().catch((err) => { this.folderCache.delete(key); throw err; }));
    }
    return this.folderCache.get(key);
  }

  // All files of one area: [{ id, path, md5, size, modifiedTime, props }].
  async _listArea(role) {
    const out = [];
    let pageToken;
    do {
      const params = new URLSearchParams({
        q: `appProperties has { key='snLib' and value=${q(this.rootId)} } and appProperties has { key='snRole' and value=${q(role)} } and mimeType != '${FOLDER_MIME}' and trashed = false`,
        pageSize: '1000',
        fields: 'nextPageToken, files(id,name,md5Checksum,size,modifiedTime,appProperties)',
        spaces: 'drive',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await this._json(`${API}/files?${params}`);
      for (const f of page.files || []) {
        const p = decodePath(f.appProperties);
        if (!p) continue;
        out.push({ id: f.id, path: p, md5: f.md5Checksum || null, size: Number(f.size) || 0, modifiedTime: f.modifiedTime, props: f.appProperties || {} });
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
    return out;
  }

  async list() {
    if (!this.areas) await this.init();
    await this._migrateFlat();
    return (await this._listArea('sync')).map(({ props, ...f }) => f);
  }

  // Version 1.2 kept every file flat in the root folder: move those into
  // "Sync data/<folders>" once (same file ids, so the sync state stays valid).
  async _migrateFlat() {
    if (this.migrated) return;
    let pageToken;
    do {
      const params = new URLSearchParams({
        q: `${q(this.rootId)} in parents and mimeType != '${FOLDER_MIME}' and trashed = false`,
        pageSize: '1000', fields: 'nextPageToken, files(id,appProperties)', spaces: 'drive',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await this._json(`${API}/files?${params}`);
      for (const f of page.files || []) {
        const p = decodePath(f.appProperties);
        if (!p || (f.appProperties && f.appProperties.snRole)) continue;
        const folder = await this.folderFor('sync', dirOf(p));
        await this._json(`${API}/files/${encodeURIComponent(f.id)}?${new URLSearchParams({ addParents: folder, removeParents: this.rootId, fields: 'id' })}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json; charset=UTF-8' },
          body: JSON.stringify({ appProperties: { snRole: 'sync', snLib: this.rootId } }),
        });
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
    this.migrated = true;
  }

  // ---- PDF / Backups areas (files that only go up, never down)
  listOutputs(role) { return this._listArea(role); }

  // Create or replace one file in an area. `id` = existing file to replace.
  async putOutput(role, relPath, src, { id = null, props = {} } = {}) {
    return this._send(id, relPath, src, role, props);
  }

  upload(relPath, src) { return this._send(null, relPath, src); }
  update(id, relPath, src) { return this._send(id, relPath, src); }

  // ---- upload sources: bytes here; the desktop subclass adds file paths.
  async _sourceSize(src) { return src.length; }
  async _readSource(src) { return src; }
  // Reads `len` bytes at `offset` for one resumable chunk.
  async _openSource(src) {
    return { read: async (offset, len) => src.subarray(offset, offset + len), close: async () => {} };
  }

  // Create (id=null) or replace the content of one file.
  async _send(id, relPath, src, role = 'sync', props = {}) {
    if (!this.areas) await this.init();
    const size = await this._sourceSize(src);
    const meta = {
      name: baseName(relPath),
      appProperties: { ...encodePath(relPath), snRole: role, snLib: this.rootId, ...props },
      mimeType: mimeOf(relPath),
    };
    if (!id) meta.parents = [await this.folderFor(role, dirOf(relPath))];
    const base = id ? `${UPLOAD_API}/files/${encodeURIComponent(id)}` : `${UPLOAD_API}/files`;
    const method = id ? 'PATCH' : 'POST';
    const f = size <= MULTIPART_LIMIT
      ? await this._multipart(base, method, meta, await this._readSource(src))
      : await this._resumable(base, method, meta, src, size);
    return { id: f.id, md5: f.md5Checksum || null };
  }

  _multipartBody(meta, mimeType, bytes) {
    const boundary = 'sn' + randomHex(12);
    const body = concatBytes([
      utf8.encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
        `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`),
      bytes,
      utf8.encode(`\r\n--${boundary}--\r\n`),
    ]);
    return { body, contentType: `multipart/related; boundary=${boundary}` };
  }

  async _multipart(base, method, meta, bytes) {
    const { body, contentType } = this._multipartBody(meta, meta.mimeType, bytes);
    return this._json(`${base}?uploadType=multipart&fields=id,md5Checksum`, {
      method,
      headers: { 'Content-Type': contentType },
      body,
    });
  }

  // Resumable upload: open a session, then PUT 8 MB chunks (a file path is
  // never read into memory whole). After a failed chunk we ask the server
  // how much it has (Content-Range: bytes */total) and continue from there.
  async _resumable(base, method, meta, src, size) {
    const start = await this._request(`${base}?uploadType=resumable&fields=id,md5Checksum`, {
      method,
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': meta.mimeType, 'X-Upload-Content-Length': String(size) },
      body: JSON.stringify(meta),
    });
    const session = start.headers.get('location');
    if (!session) throw new DriveError('Drive did not return an upload session', start.status);

    const source = await this._openSource(src);
    try {
      let offset = 0;
      let failures = 0;
      while (true) {
        const len = Math.min(CHUNK, size - offset);
        const chunk = await source.read(offset, len);
        let res;
        try {
          // The session URI carries its own auth; a token header is harmless.
          res = await this._request(session, {
            method: 'PUT',
            headers: { 'Content-Range': `bytes ${offset}-${offset + len - 1}/${size}`, 'Content-Type': meta.mimeType },
            body: chunk,
            okStatuses: [308],
            tries: 1, // don't blindly resend a chunk: ask the server what it has instead
          });
        } catch (err) {
          // Signed out, revoked, a blocked Google window…: asking the server again cannot help.
          if (err.code === 'NOT_SIGNED_IN' || /^AUTH_/.test(err.code || '')) throw err;
          if (err.status === 404 || err.status === 410 || ++failures >= MAX_TRIES) throw err; // session expired
          await this.sleep(this._backoff(failures));
          offset = await this._resumeOffset(session, size);
          if (offset === size) return this._finalize(session, size);
          continue;
        }
        if (res.status !== 308) return res.json(); // 200/201: upload complete
        offset = rangeEnd(res.headers.get('range'));
      }
    } finally {
      await source.close();
    }
  }

  async _resumeOffset(session, size) {
    const res = await this._request(session, { method: 'PUT', headers: { 'Content-Range': `bytes */${size}` }, okStatuses: [308] });
    return res.status === 308 ? rangeEnd(res.headers.get('range')) : size;
  }

  async _finalize(session, size) {
    const res = await this._request(session, { method: 'PUT', headers: { 'Content-Range': `bytes */${size}` }, okStatuses: [308] });
    if (res.status === 308) throw new DriveError('Upload incomplete', 308);
    return res.json();
  }

  async download(id) {
    const res = await this._request(`${API}/files/${encodeURIComponent(id)}?alt=media`);
    return new Uint8Array(await res.arrayBuffer());
  }

  // Signed-in account label. drive.file gives no access to the userinfo
  // endpoint; Drive's "about" works.
  async account() {
    const { user = {} } = await this._json(`${API}/about?fields=${encodeURIComponent('user(emailAddress,displayName)')}`);
    return { email: user.emailAddress || null, name: user.displayName || null };
  }

  // Move to Drive's trash (recoverable for 30 days), never a permanent delete.
  // `relPath` (optional) lets cleanup() remove folders that became empty.
  async remove(id, relPath, role = 'sync') {
    if (relPath && relPath.includes('/')) (this.emptied ||= new Set()).add(role + '|' + dirOf(relPath));
    try {
      await this._request(`${API}/files/${encodeURIComponent(id)}?fields=id`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ trashed: true }),
      });
    } catch (err) {
      if (err.status !== 404) throw err; // already gone: fine
    }
  }

  // Trash folders that became empty after removals (deepest first; never an area folder).
  async cleanup() {
    const keys = [...(this.emptied || [])].sort((a, b) => b.split('/').length - a.split('/').length);
    this.emptied = new Set();
    const seen = new Set();
    for (let key of keys) {
      while (key && !seen.has(key)) {
        seen.add(key);
        const [role, dir] = [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)];
        if (!dir) break;
        const id = await this.folderFor(role, dir);
        const kids = await this._json(`${API}/files?${new URLSearchParams({ q: `${q(id)} in parents and trashed = false`, pageSize: '1', fields: 'files(id)', spaces: 'drive' })}`);
        if (kids.files && kids.files.length) break;
        await this.remove(id);
        this.folderCache.delete(key);
        key = dir.includes('/') ? role + '|' + dirOf(dir) : null;
      }
    }
  }
}

module.exports = { DriveRemote, DriveError, encodePath, decodePath, AREAS, API, UPLOAD_API, MAX_TRIES, randomHex, concatBytes };
