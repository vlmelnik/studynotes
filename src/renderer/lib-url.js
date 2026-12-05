// Single renderer entry point for library file URLs.
// Desktop returns `sn://lib/<rel>/<file>`; another host (e.g. Android WebView)
// can call setLibUrlResolver(fn) at start-up to return blob: or file URLs.
export { libUrl, setLibUrlResolver, desktopLibUrl, encodeRel } from '../shared/lib-url.js';

let openNotebooksHandler = null;

/** Register a host hook notified whenever open/loading notebooks change (no-op on desktop). */
export function setOpenLibNotebooksHandler(fn) {
  if (fn != null && typeof fn !== 'function') throw new TypeError('open notebooks handler must be a function');
  openNotebooksHandler = fn || null;
}

/** Notify the host which notebooks are currently open or loading so their URLs stay pinned until teardown. */
export function setOpenLibNotebooks(rels) {
  if (openNotebooksHandler) openNotebooksHandler(Array.isArray(rels) ? rels : []);
}
