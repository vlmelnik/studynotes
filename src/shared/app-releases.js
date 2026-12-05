'use strict';

const REPO = 'vlmelnik/studynotes';
const RELEASES = `https://api.github.com/repos/${REPO}/releases`;
const LATEST = `${RELEASES}/latest`;

function parse(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([a-z]+)\.?(\d+)?)?$/i.exec(String(v).trim());
  return m && { n: [+m[1], +m[2], +m[3]], pre: m[4] ? [m[4].toLowerCase(), +(m[5] || 0)] : null };
}

function channelFor(version) {
  const parsed = parse(version);
  return parsed && (parsed.pre ? 'beta' : 'stable');
}

/** Is version a newer than b? A stable release beats its own prereleases. */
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
  const asset = rel?.assets?.find((x) => /^StudyNotes-Setup-.+\.exe$/i.test(x.name));
  if (!asset || !parse(rel.tag_name)) return null;
  return { version: String(rel.tag_name).replace(/^v/i, ''), name: asset.name, url: asset.browser_download_url, size: asset.size, page: rel.html_url };
}

async function fetchInstaller(channel, fetch) {
  const res = await fetch(channel === 'beta' ? `${RELEASES}?per_page=10` : LATEST, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'StudyNotes' },
  });
  if (!res.ok) throw new Error(`GitHub did not answer (HTTP ${res.status})`);
  const data = await res.json();
  const releases = channel === 'beta' ? data : [data];
  let best = null;
  for (const rel of releases) {
    if (rel?.draft || (channel === 'stable' && (rel?.prerelease || channelFor(rel?.tag_name) !== 'stable'))) continue;
    const inst = pickInstaller(rel);
    if (inst && (!best || newer(inst.version, best.version))) best = inst;
  }
  return best;
}

module.exports = { REPO, LATEST, channelFor, newer, pickInstaller, fetchInstaller };
