'use strict';
// Feature capabilities reported by window.api.info().capabilities so the
// renderer hides or skips features a host does not provide instead of
// branching on platform strings.

const CAPABILITY_KEYS = Object.freeze([
  'fillSign',
  'externalPdf',
  'send',
  'windowsInk',
  'inkToText',
  'bgRemove',
  'googleOcr',
  'driveSync',
  'backups',
  'chooseLibraryFolder',
  'reader',
  'study',
  'stickers',
]);

/** Desktop capabilities: everything on, with windowsInk tied to Windows. */
function desktopCapabilities(platform) {
  return {
    fillSign: true,
    externalPdf: true,
    send: true,
    windowsInk: platform === 'win32',
    inkToText: true,
    bgRemove: true,
    googleOcr: true,
    driveSync: true,
    backups: true,
    chooseLibraryFolder: true,
    reader: true,
    study: true,
    stickers: true,
  };
}

/** Web / browser build (src/renderer/web-entry.js): what runs in the page so far. */
function webCapabilities() {
  return { ...allOffCapabilities(), bgRemove: true };
}

/** Android Capacitor app (src/renderer/web-entry.js): web capabilities plus native share sheet. */
function androidCapabilities() {
  return { ...webCapabilities(), send: true };
}

/** Every capability disabled (used by tests to verify a minimal host). */
function allOffCapabilities() {
  const out = {};
  for (const k of CAPABILITY_KEYS) out[k] = false;
  return out;
}

/** True when `info` reports capability `name` enabled (defaults true if capabilities are absent). */
function hasCap(info, name) {
  const c = info && info.capabilities;
  return c ? !!c[name] : true;
}

module.exports = { CAPABILITY_KEYS, desktopCapabilities, webCapabilities, androidCapabilities, allOffCapabilities, hasCap };
