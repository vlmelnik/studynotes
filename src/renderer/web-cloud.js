// Google Drive sync for the web / WebView build: the core sync engine and
// Drive client behind a browser token provider (google-token.js). Same Drive
// folder layout and three-way rules as the desktop. The web only syncs the
// library: the desktop-only PDF/ and Backups/ areas are neither read nor
// created here.
//
// Kept in app state (never in the library, never tokens): the signed-in
// account label and the sync state file.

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

export class WebCloud extends SyncScheduler {
  /**
   * @param {object} o
   * @param {object} o.platform        library platform (sync reads and writes it)
   * @param {object} o.stateFs         app state storage
   * @param {object} o.tokens          token provider (see google-token.js)
   * @param {Function} [o.fetch]
   * @param {() => boolean} o.auto     automatic sync setting
   * @param {(st: object) => void} o.onStatus
   * @param {() => void} [o.requestSync]       timer tick: the app saves open notebooks, then calls sync()
   * @param {() => void} [o.onLibraryChanged]
   */
  constructor(o) {
    super();
    this.o = o;
    this.status = { state: 'off', last: null, message: '' };
    this.account = undefined; // undefined = not loaded yet, null = signed out
    this.openNotebooks = [];
    this.remoteState = {};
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
      this._remote = new DriveRemote({
        auth: this.o.tokens,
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

  async signOut() {
    this.stopTimer();
    this.o.tokens.signOut();
    this._remote = null;
    this.remoteState = {};
    this.account = null;
    await this.o.stateFs.removeFile(SYNC_STATE_FILE).catch(() => {});
    await this.o.stateFs.removeFile(ACCOUNT_FILE).catch(() => {});
    this.setStatus({ state: 'off', message: '', last: null });
  }

  setOpenNotebooks(list) {
    this.openNotebooks = Array.isArray(list) ? list.map(String) : [];
  }

  async _sync() {
    if (!(await this._loadAccount())) return null;
    this.setStatus({ state: 'syncing', message: 'Syncing…', progress: null });
    const inOpen = (rel) => this.openNotebooks.some((nb) => rel === nb || rel.startsWith(nb + '/'));
    try {
      const remote = this.remote();
      await remote.init();
      const summary = await syncLibrary({
        platform: this.o.platform,
        stateFs: this.o.stateFs,
        statePath: SYNC_STATE_FILE,
        remote,
        rootLabel: 'browser storage',
        // Open notebooks were saved just before: their changes go up, but
        // nothing is written into them while they are open.
        uploadOnly: inOpen,
        onProgress: (p) => {
          if (p && p.total) this.setStatus({ state: 'syncing', message: `Syncing ${Math.min(p.done + 1, p.total)} / ${p.total}…`, progress: { done: p.done, total: p.total } });
        },
      });
      if (remote.cleanup) await remote.cleanup().catch(() => {});
      const n = summary.uploaded + summary.downloaded + summary.deletedLocal + summary.deletedRemote;
      const errors = (summary.errors || []).length;
      const parts = [];
      if (summary.conflicts.length) parts.push(`${summary.conflicts.length} conflict(s) – both versions kept`);
      parts.push(n ? `${n} change(s) synced` : 'Up to date');
      if (summary.deferred) parts.push('changes from your other device arrive when you close the open notebook');
      if (errors) parts.push(`${errors} file(s) failed, will retry`);
      this.setStatus({ state: errors ? 'warning' : 'idle', last: Date.now(), message: parts.join(' · '), summary, progress: null });
      if ((summary.downloaded || summary.deletedLocal) && this.o.onLibraryChanged) this.o.onLibraryChanged();
      return summary;
    } catch (err) {
      const code = err.code || '';
      if (code === 'NOT_SIGNED_IN') {
        // The token ran out and Google needs a click to renew it.
        this.setStatus({ state: 'warning', message: 'Google sign-in expired – click Sync now to continue', progress: null });
        return null;
      }
      const message = code === 'AUTH_REVOKED' ? 'Signed out – please sign in to Google again'
        : code === 'MASS_DELETE' ? 'Stopped: one side looks empty, nothing was deleted. Check your library and Drive.'
          : `Sync failed: ${err.message}`;
      this.setStatus({ state: 'error', message, progress: null });
      return null;
    }
  }

  // Automatic sync every 15 minutes (and shortly after start). The app is
  // asked first, so it can save every open notebook before the sync runs.
  schedule() {
    this.stopTimer();
    if (!this.account || !this.o.auto()) return;
    this.startTimer(() => (this.o.requestSync ? this.o.requestSync() : this.sync()));
  }

  dispose() {
    this.stopTimer();
  }
}
