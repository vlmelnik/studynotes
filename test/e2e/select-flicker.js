// Selecting a picture: its frame and bar appear once – not on, off, on again.
// usage: node test/e2e/select-flicker.js (Linux: xvfb-run -a -s "-screen 0 1600x1000x24" ...)
const path = require('path');
const fs = require('fs');
const os = require('os');
const { check, finish, errors } = require('./harness/report');
const { launch } = require('./harness/app');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-flicker-'));
  const { app, win, ed } = await launch({ tmp });
  await win.waitForFunction(() => document.querySelector('.library'));
  await ed(async () => { const r = await window.api.createNotebook('', { title: 'Pics', paper: 'blank', pageCount: 1 }); await window.__app.openNotebook(r); });
  await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
  await ed(async () => {
    const e = window.__app.active;
    const c = document.createElement('canvas'); c.width = 200; c.height = 120;
    const g = c.getContext('2d'); g.fillStyle = '#2b9de9'; g.fillRect(0, 0, 200, 120);
    const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
    await e.placeImages([{ bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/png' }], { index: 0, x: 200, y: 260 });
  });
  await win.keyboard.press('Escape');
  await win.waitForTimeout(200);
  await win.keyboard.press('v');
  const [cx, cy] = await ed(() => {
    const e = window.__app.active;
    const it = e.pageData(e.pages[0].id).items[0];
    const r = e.viewer.pageClientRect(0), z = e.viewer.zoom, v = e.viewer.view(0);
    return [r.left + (it.x - v.ox + it.w / 2) * z, r.top + (it.y - v.oy + it.h / 2) * z];
  });

  // every change of the selection UI is written down: none, faded (bar held / hidden) or shown
  await ed(() => {
    const shown = () => {
      const bar = document.querySelector('.sel-toolbar'), box = document.querySelector('.sel-box');
      if (!bar || !box) return 'none';
      return bar.classList.contains('held') || bar.classList.contains('hidden') ? 'faded' : 'shown';
    };
    window.__selLog = [shown()];
    const note = () => { const s = shown(); if (s !== window.__selLog[window.__selLog.length - 1]) window.__selLog.push(s); };
    window.__selObs = new MutationObserver(note);
    window.__selObs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'] });
    // (also between mutations: a frame in which it is hidden counts)
    const tick = () => { note(); if (window.__selObs) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  // a click as a hand makes it: the button is down for a moment
  await win.mouse.move(cx, cy); await win.mouse.down(); await win.waitForTimeout(150); await win.mouse.up();
  await win.waitForTimeout(600);
  const log = await ed(() => { window.__selObs.disconnect(); window.__selObs = null; return window.__selLog; });
  check('a click on a picture selects it', log[log.length - 1] === 'shown', JSON.stringify(log));
  check('the frame and the bar appear once (no on-off-on)', JSON.stringify(log) === '["none","shown"]', JSON.stringify(log));

  // dragging still hides the bar while it moves
  await win.mouse.move(cx, cy); await win.mouse.down(); await win.mouse.move(cx + 40, cy + 30, { steps: 6 });
  const heldWhileMoving = await ed(() => document.querySelector('.sel-toolbar').classList.contains('held'));
  await win.mouse.up();
  await win.waitForTimeout(200);
  const backAfter = await ed(() => !document.querySelector('.sel-toolbar').classList.contains('held'));
  check('while a picture is dragged the bar fades, after it is back', heldWhileMoving && backAfter, JSON.stringify({ heldWhileMoving, backAfter }));

  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
