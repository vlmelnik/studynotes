'use strict';
// Updates from GitHub Releases: once a day the app asks for the latest release;
// if it is newer, the Library shows an update button. A click downloads the
// installer and starts it; the app closes so it can be replaced.
const fs = require('fs');
const path = require('path');

const LATEST = 'https://api.github.com/repos/vlmelnik/studynotes/releases/latest';

// 1.9.0-beta.4 → [1, 9, 0, 'beta', 4]; a release (no suffix) beats its own pre-releases
function parse(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([a-z]+)\.?(\d+)?)?$/i.exec(String(v).trim());
  return m && { n: [+m[1], +m[2], +m[3]], pre: m[4] ? [m[4].toLowerCase(), +(m[5] || 0)] : null };
}

/** Is version a newer than b? */
function newer(a, b) {
  const x = parse(a), y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] > y.n[i];
  if (!x.pre || !y.pre) return !x.pre && !!y.pre;
  if (x.pre[0] !== y.pre[0]) return x.pre[0] > y.pre[0];
  return x.pre[1] > y.pre[1];
}

/** The Windows installer of a GitHub release, or null (add-on data releases have none). */
function pickInstaller(rel) {
  const a = (rel && rel.assets || []).find((x) => /^StudyNotes-Setup-.+\.exe$/i.test(x.name));
  if (!a || !parse(rel.tag_name)) return null;
  return { version: String(rel.tag_name).replace(/^v/, ''), name: a.name, url: a.browser_download_url, size: a.size, page: rel.html_url };
}

/** The newer installer, or null. */
async function checkUpdate({ current, fetch }) {
  const res = await fetch(LATEST, { headers: { Accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`GitHub did not answer (HTTP ${res.status})`);
  const inst = pickInstaller(await res.json());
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

module.exports = { newer, pickInstaller, checkUpdate, download, LATEST };
