'use strict';
// Study session: StudyNotes steps aside, a small bar stays on top of every
// app, and the user collects material from the whole screen – selected or
// copied text and pictures, Ctrl + drag (a region), Alt + click (a window),
// Alt+S (the whole screen) and spoken notes. The study shortcut pauses it (what was
// collected goes into the notebook's chat) and goes on with the same session;
// Finish hands everything to the main window to file it into the notebook.
const electron = require('electron');
const { BrowserWindow, globalShortcut, desktopCapturer, screen, nativeImage } = electron;
const { binding } = require('../shared/shortcuts');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const { newSession, addItem, removeItem, summary } = require('../shared/capture-session');

function within(promise, deadline) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, deadline - performance.now()));
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function firstImage(reads) {
  return Promise.any(reads.map(async (read) => {
    const image = await read;
    if (!image) throw new Error('No clipboard image');
    return image;
  })).catch(() => null);
}

// the clipboard (tests: a JSON file { text, image } – reading the X clipboard of a
// virtual display can block). Electron 44+ only has the async ClipboardItem API.
const fakeClip = process.env.STUDYNOTES_STUDY_FAKE_CLIPBOARD;
const clip = fakeClip ? {
  read() { try { return JSON.parse(fs.readFileSync(fakeClip, 'utf8')); } catch { return {}; } },
  async readText() { return this.read().text || ''; },
  async readImage() { const f = this.read().image; return { image: f ? nativeImage.createFromPath(f) : null }; },
} : {
  // never fatal: a session must go on even when the clipboard cannot be read
  async readText() { try { return String(await electron.clipboard.readText() || ''); } catch { return ''; } },
  async readImage(deadline) {
    try {
      const items = await within(electron.clipboard.read(), deadline);
      if (!items?.length) return { unresolved: true };
      const types = items.flatMap((item) => item.types).join(',');
      // On Windows Electron exposes both native PNG and CF_DIB as image/png.
      const formats = items.flatMap((item) => item.types.filter((type) => /^image\//.test(type)).map((type) => ({ item, type })));
      let unresolved = formats.length > 0, finished = false, nativeCandidate;
      const native = firstImage(formats.map(async ({ item, type }) => {
        try {
          const blob = await item.getType(type);
          if (finished || performance.now() >= deadline) return null;
          const bytes = await blob.arrayBuffer();
          if (finished || performance.now() >= deadline) return null;
          const image = nativeImage.createFromBuffer(Buffer.from(bytes));
          if (!image.isEmpty()) return nativeCandidate ||= image;
        } catch { /* another representation may still be readable */ }
        return null;
      }));
      const htmlItems = items.filter((item) => item.types.includes('text/html'));
      const html = async () => {
        if (!htmlItems.length) return null;
        // Give native a head start, then open the HTML path while native is still in flight.
        const now = performance.now();
        if (await within(native, now + Math.min(900, (deadline - now) / 3))) return null;
        for (const item of htmlItems) {
          if (finished || performance.now() >= deadline) break;
          try {
            const blob = await item.getType('text/html');
            if (finished || performance.now() >= deadline) break;
            const content = await blob.text();
            if (finished || performance.now() >= deadline) break;
            const src = /<img\b[^>]*?\s+src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>\x60]+))/i.exec(content);
            if (src) {
              unresolved = true;
              const image = await fetchImage((src[1] || src[2] || src[3]).replace(/&amp;/g, '&'));
              if (!finished && performance.now() < deadline && image && !image.isEmpty()) return image;
            }
          } catch { unresolved = true; }
        }
        return null;
      };
      const result = await within(firstImage([native, html()]).then((image) => ({ image })), deadline);
      finished = true;
      if (result?.image) return { image: nativeCandidate || result.image };
      return { unresolved: !result || unresolved, types };
    } catch { return { unresolved: true }; }
  },
};

const imgCache = new Map();
async function fetchImage(src) {
  if (imgCache.has(src)) return imgCache.get(src);
  let img = null;
  try {
    if (/^data:image\//.test(src)) img = nativeImage.createFromDataURL(src);
    else if (/^https?:/.test(src)) { const r = await electron.net.fetch(src); if (r.ok) img = nativeImage.createFromBuffer(Buffer.from(await r.arrayBuffer())); }
  } catch { img = null; }
  if (img && !img.isEmpty()) imgCache.set(src, img);
  return img;
}

// ---------- gestures all over Windows (scripts/study-hook.ps1) ----------
const { spawn } = require('child_process');
const HOOK = path.join(__dirname, 'scripts', 'study-hook.ps1');
function startHook(onLine, env = {}) {
  if (process.platform !== 'win32') return null;
  // The script may be inside app.asar and is too large for a Windows command line.
  const source = fs.readFileSync(HOOK).toString('base64');
  const command = 'Invoke-Expression ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine())))';
  const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], { windowsHide: true, env: { ...process.env, ...env } });
  let buf = '';
  ps.stdout.setEncoding('utf8');
  ps.stdout.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0;) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) onLine(line); } });
  ps.stderr.on('data', () => {});
  ps.on('error', () => {});
  ps.stdin.on('error', () => {});
  ps.say = (l) => { try { ps.stdin.write(l + '\n'); } catch { /* gone */ } };
  ps.say(source);
  return ps;
}

// only while a session runs (not paused); main.js owns the study shortcut
const KEYS = { page: 'Alt+S' };

class Study {
  /** opts: { main: () => BrowserWindow, dir, settings: () => object, test } */
  constructor(opts) { this.o = opts; this.s = null; this.bar = null; this.n = 0; this.paused = false; this.sent = 0; }

  get active() { return !!this.s && !this.paused; }

  /** Start, pause, or resume a study session. */
  async toggle(opts = {}) {
    if (this.active) return this.pause();
    if (this.s) return this.resume();
    if (!opts.rel) return null;
    return this.start(opts);
  }

  webPrefs() { return { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }; }

  async start({ topic = '', prompt = '', rel = '' } = {}) {
    if (this.s) return this.paused ? this.resume() : this.state();
    const id = 's' + Date.now().toString(36);
    this.s = { ...newSession({ id, topic, prompt, startedAt: Date.now() }), rel };
    this.sent = 0;
    this.folder = path.join(this.o.dir, id);
    await fsp.mkdir(this.folder, { recursive: true });
    await fsp.writeFile(path.join(this.o.dir, 'hook.log'), '').catch(() => {}); // only the last session
    const d = screen.getPrimaryDisplay().workArea;
    const w = 300, h = 44;
    this.bar = new BrowserWindow({ x: Math.round(d.x + (d.width - w) / 2), y: d.y + 8, width: w, height: h, frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: true, show: false, transparent: true, hasShadow: false, title: 'StudyNotes – study session', webPreferences: this.webPrefs() });
    this.bar.setAlwaysOnTop(true, 'screen-saver');
    this.bar.setContentProtection(true); // never in its own screenshots
    this.bar.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.bar.webContents.on('will-navigate', (e) => e.preventDefault());
    this.bar.loadURL('sn://app/index.html#sub=study');
    this.bar.on('closed', () => { this.bar = null; });
    this.paused = true;
    return this.resume();
  }

  /** Goes on: the bar comes back, collecting starts again (the same session). */
  async resume() {
    if (!this.s) return null;
    this.paused = false;
    // what is on the clipboard now is not part of the session
    const { text, image } = await this.clipboardSnapshot();
    this.lastText = text;
    this.lastImage = this.imageKey(image);
    clearInterval(this.watch);
    this.watch = null;
    // Windows: the hook says when the clipboard changes; elsewhere it is looked at twice a second
    if (this.o.test || process.platform !== 'win32') this.watch = setInterval(() => this.checkClipboard().catch(() => {}), 500);
    // (not in tests: on a virtual X display registering can block)
    if (!this.o.test) for (const [kind, key] of Object.entries(KEYS)) { try { globalShortcut.register(key, () => this.capture(kind)); } catch { /* taken by another app */ } }
    // drag to select / double-click: collected; Ctrl + drag: a region; Alt + click: a window
    if (!this.o.test) {
      if (!this.hook || this.hook.exitCode != null) {
        this.hookReady = false;
        // what the hook says goes to study/hook.log (to see on a real PC why something was not collected)
        const log = (s) => fsp.appendFile(path.join(this.o.dir, 'hook.log'), `${new Date().toISOString()} ${s}\n`).catch(() => {});
        this.hook = (this.o.startHook || startHook)((line) => { if (!/^snip-move/.test(line)) log(line); this.gesture(line); });
        if (this.hook) {
          this.hook.stderr.on('data', (d) => log('error ' + String(d).slice(0, 500)));
          // the hook ended during a session: collect by looking at the clipboard instead
          const ps = this.hook;
          ps.on('exit', (code, signal) => { log('exit ' + (code ?? signal)); if (ps === this.hook && this.active && !this.watch) this.watch = setInterval(() => this.checkClipboard().catch(() => {}), 1000); });
        }
        // no hook (PowerShell blocked): look at the clipboard twice a second instead
        clearTimeout(this.noHook);
        this.noHook = setTimeout(() => { if (!this.hookReady && this.active && !this.watch) this.watch = setInterval(() => this.checkClipboard().catch(() => {}), 500); }, 8000);
      } else this.hook.say('on');
    }
    if (this.hook) this.veil(); // ready for the first Ctrl + drag (only with the gesture hook)
    const bar = this.bar;
    if (bar && !bar.isDestroyed()) { if (bar.webContents.isLoading()) bar.once('ready-to-show', () => { if (!this.paused) bar.showInactive(); }); else bar.showInactive(); }
    this.push();
    const main = this.o.main();
    if (main && !this.o.test && main.isFocused()) main.minimize();
    return this.state();
  }

  /** While paused, new material waits in the notebook's chat. */
  pause() {
    if (!this.active) return this.state();
    this.paused = true;
    this.quiet();
    if (this.bar && !this.bar.isDestroyed()) this.bar.hide();
    const fresh = this.s.items.slice(this.sent);
    this.sent = this.s.items.length;
    const main = this.o.main();
    if (main && !main.isDestroyed()) main.webContents.send('study:paused', { ...this.state(), rel: this.s.rel, fresh, folder: this.s.id });
    return this.state();
  }

  // collecting stops (pause and finish)
  quiet() {
    clearTimeout(this.noHook);
    clearInterval(this.watch);
    this.watch = null;
    if (this.hook) this.hook.say('off');
    this.endLive();
    if (!this.o.test) for (const key of Object.values(KEYS)) { try { globalShortcut.unregister(key); } catch { /* not ours */ } }
  }

  state() {
    if (!this.s) return null;
    const settings = this.o.settings?.() || {};
    return { id: this.s.id, topic: this.s.topic, prompt: this.s.prompt, items: this.s.items, summary: summary(this.s, Date.now()), keys: KEYS, toggleKey: binding(settings.keys, 'study'), paused: this.paused, startedAt: this.s.startedAt, speech: settings.speech || {} };
  }

  push() { if (this.bar && !this.bar.isDestroyed()) this.bar.webContents.send('study:state', this.state()); }

  imageKey(img) { if (!img || img.isEmpty()) return ''; const s = img.getSize(); return `${s.width}x${s.height}:${crypto.createHash('sha1').update(img.toBitmap()).digest('hex')}`; }

  async keepImage(img) {
    const png = img.toPNG();
    const hash = crypto.createHash('sha1').update(png).digest('hex').slice(0, 20);
    const file = path.join(this.folder, hash + '.png');
    if (!fs.existsSync(file)) await fsp.writeFile(file, png);
    const { width, height } = img.getSize();
    return { hash, width, height };
  }

  async add(item) {
    if (!this.s) return;
    this.s = { ...addItem(this.s, { id: 'c' + (++this.n), at: Date.now(), ...item }), rel: this.s.rel };
    this.push();
  }

  get clip() { return this.o.clip || clip; }

  // a read that never ends (a browser's picture that does not load) must not stop collecting
  async clipboardSnapshot() {
    const deadline = performance.now() + (this.o.readTimeout || 5000);
    const [text, result] = await Promise.all([
      within(this.clip.readText(), deadline), within(this.clip.readImage(deadline), deadline),
    ]);
    return { text: text || '', ...(result || { unresolved: true }) };
  }

  /** Reads the clipboard. Returns true if a notification may have arrived before its data. */
  async checkClipboard() {
    if (!this.active) return false;
    if (this.checking) { this.again = true; return false; }
    this.checking = true;
    let retry = false;
    try { do { this.again = false; retry = await this.readClipboard(); } while (this.again && this.active); } finally { this.checking = false; }
    return retry;
  }

  async readClipboard() {
    const { text, image, unresolved, types } = await this.clipboardSnapshot();
    if (text && text !== this.lastText) { this.lastText = text; await this.add({ kind: 'text', text: text.slice(0, 20000) }); }
    const key = this.imageKey(image);
    if (key && key !== this.lastImage) { this.lastImage = key; await this.add({ kind: 'region', image: await this.keepImage(image) }); }
    if (!key && (!text || unresolved) && types && types !== this.lastTypes && this.folder) {
      this.lastTypes = types;
      fsp.appendFile(path.join(this.o.dir, 'clipboard.log'), `${new Date().toISOString()} ${types}\n`).catch(() => {});
    }
    return unresolved || (!text && !key);
  }

  // the screen under the mouse as a picture (test: a fixed picture)
  async screenShot(at) {
    const d = screen.getDisplayNearestPoint(at || screen.getCursorScreenPoint());
    if (process.env.STUDYNOTES_STUDY_FAKE_SCREEN) return { img: nativeImage.createFromPath(process.env.STUDYNOTES_STUDY_FAKE_SCREEN), d };
    const size = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const src = sources.find((x) => String(x.display_id) === String(d.id)) || sources[0];
    if (!src) throw new Error('The screen could not be captured.');
    return { img: src.thumbnail, d };
  }

  async capture(kind) {
    if (!this.s) return;
    try {
      // (the bar is not in screenshots: content protection; on systems without it, it steps aside)
      const hide = this.bar && !this.bar.isDestroyed() && process.platform !== 'win32';
      if (hide) { this.bar.hide(); await new Promise((r) => setTimeout(r, 120)); }
      const { img, d } = await this.screenShot();
      if (hide && !this.paused) this.bar.showInactive();
      if (kind === 'page') { await this.add({ kind: 'page', image: await this.keepImage(img) }); return; }
      // region: the screenshot full-screen, the user draws a rectangle
      const rect = await this.snip(img, d);
      if (rect) await this.addRegion(img, d, rect);
    } catch (err) {
      if (this.bar && !this.bar.isDestroyed()) { this.bar.showInactive(); this.bar.webContents.send('study:error', String(err.message || err)); }
    }
  }

  snip(img, d) {
    return new Promise((resolve) => {
      const w = new BrowserWindow({ ...d.bounds, frame: false, alwaysOnTop: true, skipTaskbar: true, fullscreenable: false, resizable: false, movable: false, show: false, backgroundColor: '#000000', webPreferences: this.webPrefs() });
      w.setAlwaysOnTop(true, 'screen-saver');
      w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      w.webContents.on('will-navigate', (e) => e.preventDefault());
      this.snipDone = (rect) => { this.snipDone = null; if (!w.isDestroyed()) w.close(); resolve(rect); };
      w.on('closed', () => { if (this.snipDone) this.snipDone(null); });
      w.loadURL('sn://app/index.html#sub=snip');
      w.webContents.once('did-finish-load', () => { w.webContents.send('snip:image', img.toDataURL()); });
      w.once('ready-to-show', () => { if (this.o.test) w.showInactive(); else { w.show(); w.focus(); } });
      this.snipWin = w;
    });
  }

  // a line from the hook: snip-start / snip-move / snip-end x y, window x y w h (physical pixels)
  gesture(line) {
    // the hook is there (again): no need to look at the clipboard on our own
    if (line === 'ready') { this.hookReady = true; if (!this.o.test && process.platform === 'win32') { clearInterval(this.watch); this.watch = null; } return; }
    if (!this.active) return;
    const [what, xs, ys, ws, hs] = line.split(' ');
    if (what === 'clip') {
      // The owner may still be rendering the image even when new text is readable.
      const id = this.s.id;
      const read = (left) => {
        if (!this.active || this.s.id !== id) return;
        this.checkClipboard().then((retry) => {
          if (retry && left) setTimeout(() => read(left - 1), this.o.retryDelay || 250);
        }).catch(() => {});
      };
      setTimeout(() => read(2), 60);
      return;
    }
    if (what === 'window' || what === 'image') return this.takeRect({ x: Number(xs), y: Number(ys), width: Number(ws), height: Number(hs) }, what === 'image' ? 'region' : 'window').catch((err) => this.error(err));
    if (!/^snip-/.test(what)) return;
    let pt = { x: Number(xs), y: Number(ys) };
    try { if (screen.screenToDipPoint) pt = screen.screenToDipPoint(pt); } catch { /* not Windows */ }
    if (what === 'snip-start') this.liveStart(pt);
    else if (what === 'snip-move') this.liveMove(pt);
    else this.liveEnd(pt);
  }

  // the dark veil for Ctrl + drag: made once, ready before the first drag (shown at once, never in screenshots)
  veil(d = screen.getPrimaryDisplay()) {
    let w = this.veilWin;
    if (!w || w.isDestroyed()) {
      w = this.veilWin = new BrowserWindow({ ...d.bounds, frame: false, transparent: true, focusable: false, skipTaskbar: true, resizable: false, movable: false, hasShadow: false, show: false, alwaysOnTop: true, enableLargerThanScreen: true, webPreferences: this.webPrefs() });
      w.setAlwaysOnTop(true, 'screen-saver');
      w.setIgnoreMouseEvents(true);
      w.setContentProtection(true);
      w.webContents.once('did-finish-load', () => {
        this.veilReady = true;
        if (this.live) this.showVeil(w, this.live);
      });
      this.veilReady = false;
      w.loadURL('sn://app/index.html#sub=sniplive').catch((err) => this.error(err));
    }
    const b = w.getBounds();
    if (b.x !== d.bounds.x || b.y !== d.bounds.y || b.width !== d.bounds.width || b.height !== d.bounds.height) w.setBounds(d.bounds);
    return w;
  }

  liveStart(pt) {
    if (!this.active) return;
    const d = screen.getDisplayNearestPoint(pt);
    this.live = { d, a: pt };
    const w = this.veil(d);
    if (this.veilReady) this.showVeil(w, this.live);
  }

  showVeil(w, live) {
    w.webContents.send('snip:rect', live.rect || null);
    w.showInactive();
  }

  liveMove(pt) {
    const live = this.live;
    if (!live) return;
    live.rect = this.liveRect(live, pt);
    if (this.veilReady && !this.veilWin.isDestroyed()) this.veilWin.webContents.send('snip:rect', live.rect);
  }

  liveRect({ d: { bounds: b }, a }, pt) {
    const clamp = (value, min, size) => Math.min(size, Math.max(0, value - min));
    const ax = clamp(a.x, b.x, b.width), ay = clamp(a.y, b.y, b.height);
    const bx = clamp(pt.x, b.x, b.width), by = clamp(pt.y, b.y, b.height);
    return { x: Math.min(ax, bx), y: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) };
  }

  endLive() {
    this.live = null;
    if (this.veilWin && !this.veilWin.isDestroyed()) this.veilWin.hide();
  }

  async liveEnd(pt) {
    const live = this.live;
    if (!live) return;
    this.endLive();
    const rect = this.liveRect(live, pt);
    if (rect.width < 6 || rect.height < 6) return;
    try {
      // taken after the drag: the veil and the bar are left out of the picture
      const shot = await this.screenShot({ x: live.a.x, y: live.a.y });
      await this.addRegion(shot.img, shot.d, rect);
    } catch (err) { this.error(err); }
  }

  // Alt + click: the window's rectangle on screen (physical pixels)
  async takeRect(px, kind = 'window') {
    let r = px;
    try { if (screen.screenToDipRect) r = screen.screenToDipRect(null, px); } catch { /* not Windows */ }
    const shot = await this.screenShot({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
    const b = shot.d.bounds;
    const x = Math.max(b.x, r.x), y = Math.max(b.y, r.y);
    const rect = { x: x - b.x, y: y - b.y, width: Math.min(b.x + b.width, r.x + r.width) - x, height: Math.min(b.y + b.height, r.y + r.height) - y };
    if (rect.width < 6 || rect.height < 6) return;
    await this.addRegion(shot.img, shot.d, rect, kind);
  }

  error(err) { if (this.bar && !this.bar.isDestroyed()) this.bar.webContents.send('study:error', String((err && err.message) || err)); }

  async addRegion(img, d, rect, kind = 'region') {
    const size = img.getSize();
    const kx = size.width / d.bounds.width, ky = size.height / d.bounds.height;
    const x = Math.round(rect.x * kx), y = Math.round(rect.y * ky);
    const width = Math.max(1, Math.round((rect.x + rect.width) * kx) - x);
    const height = Math.max(1, Math.round((rect.y + rect.height) * ky) - y);
    const crop = img.crop({ x, y, width, height });
    await this.add({ kind, image: await this.keepImage(crop) });
  }

  async note(text) { if (String(text || '').trim()) await this.add({ kind: 'note', text: String(text).trim() }); }

  remove(id) { if (this.s) { this.s = { ...removeItem(this.s, id), rel: this.s.rel }; this.push(); } }

  image(hash) {
    const dir = (this.s && this.folder) || this.lastFolder;
    if (!/^[0-9a-f]{20}$/.test(String(hash)) || !dir) throw new Error('No such picture');
    return fsp.readFile(path.join(dir, hash + '.png'));
  }

  /** Ends the session: the bar goes, the main window comes back with the material. */
  finish(cancel = false) {
    if (!this.s) return null;
    this.quiet();
    if (this.hook) { try { this.hook.kill(); } catch { /* gone */ } this.hook = null; }
    if (this.veilWin && !this.veilWin.isDestroyed()) this.veilWin.close();
    this.veilWin = null;
    this.paused = false;
    const st = this.state();
    st.rel = this.s.rel;
    this.lastFolder = this.folder;
    this.s = null;
    if (this.bar && !this.bar.isDestroyed()) this.bar.close();
    const main = this.o.main();
    if (main) { if (main.isMinimized()) main.restore(); main.show(); main.focus(); if (!cancel) main.webContents.send('study:done', st); }
    return st;
  }
}

module.exports = { Study, KEYS, startHook };
