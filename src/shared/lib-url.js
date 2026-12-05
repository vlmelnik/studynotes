'use strict';
// Single place for library file URLs (sn://lib/<notebook>/<file> on desktop).
// Pure string code (no Node, Electron or DOM) so both unit tests and the
// renderer share the exact encoding. Another platform (e.g. Android WebView)
// can plug in a custom resolver at start-up via setLibUrlResolver().

function encodeRel(rel) {
  return String(rel).split('/').map(encodeURIComponent).join('/');
}

/**
 * Desktop URL for a file inside the library (`sn://lib/<rel>/<file>`).
 * Preserves `/` separators and percent-encodes each path segment unless
 * `opts.rawFile` is true (matches legacy asset URLs where `file` is appended
 * verbatim and must not double-encode existing `%XX` escapes).
 * @param {string} rel Notebook or folder path relative to the library root ('' for root).
 * @param {string} file File path relative to `rel` (e.g. 'source.pdf', 'assets/<hash>.png').
 * @param {{ v?: string|number, query?: string, rawFile?: boolean }} [opts] Optional cache-buster, query string, or raw file path.
 */
function desktopLibUrl(rel, file, opts) {
  const parts = [];
  if (rel) parts.push(encodeRel(rel));
  if (file) parts.push(opts && opts.rawFile ? String(file) : encodeRel(file));
  let url = 'sn://lib/' + parts.join('/');
  if (opts && opts.v != null && opts.v !== '') url += '?v=' + encodeURIComponent(String(opts.v));
  else if (opts && opts.query) url += '?' + String(opts.query).replace(/^\?/, '');
  return url;
}

let resolver = desktopLibUrl;

/**
 * Build a URL for a file in the library. Uses the desktop `sn://lib/` scheme
 * by default unless another platform installed a resolver at start-up.
 */
function libUrl(rel, file, opts) {
  return resolver(rel, file, opts);
}

/**
 * Install a platform-specific library URL resolver (e.g. blob: or converted
 * file URLs). Pass null/undefined to restore the desktop `sn://lib/` resolver.
 */
function setLibUrlResolver(fn) {
  if (fn == null) {
    resolver = desktopLibUrl;
    return;
  }
  if (typeof fn !== 'function') throw new TypeError('libUrl resolver must be a function');
  resolver = fn;
}

module.exports = { encodeRel, desktopLibUrl, libUrl, setLibUrlResolver };
