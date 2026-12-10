'use strict';
// The speech models on this computer: the catalog (speech-catalog.json, pinned
// files on Hugging Face with their SHA-256), downloads with progress that can
// be resumed and cancelled, and copies the user already has – T3 Code's and
// Handy's model folders, the Hugging Face cache, or a file picked by hand –
// used where they are, by a note of their path: StudyNotes never deletes a
// file it did not download. Ported from T3 Code's SpeechModelStore (MIT,
// Copyright (c) 2026 T3 Tools Inc.), without its links.

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

// the speech filter (MIT), fetched with the first model
const SILERO_VAD = {
  id: 'handy-computer/silero-vad-v6.2-gguf',
  revision: '97bbd75179f535e4708bccdf61e9278b8b60dfc7',
  filename: 'silero-vad-v6.2-F32.gguf',
  size: 1241056,
  sha256: '0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6',
};

const DOWNLOAD_ATTEMPTS = 3;
const LINK_DEPTH = 5;
const LINK_ENTRIES = 5000;

class SpeechStore {
  /**
   * dir: where StudyNotes keeps its models; home, appData: the user's folders
   * (for copies other apps keep); fetch: net.fetch in the app.
   */
  // vadTimeoutMs / vadRetryMs: the speech filter fetched when a recording starts is
  // given up after 15 s and not tried again for 10 minutes (as T3 Code does)
  constructor({ dir, catalog, home, appData, fetch: fetchFn, oldDir, vadTimeoutMs = 15000, vadRetryMs = 10 * 60 * 1000 }) {
    this.dir = dir;
    this.vadTimeoutMs = vadTimeoutMs;
    this.vadRetryMs = vadRetryMs;
    this.vadRetryAt = 0;
    this.models = catalog.models;
    this.home = home;
    this.appData = appData;
    this.fetch = fetchFn;
    this.oldDir = oldDir;
    this.corrupt = new Map(); // file → identity whose digest failed
    this.op = null; // the download under way: { id, downloaded, verifying, abort, promise }
    this.discovered = null;
  }

  get(id) { return id === SILERO_VAD.id ? SILERO_VAD : this.models.find((m) => m.id === id); }
  ownFile(m) { return path.join(this.dir, path.basename(m.filename)); }
  linksFile() { return path.join(this.dir, 'links.json'); }

  async links() {
    try { return JSON.parse(await fsp.readFile(this.linksFile(), 'utf8')) || {}; } catch { return {}; }
  }

  async setLink(m, file, marker) {
    const all = await this.links();
    if (file) all[m.filename] = { path: file, marker }; else delete all[m.filename];
    await fsp.mkdir(this.dir, { recursive: true });
    await fsp.writeFile(this.linksFile(), JSON.stringify(all, null, 1));
  }

  /** Copies of a catalog file other apps keep at known places. */
  knownCopies(m) {
    const name = path.basename(m.filename);
    return [
      path.join(this.home, '.t3', 'userdata', 'speech', 'models', name),
      path.join(this.home, '.cache', 'huggingface', 'hub', `models--${m.id.replace('/', '--')}`, 'snapshots', m.revision, m.filename),
      ...(this.appData ? [path.join(this.appData, 'com.pais.handy', 'models', name)] : []),
    ];
  }

  async stat(file) { try { return await fsp.stat(file); } catch { return null; } }

  identity(m, st) { return [m.sha256, st.size, Math.round(st.mtimeMs), st.dev, st.ino].join(':'); }

  async expected(m, file) {
    const st = await this.stat(file);
    return st && st.isFile() && st.size === m.size ? st : null;
  }

  async digestMatches(m, file) {
    try {
      const hash = crypto.createHash('sha256');
      await pipeline(fs.createReadStream(file), hash);
      return hash.digest('hex') === m.sha256;
    } catch { return false; }
  }

  /**
   * The file when its SHA-256 is the catalog's (hashed once; then trusted while
   * its size, time and identity stay). marker: what was recorded for it.
   */
  async verifiedFile(m, file, marker, onVerify) {
    const st = await this.expected(m, file);
    if (!st) return null;
    const id = this.identity(m, st);
    if (this.corrupt.get(file) === id) return null;
    if (marker === id) return file;
    onVerify?.();
    const ok = await this.digestMatches(m, file);
    if (!ok) { this.corrupt.set(file, id); return null; }
    const now = await this.expected(m, file);
    return now && this.identity(m, now) === id ? { file, marker: id } : null;
  }

  async ownVerified(m, onVerify) {
    const file = this.ownFile(m);
    const marker = await fsp.readFile(`${file}.verified`, 'utf8').catch(() => null);
    const r = await this.verifiedFile(m, file, marker, onVerify);
    if (r && typeof r === 'object') { await fsp.writeFile(`${file}.verified`, r.marker).catch(() => {}); return file; }
    return r;
  }

  /** The verified file to load, or null. */
  async installedPath(m) {
    if (typeof m === 'string') m = this.get(m);
    if (!m) return null;
    const own = await this.ownVerified(m);
    if (own) return own;
    const link = (await this.links())[m.filename];
    if (!link) return null;
    const r = await this.verifiedFile(m, link.path, link.marker);
    if (r && typeof r === 'object') { await this.setLink(m, link.path, r.marker); return link.path; }
    return r;
  }

  /** Cheap: the file is there with the right size (no hashing). */
  async isReady(m) {
    const own = await this.expected(m, this.ownFile(m));
    if (own && this.corrupt.get(this.ownFile(m)) !== this.identity(m, own)) return true;
    const link = (await this.links())[m.filename];
    if (!link) return false;
    const st = await this.expected(m, link.path);
    return !!st && this.corrupt.get(link.path) !== this.identity(m, st);
  }

  async linkedFrom(m) {
    if (await this.expected(m, this.ownFile(m))) return null;
    return (await this.links())[m.filename]?.path || null;
  }

  /** Uses a copy at a known place when it is the catalog's file. */
  async useKnownCopy(m) {
    for (const copy of this.knownCopies(m)) {
      if (!(await this.expected(m, copy))) continue;
      const r = await this.verifiedFile(m, copy, null);
      if (r) { await this.setLink(m, copy, r.marker); return copy; }
    }
    return null;
  }

  /** Once per run: catalog files other apps already have become usable here. */
  discover() {
    this.discovered ||= (async () => {
      for (const m of [...this.models, SILERO_VAD]) {
        if (await this.isReady(m)) continue;
        await this.useKnownCopy(m).catch(() => null);
      }
    })();
    return this.discovered;
  }

  /** The catalog as Settings shows it; selectedId: the model in use. */
  async list(selectedId) {
    return Promise.all(this.models.map(async (m) => {
      const ready = await this.isReady(m);
      const op = this.op?.id === m.id ? this.op : null;
      // the bytes of a download that was cancelled or failed (deletable in Settings)
      const partial = !op && !ready ? (await this.stat(`${this.ownFile(m)}.part`))?.size || 0 : 0;
      return {
        id: m.id, name: m.name, description: m.description, size: m.size, license: m.license,
        languages: m.languages, benchmark: m.benchmark, recommended: m.recommended,
        supportsStreaming: m.supportsStreaming, supportsLanguageDetection: m.supportsLanguageDetection, supportsTranslation: m.supportsTranslation,
        state: op ? (op.verifying ? 'verifying' : 'downloading') : ready ? 'installed' : 'downloadable',
        ...(op ? { downloaded: op.downloaded } : {}),
        ...(partial ? { partial } : {}),
        ...(ready ? { linkedFrom: await this.linkedFrom(m) } : {}),
        active: ready && m.id === selectedId,
      };
    }));
  }

  async fetchInto(m, url, part, offset, signal, onProgress) {
    const res = await this.fetch(url, { signal, headers: offset > 0 ? { Range: `bytes=${offset}-` } : {} });
    const resumed = offset > 0 && res.status === 206;
    if (!resumed && res.status !== 200) throw Object.assign(new Error(`The download failed (HTTP ${res.status}).`), { status: res.status });
    if (resumed) {
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range') || '');
      if (!range || Number(range[1]) !== offset || Number(range[2]) !== m.size - 1 || Number(range[3]) !== m.size) throw Object.assign(new Error('The download failed (range).'), { bad: true });
    }
    const start = resumed ? offset : 0;
    const length = res.headers.get('content-length');
    if (length != null && Number.isFinite(Number(length)) && Number(length) !== m.size - start) throw Object.assign(new Error('The download failed (size).'), { bad: true });
    let downloaded = start;
    onProgress?.(downloaded);
    const out = fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' });
    const counted = async function* (body) {
      for await (const chunk of body) {
        downloaded += chunk.byteLength;
        if (downloaded > m.size) throw Object.assign(new Error('The download failed (size).'), { bad: true });
        onProgress?.(downloaded);
        yield chunk;
      }
    };
    await pipeline(Readable.fromWeb(res.body), counted, out, { signal });
    return downloaded;
  }

  async downloadFile(m, { signal, onProgress, onVerify } = {}) {
    await fsp.mkdir(this.dir, { recursive: true });
    const final = this.ownFile(m);
    if (await this.ownVerified(m, onVerify)) return final;
    if (await this.useKnownCopy(m)) return this.installedPath(m);
    // a fixed name: a later download, also after a restart, goes on from the bytes received
    const part = `${final}.part`;
    const url = `https://huggingface.co/${m.id}/resolve/${m.revision}/${m.filename}`;
    try {
      for (let failures = 0; ;) {
        const offset = (await this.stat(part))?.size ?? 0;
        if (offset === m.size) break;
        let got, error;
        try { got = await this.fetchInto(m, url, part, offset, signal, onProgress); } catch (err) { error = err; }
        if (signal?.aborted) throw signal.reason || new Error('cancelled');
        if (error?.bad || error?.status) throw error;
        if (got === m.size) break;
        const received = (await this.stat(part))?.size ?? 0;
        failures = received > offset ? 0 : failures + 1;
        if (failures >= DOWNLOAD_ATTEMPTS) throw error || new Error('The download stopped. Try again.');
      }
      onVerify?.();
      if (!(await this.expected(m, part)) || !(await this.digestMatches(m, part))) throw Object.assign(new Error('The downloaded file is damaged (checksum). Try again.'), { bad: true });
      await fsp.rename(part, final);
      const st = await fsp.stat(final);
      await fsp.writeFile(`${final}.verified`, this.identity(m, st)).catch(() => {});
      await this.setLink(m, null);
      return final;
    } catch (err) {
      // bytes that do not match the catalog are thrown away; an error status keeps them
      if (err?.bad) await fsp.rm(part, { force: true }).catch(() => {});
      throw err;
    }
  }

  /** Downloads a catalog model (and the speech filter); progress(bytes, verifying). → { cancelled } */
  async download(id, progress = () => {}) {
    const m = this.get(id);
    if (!m) throw new Error('Unknown speech model.');
    if (this.op) {
      if (this.op.id === id) return this.op.promise;
      throw new Error('Another model is being downloaded.');
    }
    const abort = new AbortController();
    const op = this.op = { id, downloaded: 0, verifying: false, abort };
    op.promise = (async () => {
      try {
        await Promise.all([
          this.downloadFile(m, {
            signal: abort.signal,
            onProgress: (n) => { op.downloaded = n; op.verifying = false; progress(n, false); },
            onVerify: () => { op.verifying = true; progress(op.downloaded, true); },
          }),
          this.downloadFile(SILERO_VAD, { signal: abort.signal }).catch(() => null), // optional
        ]);
        return { cancelled: false };
      } catch (err) {
        if (abort.signal.aborted) return { cancelled: true };
        throw err;
      } finally {
        if (this.op === op) this.op = null;
      }
    })();
    return op.promise;
  }

  cancel(id) {
    if (this.op && (!id || this.op.id === id)) this.op.abort.abort();
  }

  /** The speech filter's file, fetched now if it is missing (null when that fails). */
  async vadPath() {
    const have = await this.installedPath(SILERO_VAD);
    if (have || this.op || Date.now() < this.vadRetryAt) return have;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new Error('The speech filter download took too long.')), this.vadTimeoutMs);
    try {
      const file = await this.downloadFile(SILERO_VAD, { signal: abort.signal });
      this.vadRetryAt = 0;
      return file;
    } catch {
      this.vadRetryAt = Date.now() + this.vadRetryMs;
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Removes StudyNotes' own file; for a copy elsewhere only the note of its path. */
  async remove(id) {
    const m = this.get(id);
    if (!m) throw new Error('Unknown speech model.');
    if (this.op?.id === id) throw new Error('The model is being downloaded.');
    const file = this.ownFile(m);
    for (const f of [file, `${file}.verified`, `${file}.part`]) await fsp.rm(f, { force: true });
    await this.setLink(m, null);
  }

  /** Catalog files in a file or folder the user picked: → the models now usable. */
  async link(source) {
    const literal = path.resolve(String(source || ''));
    const root = (await this.stat(literal)) || String(source).trim() === String(source) ? literal : path.resolve(String(source).trim());
    const files = [];
    const pending = [{ entry: root, depth: LINK_DEPTH }];
    for (let visited = 0; pending.length && visited < LINK_ENTRIES; visited++) {
      const { entry, depth } = pending.pop();
      const st = await this.stat(entry);
      if (st?.isFile()) files.push({ file: entry, size: st.size });
      if (!st?.isDirectory() || depth === 0) continue;
      for (const name of await fsp.readdir(entry).catch(() => [])) pending.push({ entry: path.join(entry, name), depth: depth - 1 });
    }
    const linked = [];
    for (const { file, size } of files) {
      for (const m of [...this.models, SILERO_VAD]) {
        if (m.size !== size || linked.includes(m)) continue;
        if (path.resolve(file) === path.resolve(this.ownFile(m))) continue;
        if (await this.ownVerified(m)) continue;
        const r = await this.verifiedFile(m, file, null);
        if (!r) continue;
        await this.setLink(m, file, r.marker);
        linked.push(m);
      }
    }
    return linked.filter((m) => m !== SILERO_VAD).map((m) => m.id);
  }

  /** What older versions downloaded (Whisper): { bytes } – deleted only when asked. */
  async oldModels() {
    if (!this.oldDir) return { bytes: 0 };
    let bytes = 0;
    const walk = async (d) => {
      for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) await walk(p); else bytes += (await this.stat(p))?.size || 0;
      }
    };
    await walk(this.oldDir);
    return { bytes };
  }

  async removeOldModels() {
    if (this.oldDir) await fsp.rm(this.oldDir, { recursive: true, force: true });
  }
}

/** For tests (STUDYNOTES_SPEECH_FAKE=1): downloads take a moment and write nothing. */
class FakeSpeechStore extends SpeechStore {
  constructor(opts) {
    super(opts);
    this.have = new Set((process.env.STUDYNOTES_SPEECH_FAKE_MODELS || '').split(',').filter(Boolean));
  }
  async isReady(m) { return this.have.has(m.id); }
  async installedPath(m) {
    if (typeof m === 'string') m = this.get(m);
    return m && (m === SILERO_VAD || this.have.has(m.id)) ? path.join(this.dir, path.basename(m.filename)) : null;
  }
  async linkedFrom() { return null; }
  async discover() {}
  async vadPath() { return this.installedPath(SILERO_VAD); }
  async download(id, progress = () => {}) {
    const m = this.get(id);
    if (!m) throw new Error('Unknown speech model.');
    const abort = new AbortController();
    const op = this.op = { id, downloaded: 0, verifying: false, abort };
    try {
      for (let i = 1; i <= 4; i++) {
        await new Promise((r) => setTimeout(r, 150));
        if (abort.signal.aborted) return { cancelled: true };
        op.downloaded = Math.round((m.size * i) / 4);
        progress(op.downloaded, false);
      }
      this.have.add(id);
      return { cancelled: false };
    } finally { if (this.op === op) this.op = null; }
  }
  async remove(id) { this.have.delete(id); }
  async link() { return []; }
}

module.exports = { SpeechStore, FakeSpeechStore, SILERO_VAD };
