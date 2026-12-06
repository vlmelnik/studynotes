// Touch screens: two-finger pinch zoom and pan, the "Draw with finger"
// setting, a second finger cancelling a finger stroke, the pen undisturbed by
// fingers, and the top bar in a phone-sized window. Fingers come from CDP
// Input.dispatchTouchEvent, so the app sees real touch pointer events.
// usage: xvfb-run -a -s "-screen 0 1600x1000x24" node test/e2e/touch.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const { check, errors, finish } = require('./harness/report');
const { launch } = require('./harness/app');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-touch-'));
  const { app, win, ed } = await launch({ tmp, viewport: { width: 1200, height: 900 } });
  try {
    await ed(async () => { const r = await window.api.createNotebook('', { title: 'Touch', paper: 'lined', pageCount: 4 }); await window.__app.openNotebook(r); });
    await win.waitForFunction(() => window.__app.active && window.__app.active.viewer.layout.length);
    await win.waitForTimeout(600);

    const cdp = await win.context().newCDPSession(win);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    // fingers: [[x, y], ...] in window coordinates; their order is their id
    const touch = (type, fingers) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: fingers.map(([x, y], id) => ({ x, y, id, radiusX: 4, radiusY: 4, force: 1 })),
    });
    const lift = async () => { await touch('touchEnd', []); await win.waitForTimeout(50); };
    // Moves the fingers from `from` to `to` in `steps` touchMove events.
    async function slide(from, to, steps = 12) {
      for (let k = 1; k <= steps; k++) {
        await touch('touchMove', from.map(([x, y], i) => [x + (to[i][0] - x) * k / steps, y + (to[i][1] - y) * k / steps]));
      }
    }
    const view = () => ed(() => {
      const v = window.__app.active.viewer, s = v.scroller, r = s.getBoundingClientRect();
      return { zoom: v.zoom, sl: s.scrollLeft, st: s.scrollTop, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    });
    const contentAt = (x, y) => ed(([x, y]) => { const h = window.__app.active.viewer.hit(x, y); return h && { i: h.index, x: h.x, y: h.y }; }, [x, y]);
    const strokes = () => ed(() => { const e = window.__app.active; return e.pages.reduce((n, p) => n + e.pageData(p.id).strokes.length, 0); });
    const undoDepth = () => ed(() => window.__app.active.undoStack.length);

    // ---------- 1. pinch out zooms in around the midpoint ----------
    let v = await view();
    const mx = v.cx + 40, my = v.cy + 60;
    const before = await contentAt(mx, my);
    const z0 = v.zoom;
    await touch('touchStart', [[mx - 50, my]]);
    await touch('touchStart', [[mx - 50, my], [mx + 50, my]]);
    await slide([[mx - 50, my], [mx + 50, my]], [[mx - 125, my], [mx + 125, my]]);
    await lift();
    await win.waitForTimeout(300);
    v = await view();
    const after = await contentAt(mx, my);
    check('pinch out zooms in by the spread of the fingers', Math.abs(v.zoom / z0 - 2.5) < 0.05, `zoom ${z0.toFixed(3)} → ${v.zoom.toFixed(3)}`);
    const drift = before && after ? Math.hypot(after.x - before.x, after.y - before.y) * v.zoom : Infinity;
    check('the content under the fingers stays under the fingers', before && after && after.i === before.i && drift < 3, `drift ${drift.toFixed(2)} px ${JSON.stringify({ before, after })}`);
    const zoomLabel = await ed(() => window.__app.active.zoomLabel.textContent);
    check('the zoom level shown follows the pinch', zoomLabel === Math.round(v.zoom * 100) + '%', zoomLabel);

    // ---------- 2. two fingers moving together pan ----------
    v = await view();
    const f2 = [[v.cx - 60, v.cy + 100], [v.cx + 60, v.cy + 100]];
    await touch('touchStart', [f2[0]]);
    await touch('touchStart', f2);
    await slide(f2, f2.map(([x, y]) => [x - 40, y - 200]));
    await lift();
    const v2 = await view();
    check('two-finger pan scrolls with the fingers', Math.abs(v2.st - v.st - 200) <= 3 && Math.abs(v2.sl - v.sl - 40) <= 3, `scroll ${v.sl},${v.st} → ${v2.sl},${v2.st}`);
    check('two-finger pan keeps the zoom', Math.abs(v2.zoom / v.zoom - 1) < 0.01, `${v.zoom} → ${v2.zoom}`);

    // ---------- 3. "Draw with finger" off (default): a finger scrolls ----------
    await ed(() => window.__app.active.setTool('pen'));
    check('"Draw with finger" is off by default', !(await ed(() => window.__app.settings.fingerDraws)));
    let n0 = await strokes();
    v = await view();
    await touch('touchStart', [[v.cx, v.cy]]);
    await slide([[v.cx, v.cy]], [[v.cx + 30, v.cy - 150]]);
    await lift();
    const v3 = await view();
    check('finger drag with the pen tool does not draw', (await strokes()) === n0, `${await strokes()} strokes`);
    check('finger drag scrolls instead', Math.abs(v3.st - v.st - 150) <= 3, `scrollTop ${v.st} → ${v3.st}`);

    // ---------- 4. turned on in Settings → Pen & input: one finger draws ----------
    await ed(() => window.__app.showSettings('pen'));
    await win.locator('.modal label.check', { hasText: 'Draw with finger' }).click();
    check('Settings has "Draw with finger" and it turns on', await ed(() => window.__app.settings.fingerDraws === true));
    await win.keyboard.press('Escape');
    await win.waitForTimeout(200);
    v = await view();
    await touch('touchStart', [[v.cx - 100, v.cy]]);
    await slide([[v.cx - 100, v.cy]], [[v.cx + 60, v.cy + 40]]);
    await lift();
    const v4 = await view();
    check('with "Draw with finger" on, a finger draws', (await strokes()) === n0 + 1, `${await strokes()} strokes`);
    check('… and does not scroll', v4.st === v.st && v4.sl === v.sl);

    // ---------- 5. a second finger cancels the partial stroke and pinches ----------
    n0 = await strokes();
    const u0 = await undoDepth();
    v = await view();
    const a0 = [v.cx - 120, v.cy - 40], a1 = [v.cx + 20, v.cy - 10];
    await touch('touchStart', [a0]);
    await slide([a0], [a1]);
    const drawing = await ed(() => window.__app.active.tools.cur && window.__app.active.tools.cur.kind);
    const b0 = [v.cx + 140, v.cy + 60];
    await touch('touchStart', [a1, b0]);
    await slide([a1, b0], [[a1[0] - 40, a1[1] - 20], [b0[0] + 40, b0[1] + 20]], 8);
    await lift();
    await win.waitForTimeout(300);
    const v5 = await view();
    check('a finger was drawing before the second finger', drawing === 'stroke', String(drawing));
    check('a second finger drops the partial stroke', (await strokes()) === n0 && (await undoDepth()) === u0, `${await strokes()} strokes, undo ${await undoDepth()}`);
    check('… leaves no live ink behind', (await ed(() => document.querySelectorAll('.live-canvas').length)) === 0);
    check('… and pinches instead', v5.zoom > v.zoom * 1.1, `${v.zoom.toFixed(3)} → ${v5.zoom.toFixed(3)}`);

    // ---------- 6. fingers never disturb the pen ----------
    n0 = await strokes();
    v = await view();
    const pen = { pointerType: 'pen', button: 'left', clickCount: 1, force: 0.5 };
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: v.cx - 150, y: v.cy + 120, buttons: 1, ...pen });
    for (let k = 1; k <= 6; k++) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: v.cx - 150 + k * 15, y: v.cy + 120 + k * 3, buttons: 1, ...pen });
    const p0 = [v.cx + 100, v.cy - 100], p1 = [v.cx + 200, v.cy - 100];
    await touch('touchStart', [p0]);
    await touch('touchStart', [p0, p1]);
    await slide([p0, p1], [[p0[0] - 60, p0[1]], [p1[0] + 60, p1[1]]], 6);
    await lift();
    for (let k = 7; k <= 12; k++) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: v.cx - 150 + k * 15, y: v.cy + 120 + k * 3, buttons: 1, ...pen });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: v.cx + 30, y: v.cy + 156, buttons: 0, ...pen });
    const v6 = await view();
    check('fingers during a pen stroke neither zoom nor stop the pen', (await strokes()) === n0 + 1 && Math.abs(v6.zoom - v.zoom) < 1e-6, `${await strokes() - n0} new strokes, zoom ${v.zoom} → ${v6.zoom}`);

    // ---------- 7. a phone-sized window: the top bar stays inside it ----------
    check('safe-area insets are CSS variables on the app shell', await ed(() => getComputedStyle(document.documentElement).getPropertyValue('--safe-top').trim() !== '' && getComputedStyle(document.getElementById('app')).paddingTop === '0px'));
    await win.setViewportSize({ width: 480, height: 800 });
    await win.waitForTimeout(500);
    const narrow = await ed(() => {
      const tb = window.__app.active.topbar, more = window.__app.active.moreBtn;
      const r = tb.getBoundingClientRect();
      tb.scrollLeft = tb.scrollWidth;
      const m = more.getBoundingClientRect();
      return {
        mq: matchMedia('(max-width: 600px)').matches, w: innerWidth, left: r.left, right: r.right,
        scrolls: tb.scrollWidth <= tb.clientWidth + 1 || getComputedStyle(tb).overflowX === 'auto',
        more: m.width > 0 && m.left >= -1 && m.right <= innerWidth + 1,
      };
    });
    check('480 px: the small-screen breakpoint applies', narrow.mq, JSON.stringify(narrow));
    check('480 px: the top bar stays inside the window and scrolls sideways', narrow.left >= -1 && narrow.right <= narrow.w + 1 && narrow.scrolls, JSON.stringify(narrow));
    check('480 px: "More" can be reached', narrow.more, JSON.stringify(narrow));
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
