// Google Drive sync for the web / WebView build: the core sync engine and
// Drive client behind a browser token provider (google-token.js). Same Drive
// folder layout and three-way rules as the desktop. The web only syncs the
// library: the desktop-only PDF/ and Backups/ areas are neither read nor
// created here.
//
// Kept in app state (never in the library, never tokens): the signed-in
// account label and the sync state file.
//
// Signing out (or disposing) starts a new generation. A sync pass of an older
// generation may still finish its current request, but it can no longer get
// a token, change a library file, write the sync state, report a status or
// announce library changes.

import syncMod from '../core/sync.js';
import driveMod from '../core/drive.js';
import schedulerMod from '../core/sync-scheduler.js';

const { syncLibrary } = syncMod;
const { DriveRemote } = driveMod;
const { SyncScheduler } = schedulerMod;

export const SYNC_STATE_FILE = 'drive-sync-state.json';
export const ACCOUNT_FILE = 'drive-account.json';

async function readJson(fs, file) {
  try { return JSON.parse(await fs.readText(file)); } catch { return null; }
}

// (an AUTH_ code: the sync engine stops at the first one)
function staleError() {
  return Object.assign(new Error('Signed out during the sync'), { code: 'AUTH_SIGNED_OUT' });
}

// The library writes a sync pass may make (src/core/sync.js and its default
// download and trash steps).
const FS_WRITES = ['writeAtomic', 'removeFile', 'removeEmptyDir', 'remove', 'rename', 'mkdirp', 'mkdir', 'copy'];

/** `fs` whose writes fail once `live()` is false; reads pass through. */
function guardFs(fs, live) {
  const out = { ...fs };
  for (const m of FS_WRITES) {
    if (typeof fs[m] === 'function') out[m] = (...a) => (live() ? fs[m](...a) : Promise.reject(staleError()));
  }
  return out;
}

export class WebCloud extends SyncScheduler {
  /**
   * @param {object} o
   * @param {object} o.platform        library platform (sync reads and writes it)
   * @param {object} o.stateFs         app state storage
   * @param {object} o.tokens          token provider (see google-token.js)
   * @param {Function} [o.fetch]
   * @param {() => boolean} o.auto     automatic sync setting
   * @param {(st: object) => void} o.onStatus
   * @param {() => void} [o.requestSync]       timer tick: the app saves open notebooks, then calls sync({ background: true })
   * @param {() => void} [o.onLibraryChanged]
   */
  constructor(o) {
    super();
    this.o = o;
    this.status = { state: 'off', last: null, message: '' };
    this.account = undefined; // undefined = not loaded yet, null = signed out
    this.openNotebooks = [];
    this.remoteState = {};
    this.generation = 0;
    this.allowPrompt = false; // may the running pass show a Google pop-up?
  }

  async _loadAccount() {
    if (this.account === undefined) {
      const acc = await readJson(this.o.stateFs, ACCOUNT_FILE);
      this.account = acc && typeof acc === 'object' ? { email: acc.email || null, name: acc.name || null } : null;
      if (this.account) {
        this.o.tokens.restore(this.account);
        this.setStatus({ state: 'idle' });
      }
    }
    return this.account;
  }

  /** Loads the remembered account and starts automatic sync. */
  async start() {
    await this._loadAccount();
    this.schedule();
  }

  setStatus(patch) {
    this.status = { ...this.status, ...patch };
    this.o.onStatus(this.status);
  }

  remote() {
    if (!this._remote) {
      const tokens = this.o.tokens;
      const gen = this.generation;
      this._remote = new DriveRemote({
        // No token for a pass from before a sign-out; background passes must
        // never open a Google pop-up.
        auth: {
          getAccessToken: async (opts = {}) => {
            if (gen !== this.generation) throw staleError();
            return tokens.getAccessToken({ ...opts, allowPrompt: this.allowPrompt });
          },
        },
        fetch: this.o.fetch || ((...a) => globalThis.fetch(...a)),
        state: this.remoteState,
        roles: ['sync'],
        redirect: 'follow',
      });
    }
    return this._remote;
  }

  async info() {
    const account = await this._loadAccount();
    return {
      configured: true,
      ownClient: false,
      ownClientSupported: false,
      licence: false,
      signInHint: 'A Google window opens – choose your account and allow access.',
      account,
      status: this.status,
      auto: this.o.auto(),
    };
  }

  async signIn() {
    await this.o.tokens.signIn();
    const acc = await this.remote().account().catch(() => ({ email: null, name: null }));
    this.o.tokens.setHint(acc.email);
    await this.o.stateFs.writeAtomic(ACCOUNT_FILE, JSON.stringify(acc));
    this.account = acc;
    this.setStatus({ state: 'idle', message: '' });
    this.schedule();
    return acc;
  }

  // Forgets the sign-in. The running pass loses its token at once and, being
  // of an older generation now, can no longer write state or report.
  _forget() {
    this.generation++;
    this.stopTimer();
    this.o.tokens.signOut();
    this.account = null;
    this._remote = null;
    this.remoteState = {};
  }

  async signOut() {
    this._forget();
    // Wait for the old pass, so nothing it does afterwards can bring the files back.
    await Promise.all([this.running, this.next].map((p) => p && p.catch(() => {})));
    await this.o.stateFs.removeFile(SYNC_STATE_FILE).catch(() => {});
    await this.o.stateFs.removeFile(ACCOUNT_FILE).catch(() => {});
    this.setStatus({ state: 'off', message: '', last: null, progress: null });
  }

  setOpenNotebooks(list) {
    this.openNotebooks = Array.isArray(list) ? list.map(String) : [];
  }

  /**
   * One pass. opts.background: started by the timer, not by the user, so a
   * Google pop-up is never allowed (the browser would block it anyway).
   */
  async _sync(opts = {}) {
    if (!(await this._loadAccount())) return null;
    const gen = this.generation;
    const live = () => gen === this.generation;
    const status = (patch) => { if (live()) this.setStatus(patch); };
    const changed = () => { if (live() && this.o.onLibraryChanged) this.o.onLibraryChanged(); };
    // A pass from before a sign-out must not touch the library or the sync state.
    const platform = { ...this.o.platform, fs: guardFs(this.o.platform.fs, live) };
    const stateFs = guardFs(this.o.stateFs, live);
    const inOpen = (rel) => this.openNotebooks.some((nb) => rel === nb || rel.startsWith(nb + '/'));
    let touched = false; // local files may have changed
    this.allowPrompt = !opts.background;
    status({ state: 'syncing', message: 'Syncing…', progress: null });
    try {
      const remote = this.remote();
      const summary = await syncLibrary({
        platform,
        stateFs,
        skip: () => !live(),
        statePath: SYNC_STATE_FILE,
        remote,
        rootLabel: 'browser storage',
        // Open notebooks were saved just before: their changes go up, but
        // nothing is written into them while they are open.
        uploadOnly: inOpen,
        onProgress: (p) => {
          if (!p) return;
          if (/^(download|trashLocal|conflict)$/.test(p.action)) touched = true;
          if (p.total) status({ state: 'syncing', message: `Syncing ${Math.min(p.done + 1, p.total)} / ${p.total}…`, progress: { done: p.done, total: p.total } });
        },
      });
      if (!live()) return null;
      if (remote.cleanup) await remote.cleanup().catch(() => {});
      const n = summary.uploaded + summary.downloaded + summary.deletedLocal + summary.deletedRemote;
      const errors = (summary.errors || []).length;
      const parts = [];
      if (summary.conflicts.length) parts.push(`${summary.conflicts.length} conflict(s) – both versions kept`);
      parts.push(n ? `${n} change(s) synced` : 'Up to date');
      if (summary.deferred) parts.push('changes from your other device arrive when you close the open notebook');
      if (errors) parts.push(`${errors} file(s) failed, will retry`);
      status({ state: errors ? 'warning' : 'idle', last: Date.now(), message: parts.join(' · '), summary, progress: null });
      if (summary.downloaded || summary.deletedLocal) changed();
      return summary;
    } catch (err) {
      if (!live()) return null;
      // A pass that stopped half-way may already have changed local files.
      if (touched) changed();
      const code = err.code || '';
      if (code === 'NOT_SIGNED_IN') {
        // The token ran out and Google needs a click to renew it.
        status({ state: 'warning', message: 'Google sign-in expired – click Sync now to continue', progress: null });
        return null;
      }
      if (code === 'AUTH_POPUP_BLOCKED') {
        status({ state: 'warning', message: err.message, progress: null });
        return null;
      }
      if (code === 'AUTH_REVOKED' || code === 'AUTH_SIGN_IN_REQUIRED') {
        // Access is gone, or Google wants the user to choose the account:
        // sign out so Settings offers sign-in again (which records the chosen
        // account) and the timer stops retrying. The sync state stays.
        this._forget();
        const gen2 = this.generation;
        await this.o.stateFs.removeFile(ACCOUNT_FILE).catch(() => {});
        if (gen2 === this.generation) this.setStatus({ state: 'error', message: 'Signed out – please sign in to Google again', progress: null });
        return null;
      }
      const message = code === 'MASS_DELETE' ? 'Stopped: one side looks empty, nothing was deleted. Check your library and Drive.'
        : `Sync failed: ${err.message}`;
      status({ state: 'error', message, progress: null });
      return null;
    } finally {
      this.allowPrompt = false;
    }
  }

  // Automatic sync every 15 minutes (and shortly after start). The app is
  // asked first, so it can save every open notebook before the sync runs.
  schedule() {
    this.stopTimer();
    if (!this.account || !this.o.auto()) return;
    this.startTimer(() => (this.o.requestSync ? this.o.requestSync() : this.sync({ background: true })));
  }

  dispose() {
    this.generation++;
    this.stopTimer();
    this.o.tokens.signOut();
  }
}
