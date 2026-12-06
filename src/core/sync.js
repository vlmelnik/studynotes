'use strict';
// Two-way sync engine between the local library folder and a "remote"
// (Google Drive in production, an in-memory fake in tests).
//
// It is a classic three-way sync: for every relative path we compare
//   L = the local file now, R = the remote file now, S = both as of the last
//   successful sync (persisted in a JSON state file),
// and only the side that changed since S wins. If both changed we keep both.
//
// Remote interface (see DriveRemote in drive.js):
//   init?()                         -> void          (optional)
//   rootId?                         -> string        (optional; detects a new/reset remote)
//   list()                          -> [{ id, path, md5, size, modifiedTime }]
//   upload(path, src)               -> { id, md5 }   src = Buffer or absolute file path
//   update(id, path, src)           -> { id, md5 }
//   download(id)                    -> Buffer
//   downloadToFile?(id, file)       -> void          (optional; streams big files)
//   remove(id)                      -> void          (move to trash)
//
// Relative paths are always '/'-separated, e.g. "Semester 1/Analysis/pages/ab12cd.json".

const paths = require('../shared/paths');

const STATE_VERSION = 1;
const NOTEBOOK_FILE = 'notebook.json';
const MAX_DEPTH = 32;

// ---------------------------------------------------------------- helpers

// Keep the desktop engine's UTF-8 JSON decoding, including a leading BOM.
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });

// Files we never sync: temp files from atomicWrite, dotfiles, anything in a dot-folder.
function isIgnoredName(name) {
  return name.startsWith('.') || name.endsWith('.tmp') || name.endsWith('.damaged') || name.endsWith('.renaming');
}

// Validate a relative path that came from the remote (untrusted). Returns the
// path or null. Rejects absolute paths, '..', backslashes, drive letters and
// characters Windows can't store. Dot segments are "ignored", not "unsafe",
// but the result for the caller is the same: don't touch it.
const BAD_CHARS = /[<>:"|?*\\\u0000-\u001f]/;
function validRemotePath(p) {
  if (typeof p !== 'string' || !p || p.length > 1024) return null;
  if (p.startsWith('/') || BAD_CHARS.test(p)) return null; // ':' covers "C:" and ADS
  const segs = p.split('/');
  for (const s of segs) {
    if (!s || s === '.' || s === '..') return null;
    if (/[. ]$/.test(s)) return null; // Windows silently strips trailing dot/space
  }
  if (isIgnoredName(segs[segs.length - 1]) || segs.some((s) => s.startsWith('.'))) return null;
  return p;
}

// Recursively list syncable files: rel -> { size, mtimeMs }.
async function scanLocal(fs, exclude) {
  const out = new Map();
  const walk = async (dir, depth) => {
    if (depth > MAX_DEPTH) return;
    // A folder stat failure must not make its files look deleted.
    for (const e of await fs.list(dir, { directoryStats: false })) {
      if (isIgnoredName(e.name)) continue;
      const rel = dir ? dir + '/' + e.name : e.name;
      if (e.dir) await walk(rel, depth + 1);
      else if (rel !== exclude) out.set(rel, { size: e.size, mtimeMs: e.mtimeMs });
    }
  };
  await walk('', 0);
  return out;
}

async function loadState(fs, statePath) {
  try {
    const s = JSON.parse(utf8.decode(await fs.readFile(statePath)));
    if (s && s.version === STATE_VERSION && s.files && typeof s.files === 'object') return s;
  } catch { /* missing or corrupt -> first-run semantics (safe: never deletes) */ }
  return { version: STATE_VERSION, remoteRoot: null, files: {} };
}

function pad(n) { return String(n).padStart(2, '0'); }

// "<name> (Drive conflict 2026-10-19 14-05)<ext>" next to the original.
function conflictName(rel, date) {
  const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/') + 1) : '';
  const base = rel.slice(dir.length);
  const ext = paths.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}-${pad(date.getMinutes())}`;
  return { dir, stem: `${stem} (Drive conflict ${stamp})`, ext };
}

// Remove now-empty directories upwards (stops at root or a non-empty dir).
async function pruneEmptyDirs(fs, dir) {
  while (dir) {
    try { await fs.removeEmptyDir(dir); } catch { return; }
    dir = paths.dirname(dir);
  }
}

const isAuthError = (err) => !!err && (err.code === 'NOT_SIGNED_IN' || /^AUTH_/.test(err.code || ''));

const isNotebookJson = (rel) => rel === NOTEBOOK_FILE || rel.endsWith('/' + NOTEBOOK_FILE);

// ---------------------------------------------------------------- engine

/**
 * Run one sync pass.
 * @param {object} o
 * @param {import('../platform/types').Platform} o.platform  adapter rooted at the library
 * @param {import('../platform/types').PlatformFs} o.stateFs  separate state storage
 * @param {string} [o.exclude]     state file's library-relative path if inside the library
 * @param {object} o.remote         remote implementation (see top of file)
 * @param {string} o.statePath      JSON state file relative to stateFs
 * @param {(rel:string)=>boolean} [o.skip]   true = leave this path alone this run
 * @param {(rel:string)=>boolean} [o.uploadOnly]  true = only send local changes, never change the
 *        local file (notebooks open in the editor: saved first, but must not change under it)
 * @param {(p:{done,total,path,action})=>void} [o.onProgress]
 * @param {(msg:string)=>void} [o.log]
 * @param {(rel:string)=>Promise} [o.trashLocal]   default: permanent file removal
 * @param {(rel:string)=>Promise<string>} [o.hashFile]  md5 hex of a library file
 * @param {(rel:string)=>Promise<object>} [o.uploadFile]  native-path upload, if available
 * @param {(id:string, rel:string)=>Promise<object>} [o.updateFile]  native-path update, if available
 * @param {(item:object, rel:string)=>Promise<void>} [o.downloadFile]  streamed download, verified and installed atomically
 * @param {()=>Date} [o.now]
 * @param {number} [o.saveEveryMs]  persist state at least this often during long runs
 * @param {boolean} [o.allowMassDelete]  see safety guard below
 */
async function syncLibrary({
  platform, stateFs, statePath, remote, exclude, rootLabel = '',
  skip = () => false, uploadOnly = () => false, onProgress = () => {}, log = () => {},
  caseInsensitive = false,
  trashLocal = (rel) => platform.fs.removeFile(rel),
  hashFile = (rel) => platform.fs.md5File(rel),
  uploadFile = async (rel) => remote.upload(rel, await platform.fs.readFile(rel)),
  updateFile = async (id, rel) => remote.update(id, rel, await platform.fs.readFile(rel)),
  downloadFile = async (item, rel) => {
    const bytes = await remote.download(item.id);
    if (item.md5 && await platform.hash.md5(bytes) !== item.md5) throw new Error('download checksum mismatch');
    await platform.fs.writeAtomic(rel, bytes);
  },
  now = () => new Date(platform.now()), saveEveryMs = 5000, allowMassDelete = false,
}) {
  const { fs } = platform;
  const summary = { uploaded: 0, downloaded: 0, deletedLocal: 0, deletedRemote: 0, conflicts: [], skipped: 0, deferred: 0, errors: [] };

  if (remote.init) await remote.init();
  const state = await loadState(stateFs, statePath);

  // A different remote root (folder re-created, other account) invalidates the
  // state: falling back to first-run semantics means "compare, never delete".
  if (remote.rootId && state.remoteRoot && state.remoteRoot !== remote.rootId) {
    log('sync: remote root changed, starting from a clean state');
    state.files = {};
  }
  if (remote.rootId) state.remoteRoot = remote.rootId;

  let lastSave = platform.now();
  let dirty = false;
  const saveState = async () => { await stateFs.writeAtomic(statePath, JSON.stringify(state)); lastSave = platform.now(); dirty = false; };
  const maybeSave = async () => { if (dirty && platform.now() - lastSave >= saveEveryMs) await saveState(); };
  const record = (rel, entry) => { state.files[rel] = entry; dirty = true; };
  const forget = (rel) => { if (state.files[rel]) { delete state.files[rel]; dirty = true; } };

  // --- gather the three sides
  // A missing library folder (unplugged drive, renamed folder) must never be
  // read as "the user deleted everything".
  const rootStat = await fs.stat('').catch(() => null);
  if (!rootStat || !rootStat.dir) {
    throw Object.assign(new Error(`Library folder not found${rootLabel ? ': ' + rootLabel : ''}`), { code: 'NO_LIBRARY' });
  }
  const local = await scanLocal(fs, exclude);
  const remoteMap = new Map();
  const folded = new Map(); // lower-case path -> remote path
  const ignored = new Set(); // paths left completely alone this run
  for (const item of await remote.list()) {
    const rel = validRemotePath(item.path);
    if (!rel) { log(`sync: ignoring remote file with unsafe path ${JSON.stringify(item.path)}`); summary.skipped++; continue; }
    // "A.json" and "a.json" are the same file on Windows: never let two Drive
    // files fight over one local file. The first one wins, the other is left alone.
    if (caseInsensitive) {
      const other = folded.get(rel.toLowerCase());
      if (other !== undefined && other !== rel) { log(`sync: ${rel} differs from ${other} only in case, ignoring it`); ignored.add(rel); continue; }
      folded.set(rel.toLowerCase(), rel);
    }
    const prev = remoteMap.get(rel);
    if (prev) {
      // Two remote files claim the same path (concurrent first uploads). Prefer
      // the one we already know, else the newest; leave the other untouched.
      const known = state.files[rel] && state.files[rel].id;
      const keepNew = item.id === known || (prev.id !== known && String(item.modifiedTime) > String(prev.modifiedTime));
      log(`sync: duplicate remote path ${rel}, using ${keepNew ? item.id : prev.id}`);
      if (!keepNew) continue;
    }
    remoteMap.set(rel, item);
  }

  // Local md5 with cache: unchanged (size, mtime) since last sync -> reuse.
  const localMd5 = async (rel) => {
    const L = local.get(rel);
    if (L.md5) return L.md5;
    const S = state.files[rel];
    L.md5 = (S && S.size === L.size && S.mtimeMs === L.mtimeMs && S.md5) ? S.md5 : await hashFile(rel);
    return L.md5;
  };

  // --- plan
  const ops = []; // { kind, rel }
  const all = new Set([...local.keys(), ...remoteMap.keys(), ...Object.keys(state.files)]);
  for (const rel of all) {
    if (skip(rel) || ignored.has(rel)) { summary.skipped++; continue; }
    const L = local.get(rel), R = remoteMap.get(rel), S = state.files[rel];
    try {
      if (L && R) {
        const lm = await localMd5(rel);
        if (lm === R.md5) {
          // Same content on both sides: just (re)record, no transfer.
          if (!S || S.md5 !== lm || S.id !== R.id || S.size !== L.size || S.mtimeMs !== L.mtimeMs) {
            record(rel, { id: R.id, md5: lm, size: L.size, mtimeMs: L.mtimeMs });
          }
          continue;
        }
        const lc = !S || lm !== S.md5;
        const rc = !S || R.md5 !== S.md5;
        if (lc && rc) ops.push({ kind: 'conflict', rel });
        else if (lc) ops.push({ kind: 'update', rel });
        else ops.push({ kind: 'download', rel });
      } else if (L) {
        if (!S) ops.push({ kind: 'upload', rel });                       // new locally
        else if (await localMd5(rel) === S.md5) ops.push({ kind: 'trashLocal', rel }); // deleted remotely
        else ops.push({ kind: 'upload', rel });                          // deleted remotely but edited locally
      } else if (R) {
        if (!S) ops.push({ kind: 'download', rel });                     // new remotely
        else if (R.md5 === S.md5) ops.push({ kind: 'removeRemote', rel }); // deleted locally
        else ops.push({ kind: 'download', rel });                        // deleted locally but edited remotely
      } else {
        forget(rel);                                                     // gone on both sides
      }
    } catch (err) {
      summary.errors.push({ path: rel, message: err.message });
      log(`sync: ${rel}: ${err.message}`);
    }
  }

  // Safety guard: an empty remote that would make us trash local files almost
  // always means the wrong folder/account, not "everything was deleted elsewhere".
  if (!allowMassDelete && remoteMap.size === 0 && ops.some((o) => o.kind === 'trashLocal')) {
    throw Object.assign(new Error('Remote library is empty; refusing to delete local files (pass allowMassDelete to override)'), { code: 'MASS_DELETE' });
  }
  // Same the other way round: an empty local library must not empty the Drive.
  if (!allowMassDelete && local.size === 0 && ops.some((o) => o.kind === 'removeRemote')) {
    throw Object.assign(new Error('Local library is empty; refusing to delete files on Drive (pass allowMassDelete to override)'), { code: 'MASS_DELETE' });
  }

  // Order: deletions first (notebook.json first, so a half-deleted notebook is
  // no longer a notebook), then all other transfers, then notebook.json
  // transfers last, so a notebook never references page files that aren't there yet.
  const rank = (op) => {
    const nb = isNotebookJson(op.rel);
    if (op.kind === 'trashLocal' || op.kind === 'removeRemote') return nb ? 0 : 1;
    return nb ? 3 : 2;
  };
  ops.sort((a, b) => rank(a) - rank(b) || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  // Has the local file changed since we scanned it? (user edited during the run)
  const localMoved = async (rel) => {
    const L = local.get(rel);
    const st = await fs.stat(rel).catch(() => null);
    if (!L) return !!st;
    return !st || st.size !== L.size || st.mtimeMs !== L.mtimeMs;
  };

  // Returns the stat of the verified, atomically installed file.
  const fetchInto = async (R, rel) => {
    await downloadFile(R, rel);
    return fs.stat(rel);
  };

  // --- execute
  let done = 0;
  for (const op of ops) {
    const { rel } = op;
    const L = local.get(rel), R = remoteMap.get(rel);
    onProgress({ done, total: ops.length, path: rel, action: op.kind });
    // Re-check: a notebook may have been opened in the editor since planning.
    if (skip(rel)) { summary.skipped++; done++; continue; }
    // Open notebooks: anything that would change the local file waits until
    // the notebook is closed (the editor holds it in memory).
    if (uploadOnly(rel) && op.kind !== 'upload' && op.kind !== 'update') { summary.deferred++; done++; continue; }
    // Never send a damaged notebook.json (cut off by a crash) to Drive.
    if ((op.kind === 'upload' || op.kind === 'update' || op.kind === 'conflict') && isNotebookJson(rel) && L) {
      let ok = true;
      try { JSON.parse(utf8.decode(await fs.readFile(rel))); } catch { ok = false; }
      if (!ok) { summary.skipped++; log(`sync: ${rel} is damaged, not uploaded`); done++; continue; }
    }
    try {
      if (op.kind === 'upload') {
        const lm = await localMd5(rel);
        const res = await uploadFile(rel);
        record(rel, { id: res.id, md5: res.md5 || lm, size: L.size, mtimeMs: L.mtimeMs });
        summary.uploaded++;
      } else if (op.kind === 'update') {
        const lm = await localMd5(rel);
        const res = await updateFile(R.id, rel);
        record(rel, { id: res.id || R.id, md5: res.md5 || lm, size: L.size, mtimeMs: L.mtimeMs });
        summary.uploaded++;
      } else if (op.kind === 'download') {
        if (await localMoved(rel)) { summary.skipped++; log(`sync: ${rel} changed locally during sync, retry later`); continue; }
        const st = await fetchInto(R, rel);
        record(rel, { id: R.id, md5: R.md5, size: st.size, mtimeMs: st.mtimeMs });
        summary.downloaded++;
      } else if (op.kind === 'trashLocal') {
        if (await localMoved(rel)) { summary.skipped++; continue; }
        await trashLocal(rel);
        await pruneEmptyDirs(fs, paths.dirname(rel));
        forget(rel);
        summary.deletedLocal++;
      } else if (op.kind === 'removeRemote') {
        await remote.remove(R.id, rel);
        forget(rel);
        summary.deletedRemote++;
      } else if (op.kind === 'conflict') {
        if (await localMoved(rel)) { summary.skipped++; continue; }
        // Keep both: the remote version goes next to the local file under a
        // conflict name (the app ignores such names in pages/), the local
        // version overwrites the remote, and the copy is uploaded too so
        // every device ends up with both.
        const { dir, stem, ext } = conflictName(rel, now());
        let copyRel = `${dir}${stem}${ext}`;
        for (let i = 2; local.has(copyRel) || remoteMap.has(copyRel) || await fs.stat(copyRel).catch(() => null); i++) {
          copyRel = `${dir}${stem} ${i}${ext}`;
        }
        const cst = await fetchInto(R, copyRel);
        summary.downloaded++;
        const lm = await localMd5(rel);
        const res = await updateFile(R.id, rel);
        record(rel, { id: res.id || R.id, md5: res.md5 || lm, size: L.size, mtimeMs: L.mtimeMs });
        const up = await uploadFile(copyRel);
        record(copyRel, { id: up.id, md5: up.md5 || R.md5, size: cst.size, mtimeMs: cst.mtimeMs });
        summary.uploaded += 2;
        summary.conflicts.push(rel);
        log(`sync: conflict on ${rel}, Drive version kept as ${copyRel}`);
      }
    } catch (err) {
      // A sign-in problem (signed out, revoked, a blocked or cancelled Google
      // window…) would fail every remaining file the same way: stop here.
      if (isAuthError(err)) { await saveState(); throw err; }
      summary.errors.push({ path: rel, message: err.message });
      log(`sync: ${op.kind} ${rel} failed: ${err.message}`);
    }
    done++;
    await maybeSave();
  }
  onProgress({ done, total: ops.length, path: null, action: 'done' });
  await saveState();
  return summary;
}

module.exports = { syncLibrary, validRemotePath, conflictName, isAuthError };
