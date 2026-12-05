// Single renderer entry point for library file URLs.
// Desktop returns `sn://lib/<rel>/<file>`; another host (e.g. Android WebView)
// can call setLibUrlResolver(fn) at start-up to return blob: or file URLs.
export { libUrl, setLibUrlResolver, desktopLibUrl, encodeRel } from '../shared/lib-url.js';
