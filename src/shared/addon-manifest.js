'use strict';
// What an add-on says about itself (docs/EXTENSIONS.md): its own version, the
// oldest StudyNotes it runs on (minApp) and whether it belongs to Pro. Built-in
// add-ons ship with the app; add-on packages released on their own (later) carry
// the same fields, so the app can say "needs StudyNotes 1.10" instead of breaking.
// Pure: no DOM, no Node.

// 1.9.0-beta.5 → { n: [1, 9, 0], pre: 'beta.5' }
// shortcut: the same compare as src/main/app-update.js – merge them when that file is free
function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([\w.]+))?$/.exec(String(v || '').trim());
  return m && { n: [+m[1], +m[2], +m[3]], pre: m[4] || '' };
}

/** a ≥ b by major.minor.patch (a pre-release of 1.9.0 counts as 1.9.0: test builds run 1.9 add-ons) */
function atLeast(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] > y.n[i];
  return true;
}

/** Why this add-on cannot run in this app (a sentence), or null. */
function manifestProblem(def, appVersion) {
  if (!def || typeof def !== 'object') return 'not an add-on';
  if (def.version !== undefined && !parseVersion(def.version)) return `bad version "${def.version}"`;
  if (def.minApp !== undefined) {
    if (!parseVersion(def.minApp)) return `bad minApp "${def.minApp}"`;
    if (appVersion && parseVersion(appVersion) && !atLeast(appVersion, def.minApp)) return `needs StudyNotes ${def.minApp} or newer`;
  }
  if (def.pro !== undefined && typeof def.pro !== 'boolean') return 'pro must be true or false';
  return null;
}

module.exports = { parseVersion, atLeast, manifestProblem };
