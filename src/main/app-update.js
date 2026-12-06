'use strict';
// Updates from GitHub Releases: once a day the app asks for the latest release;
// if it is newer, the Library shows an update button. A click downloads the
// installer and starts it; the app closes so it can be replaced.
const fs = require('fs');
const path = require('path');

const { REPO, LATEST, channelFor, newer, pickInstaller, fetchInstaller } = require('../shared/app-releases');
// The StudyNotes server (tools/stats-worker): the daily check goes through it only after the agreement (src/main/main.js) and falls back to GitHub
const UPDATE_WORKER_URL = 'https://studynotes-stats.studynotes-vlmelnik.workers.dev';

function validWorkerInstaller(inst, channel) {
  if (typeof inst?.version !== 'string' || inst.version !== inst.version.trim() ||
      typeof inst.name !== 'string' || !/^StudyNotes-Setup-[a-z0-9._-]+\.exe$/i.test(inst.name) ||
      !Number.isSafeInteger(inst.size) || inst.size <= 0) return false;
  const releaseChannel = channelFor(inst.version);
  if (!releaseChannel || (channel === 'stable' && releaseChannel !== 'stable')) return false;
  // Keep the existing download trust boundary when discovery goes through the Worker.
  const releases = `https://github.com/${REPO}/releases`;
  return ['', 'v', 'V'].some(prefix => {
    const tag = prefix + inst.version;
    return inst.url === `${releases}/download/${tag}/${inst.name}` && inst.page === `${releases}/tag/${tag}`;
  });
}

/** The newer installer, or null. */
async function checkUpdate({ current, fetch, workerUrl = UPDATE_WORKER_URL, platform = process.platform }) {
  const channel = channelFor(current) || 'stable';
  if (workerUrl && platform === 'win32') {
    try {
      const url = new URL('/v1/update', workerUrl);
      if (url.protocol !== 'https:') throw new Error('The update Worker requires HTTPS');
      url.search = new URLSearchParams({ v: current, ch: channel, os: 'win' });
      const res = await fetch(url.toString(), {
        headers: { 'User-Agent': 'StudyNotes' }, credentials: 'omit',
        redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`The update Worker did not answer (HTTP ${res.status})`);
      const inst = await res.json();
      if (inst === null) return null;
      if (!validWorkerInstaller(inst, channel)) throw new Error('Invalid update Worker response');
      return newer(inst.version, current) ? inst : null;
    } catch { /* Retry through GitHub if the Worker is unavailable. */ }
  }
  const inst = await fetchInstaller(channel, fetch);
  return inst && newer(inst.version, current) ? inst : null;
}

/** Downloads the installer to dir; onProgress(0..1). Resolves to the file. */
async function download(inst, { fetch, dir, onProgress = () => {} }) {
  const res = await fetch(inst.url);
  if (!res.ok || !res.body) throw new Error(`The download failed (HTTP ${res.status})`);
  const total = Number(res.headers.get('content-length')) || inst.size || 0;
  const file = path.join(dir, path.basename(inst.name));
  const part = file + '.part';
  const out = fs.createWriteStream(part);
  let got = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (!out.write(value)) await new Promise((r) => out.once('drain', r));
      if (total) onProgress(Math.min(1, got / total));
    }
    await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  } catch (err) { out.destroy(); await fs.promises.rm(part, { force: true }); throw err; }
  // a cut-off download must never be started
  if (inst.size && got !== inst.size) { await fs.promises.rm(part, { force: true }); throw new Error('The download was incomplete – try again.'); }
  await fs.promises.rename(part, file);
  return file;
}

module.exports = { newer, pickInstaller, checkUpdate, download, LATEST, UPDATE_WORKER_URL };
