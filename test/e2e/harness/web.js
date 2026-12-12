// The web host of the shared harness (STUDYNOTES_HOST=web): the same suites
// against the web build in headless Chromium instead of Electron.
//
// The page runs the shipped code under its own CSP. Only the things a suite
// does outside the page get a bridge here:
//   - a file path given to window.api (importFiles, addSourceFile, exportTo)
//     becomes a File, or the browser's download written to that path;
//   - the library and the settings live in IndexedDB. Files a suite prepared on
//     disk are stored there before the app starts; host.syncDisk() copies the
//     library back to the same folder so the suite can read it.
'use strict';
const fs = require('fs');
const path = require('path');
const { errors: sharedErrors } = require('./report');
const { WEB_PATH, startStaticServer, launchChromium } = require('./web-server');
const { build } = require('../../../scripts/build');

const root = path.join(__dirname, '..', '..', '..');
const LIBRARY_DB = 'studynotes-library', STATE_DB = 'studynotes-state';

let chromium = null; // one browser per suite, ends with the process
const servers = new Map(); // variant -> { url }
const profiles = new Map(); // user data folder -> browser context (its IndexedDB survives a restart of the app)

// Pro is open in the tests, as in the desktop development build: a build with
// the switch from scripts/build.js. STUDYNOTES_PRO_LOCKED gets the shipped one.
async function serve(variant) {
  if (!servers.has(variant)) {
    // (the runner builds both once and says where)
    const ready = process.env.STUDYNOTES_WEB_BUILDS;
    const dist = path.join(ready || path.join(root, 'test', 'out', 'web'), variant);
    if (!ready) await build({ web: true, proOpen: variant === 'open', outDir: dist });
    servers.set(variant, await startStaticServer(dist));
  }
  return servers.get(variant).url;
}

// A browser page may only read fixtures and its own scratch files.
function inside(dir, file) {
  const resolved = path.resolve(dir, file);
  if (!resolved.startsWith(path.resolve(dir) + path.sep)) throw new Error('Outside test folder');
  return resolved;
}

const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const f = path.join(dir, e.name);
  return e.isDirectory() ? walk(f, base) : [path.relative(base, f).split(path.sep).join('/')];
});

// Stores files (and their folders) in the database layout of src/renderer/idb-platform.js.
const putFiles = (page, dbName, files) => page.evaluate(async ([name, list]) => {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => { for (const s of ['files', 'dirs']) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const tx = db.transaction(['files', 'dirs'], 'readwrite');
  const mtimeMs = Date.now();
  for (const [file, b64] of list) {
    tx.objectStore('files').put({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), mtimeMs }, file);
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i++) tx.objectStore('dirs').put({ mtimeMs }, parts.slice(0, i).join('/'));
  }
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
  db.close();
}, [dbName, files.map(([f, data]) => [f, Buffer.from(data).toString('base64')])]);

// Runs in the page before any script of the app: window.api understands the
// paths a suite uses. Everything else is the app's own implementation.
function bridgeApi() {
  let api;
  const toFile = async (entry) => {
    if (typeof entry !== 'string') return entry;
    const { name, b64 } = await window.__snHostRead(entry);
    return new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name, { type: /\.pdf$/i.test(name) ? 'application/pdf' : '' });
  };
  Object.defineProperty(window, 'api', {
    configurable: true,
    get: () => api,
    set(value) {
      api = value;
      const { importFiles, addSourceFile, exportPdf } = value;
      value.importFiles = async (parent, files) => importFiles(parent, await Promise.all((files || []).map(toFile)));
      value.addSourceFile = async (rel, file) => addSourceFile(rel, await toFile(file));
      // the desktop's test-only export without a dialog: here the real export, its download saved as `target`
      value.exportTo = async (rel, pageIds, target, inline, editorPages) => {
        const saved = window.__snHostDownload(target);
        await Promise.all([saved, exportPdf(rel, pageIds, inline, editorPages)]);
        return target;
      };
    },
  });
}

async function launch({ tmp, env = {}, viewport = { width: 1500, height: 940 }, args = [], userData, library, errors = sharedErrors } = {}) {
  if (args.length) throw new Error('the web host has no command line: ' + args.join(' '));
  const libDir = library || path.join(tmp, 'Library');
  const stateDir = userData || path.join(tmp, 'u');
  const url = await serve(env.STUDYNOTES_PRO_LOCKED ? 'locked' : 'open');
  chromium ||= await launchChromium();

  const profile = `${stateDir}|${libDir}`;
  const fresh = !profiles.has(profile);
  if (fresh) {
    const context = await chromium.browser.newContext({ viewport: viewport || { width: 1280, height: 860 }, acceptDownloads: true });
    // (headless Chromium has a clipboard of its own, not the system's)
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: url });
    profiles.set(profile, context);
    const seed = await context.newPage();
    await seed.goto(url + '/away.html');
    if (fs.existsSync(libDir)) await putFiles(seed, LIBRARY_DB, walk(libDir).map((f) => [f, fs.readFileSync(path.join(libDir, f))]));
    const config = path.join(stateDir, 'config.json');
    if (fs.existsSync(config)) await putFiles(seed, STATE_DB, [['settings.json', JSON.stringify(JSON.parse(fs.readFileSync(config, 'utf8')).settings || {})]]);
    await seed.close();
  }
  const context = profiles.get(profile);
  const win = await context.newPage();
  win.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  win.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  if (viewport) await win.setViewportSize(viewport);
  await win.exposeFunction('__snHostRead', (file) => ({ name: path.basename(file), b64: fs.readFileSync(
    path.resolve(file).startsWith(path.resolve(tmp) + path.sep) ? inside(tmp, file) : inside(path.join(root, 'test', 'fixtures'), file)
  ).toString('base64') }));
  await win.exposeFunction('__snHostDownload', async (target) => {
    const download = await win.waitForEvent('download', { timeout: 120000 });
    await download.saveAs(inside(tmp, target));
  });
  await win.addInitScript(bridgeApi);
  await win.goto(url + WEB_PATH, { waitUntil: 'load' });
  await win.waitForFunction(() => window.__app);

  // The desktop leaves the first-start agreement out in tests; here it is accepted like a user does.
  if (!env.STUDYNOTES_AGREEMENT && await win.evaluate(() => !!window.__app.agreementPending)) {
    await win.getByRole('button', { name: 'Accept and continue', exact: true }).click();
    await win.waitForFunction(() => !window.__app.agreementPending);
  }

  const ed = (fn, arg) => win.evaluate(fn, arg);
  // Closing the tab: the page saves what is open, like on a real close.
  const close = async () => {
    if (win.isClosed()) return;
    const closed = win.waitForEvent('close', { timeout: 30000 });
    await win.close({ runBeforeUnload: true });
    await closed;
  };
  const noElectron = (what) => () => { throw new Error(`${what} needs Electron: use the host object of the harness or skip the section on the web host`); };
  const app = { close, evaluate: noElectron('app.evaluate'), process: noElectron('app.process'), waitForEvent: noElectron('app.waitForEvent'), windows: noElectron('app.windows') };

  const mirrored = new Map(); // library file -> 'mtime size' already on disk
  // A page of the same origin reads the databases, so this works after the app was closed, too.
  const withReader = async (fn) => {
    if (!win.isClosed()) return fn(win);
    const p = await context.newPage();
    try { await p.goto(url + '/away.html'); return await fn(p); } finally { await p.close(); }
  };
  const host = {
    /** Copies what changed in the library to the folder the desktop would use. */
    syncDisk: () => withReader(async (page) => {
      const { changed, all } = await page.evaluate(async ([name, known]) => {
        const db = await new Promise((resolve, reject) => { const r = indexedDB.open(name, 1); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
        const store = db.transaction('files').objectStore('files');
        const get = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
        const [keys, vals] = await Promise.all([get(store.getAllKeys()), get(store.getAll())]);
        db.close();
        const out = [];
        keys.forEach((k, i) => {
          const data = new Uint8Array(vals[i].data), stamp = `${vals[i].mtimeMs} ${data.length}`;
          if (known[k] === stamp) return;
          let bin = '';
          for (let j = 0; j < data.length; j += 0x8000) bin += String.fromCharCode(...data.subarray(j, j + 0x8000));
          out.push([k, stamp, btoa(bin)]);
        });
        return { changed: out, all: keys };
      }, [LIBRARY_DB, Object.fromEntries(mirrored)]);
      for (const [file, stamp, b64] of changed) {
        const target = inside(libDir, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, Buffer.from(b64, 'base64'));
        mirrored.set(file, stamp);
      }
      const keep = new Set(all);
      for (const file of [...mirrored.keys()]) if (!keep.has(file)) { mirrored.delete(file); fs.rmSync(path.join(libDir, file), { force: true }); }
    }),
    /** Puts a file into the library behind the app's back (another program, a sync client). */
    writeLibraryFile: (file, data) => withReader((page) => putFiles(page, LIBRARY_DB, [[file.split(path.sep).join('/'), data]])),
    clipboardWrite: (data) => ed(async (d) => {
      const map = {};
      for (const [k, v] of Object.entries(d)) map[k] = new Blob([k.startsWith('image/') ? Uint8Array.from(atob(v), (c) => c.charCodeAt(0)) : v], { type: k });
      await navigator.clipboard.write([new ClipboardItem(map)]);
    }, data),
    clipboardRead: () => ed(async () => {
      const [item] = await navigator.clipboard.read();
      const get = async (t) => (item && item.types.includes(t) ? item.getType(t) : null);
      const png = await get('image/png'), html = await get('text/html'), text = await get('text/plain');
      const bmp = png && await createImageBitmap(png);
      return { text: text ? await text.text() : '', html: html ? await html.text() : '', img: bmp ? { width: bmp.width, height: bmp.height } : { width: 0, height: 0 }, types: item ? item.types : [] };
    }),
    /** The files the next "open" dialog gives. */
    answerOpenDialog: async (files) => { win.once('filechooser', (chooser) => chooser.setFiles(files)); },
    /** Close the window like the user does, without waiting for a save first. */
    closeWindow: close,
  };
  return { app, win, ed, host };
}

module.exports = { launch };
