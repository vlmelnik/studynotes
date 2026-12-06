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
    // Fingers are [x, y, id] in window coordinates. CDP touchEnd lists the
    // contacts to release, or releases all contacts when the list is empty.
    const touch = (type, fingers) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: fingers.map(([x, y, id], i) => ({ x, y, id: id ?? i, radiusX: 4, radiusY: 4, force: 1 })),
    });
    const lift = async () => { await touch('touchEnd', []); await win.waitForTimeout(50); };
    // Moves the fingers from `from` to `to` in `steps` touchMove events.
    async function slide(from, to, steps = 12) {
      for (let k = 1; k <= steps; k++) {
        await touch('touchMove', from.map(([x, y, id], i) => [x + (to[i][0] - x) * k / steps, y + (to[i][1] - y) * k / steps, id]));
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

    // ---------- 2b. lifting one finger during a pinch ends it cleanly ----------
    v = await view();
    let n0 = await strokes();
    const l0 = [v.cx - 100, v.cy, 21], l1 = [v.cx + 100, v.cy, 22];
    const l0m = [v.cx - 70, v.cy, 21], l1m = [v.cx + 70, v.cy, 22];
    await touch('touchStart', [l0]);
    await touch('touchStart', [l0, l1]);
    await slide([l0, l1], [l0m, l1m], 6);
    await win.waitForFunction((zoom) => Math.abs(window.__app.active.viewer.zoom - zoom) < 0.01, v.zoom * 0.7);
    const vMid = await view();
    await ed(() => {
      document.addEventListener('touchend', (e) => {
        window.partialLift = {
          ended: Array.from(e.changedTouches, (t) => t.clientX),
          down: Array.from(e.touches, (t) => t.clientX),
        };
      }, { once: true });
    });
    await touch('touchEnd', [l1m]);
    await win.waitForTimeout(50);
    const pinchAfterLift = await ed(() => window.__app.active.tools.pinch);
    const contacts = await ed(() => window.partialLift);
    await slide([l0m], [[l0m[0] + 60, l0m[1] + 60]], 6);
    await lift();
    const vAfterLift = await view();
    check('lifting one finger ends the pinch', pinchAfterLift === null && vMid.zoom < v.zoom * 0.9, `zoom ${v.zoom.toFixed(3)} → ${vMid.zoom.toFixed(3)}`);
    check('the intended finger lifts and the other stays down',
      contacts?.ended.length === 1 && contacts?.down.length === 1 &&
      Math.abs(contacts.ended[0] - l1m[0]) < 2 && Math.abs(contacts.down[0] - l0m[0]) < 2, JSON.stringify(contacts));
    check('moving the remaining finger does not zoom, scroll, or draw',
      Math.abs(vAfterLift.zoom - vMid.zoom) < 1e-6 && vAfterLift.sl === vMid.sl && vAfterLift.st === vMid.st && (await strokes()) === n0,
      `zoom ${vMid.zoom} → ${vAfterLift.zoom}, scroll ${vMid.sl},${vMid.st} → ${vAfterLift.sl},${vAfterLift.st}`);

    // ---------- 3. "Draw with finger" off (default): a finger scrolls with drawing tools, taps buttons, and drives Select/Lasso ----------
    await ed(() => window.__app.active.setTool('pen'));
    check('"Draw with finger" is off by default', await ed(() => window.__app.settings.fingerDraws === false));
    n0 = await strokes();
    v = await view();
    await touch('touchStart', [[v.cx, v.cy]]);
    await slide([[v.cx, v.cy]], [[v.cx + 30, v.cy - 150]]);
    await lift();
    const v3 = await view();
    check('finger drag with the pen tool does not draw', (await strokes()) === n0, `${await strokes()} strokes`);
    check('finger drag scrolls instead', Math.abs(v3.st - v.st - 150) <= 3, `scrollTop ${v.st} → ${v3.st}`);

    await ed(() => window.__app.active.setTool('laser'));
    v = await view();
    await touch('touchStart', [[v.cx, v.cy]]);
    await slide([[v.cx, v.cy]], [[v.cx, v.cy - 100]]);
    const laserWhilePanning = await ed(() => window.__app.active.tools.laser.active);
    await lift();
    check('finger drag with the laser pans when Draw with finger is off',
      !laserWhilePanning && Math.abs((await view()).st - v.st - 100) <= 3);

    // finger tap on .page-end-btn reaches its click handler
    const endBefore = await ed(() => window.__app.active.pages.length);
    const addPage = win.locator('.page-end-btn');
    await addPage.scrollIntoViewIfNeeded();
    const buttonCenter = async () => {
      const b = await addPage.boundingBox();
      return [b.x + b.width / 2, b.y + b.height / 2];
    };
    const [x, y] = await buttonCenter();
    await win.waitForFunction(([x, y]) => document.elementFromPoint(x, y)?.closest('.page-end-btn'), [x, y]);
    await ed(() => {
      const btn = document.querySelector('.page-end-btn');
      window.addPageEvents = [];
      const scroller = btn.closest('.viewer');
      for (const type of ['pointerdown', 'pointerup', 'click']) {
        scroller.addEventListener(type, (e) => {
          window.addPageEvents.push({ type, pointer: e.pointerType, target: e.target.tagName, button: btn.contains(e.target),
            primary: e.isPrimary, prevented: e.defaultPrevented });
        }, { once: true });
      }
    });
    // Let Chromium synthesize the full tap, including the button's activation.
    await cdp.send('Input.synthesizeTapGesture', { x, y, gestureSourceType: 'touch' });
    await win.waitForFunction((count) => window.__app.active.pages.length > count, endBefore, { timeout: 1000 }).catch(() => {});
    const endAfter = await ed(() => window.__app.active.pages.length);
    const addPageEvents = await ed(() => window.addPageEvents);
    check('finger tap on .page-end-btn adds a page', endAfter === endBefore + 1 &&
      addPageEvents.some((e) => e.type === 'pointerdown' && e.button && e.pointer === 'touch'),
      `pages ${endBefore} → ${endAfter}, events ${JSON.stringify(addPageEvents)}`);

    await addPage.scrollIntoViewIfNeeded();
    const first = await buttonCenter();
    const second = [first[0] + 80, first[1] - 80];
    const controlZoom = (await view()).zoom;
    await touch('touchStart', [first]);
    await slide([first], [[first[0], first[1] - 1]], 1);
    first[1] -= 1;
    await touch('touchStart', [first, second]);
    await slide([first, second], [[first[0] - 50, first[1]], [second[0] + 50, second[1]]]);
    await lift();
    check('a pinch beginning on the Add Page control survives capture transfer',
      (await view()).zoom > controlZoom * 1.15 && (await ed(() => window.__app.active.pages.length)) === endAfter);

    // Select and Lasso still work with a finger when "Draw with finger" is off
    const pen = { pointerType: 'pen', button: 'left', clickCount: 1, force: 0.5 };
    await ed(() => {
      const e = window.__app.active;
      e.viewer.setZoom(1.5);
      e.viewer.scrollToPage(0, 200);
      e.setTool('pen');
    });
    await win.waitForTimeout(200);
    v = await view();
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: v.cx - 40, y: v.cy, buttons: 1, ...pen });
    for (let k = 1; k <= 8; k++) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: v.cx - 40 + k * 10, y: v.cy, buttons: 1, ...pen });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: v.cx + 40, y: v.cy, buttons: 0, ...pen });
    await ed(() => window.__app.active.setTool('select'));
    const vs = await view();
    await touch('touchStart', [[vs.cx - 60, vs.cy - 30]]);
    await slide([[vs.cx - 60, vs.cy - 30]], [[vs.cx + 60, vs.cy + 30]], 8);
    await lift();
    const selCount = await ed(() => (window.__app.active.tools.sel ? window.__app.active.tools.sel.strokeIds.size : 0));
    const vs2 = await view();
    check('with "Draw with finger" off, Select works with a finger', selCount === 1 && vs2.st === vs.st && vs2.sl === vs.sl, `selected ${selCount}, scroll ${vs.st} → ${vs2.st}`);
    await ed(() => { window.__app.active.tools.clearSelection(); window.__app.active.setTool('lasso'); });
    const vl = await view();
    const loop = [
      [vl.cx - 70, vl.cy - 40],
      [vl.cx + 70, vl.cy - 40],
      [vl.cx + 70, vl.cy + 40],
      [vl.cx - 70, vl.cy + 40],
      [vl.cx - 70, vl.cy - 40],
    ];
    await touch('touchStart', [loop[0]]);
    for (let i = 0; i < loop.length - 1; i++) await slide([loop[i]], [loop[i + 1]], 5);
    await lift();
    const lassoCount = await ed(() => (window.__app.active.tools.sel ? window.__app.active.tools.sel.strokeIds.size : 0));
    const vl2 = await view();
    check('with "Draw with finger" off, Lasso works with a finger', lassoCount === 1 && vl2.st === vl.st && vl2.sl === vl.sl, `selected ${lassoCount}, scroll ${vl.st} → ${vl2.st}`);
    await ed(() => { window.__app.active.tools.clearSelection(); window.__app.active.setTool('pen'); });

    // ---------- 4. turned on in Settings → Pen & input: one finger draws ----------
    await ed(() => window.__app.showSettings('pen'));
    await win.locator('.modal label.check', { hasText: 'Draw with finger' }).click();
    check('Settings has "Draw with finger" and it turns on', await ed(() => window.__app.settings.fingerDraws === true));
    await win.keyboard.press('Escape');
    await win.waitForTimeout(200);
    n0 = await strokes();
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

    // ---------- 5b. second-finger cancel on the eraser restores page and undo stack ----------
    await ed(() => {
      const e = window.__app.active;
      e.viewer.setZoom(1.5);
      e.viewer.scrollToPage(0, 260);
      e.setTool('pen');
    });
    await win.waitForTimeout(150);
    v = await view();
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: v.cx - 60, y: v.cy, buttons: 1, ...pen });
    for (let k = 1; k <= 8; k++) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: v.cx - 60 + k * 15, y: v.cy, buttons: 1, ...pen });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: v.cx + 60, y: v.cy, buttons: 0, ...pen });
    await ed(() => window.__app.active.setTool('eraser'));
    const page0Id = await ed(() => window.__app.active.pages[0].id);
    const pageBefore = await ed((id) => JSON.stringify(window.__app.active.pageData(id).strokes), page0Id);
    const uBeforeErase = await undoDepth();
    const ve = await view();
    const ea0 = [ve.cx, ve.cy - 40], ea1 = [ve.cx, ve.cy + 40];
    await touch('touchStart', [ea0]);
    await slide([ea0], [ea1], 8);
    const erasedMid = await ed(() => {
      const e = window.__app.active;
      const c = e.tools.cur;
      return c?.kind === 'erase' && e.displayPageData(c.pageId).strokes !== e.pageData(c.pageId).strokes;
    });
    await ed((id) => {
      const e = window.__app.active;
      const data = e.pageData(id);
      e.setPageData(id, { ...data, texts: data.texts.concat({ id: 'ocr-result', x: 20, y: 20, w: 100, fs: 12, text: 'Recognized text' }) });
    }, page0Id);
    const eb0 = [ve.cx + 120, ve.cy + 40];
    await touch('touchStart', [ea1, eb0]);
    await slide([ea1, eb0], [[ea1[0] - 40, ea1[1]], [eb0[0] + 40, eb0[1]]], 6);
    await lift();
    await win.waitForTimeout(200);
    const pageAfter = await ed((id) => {
      const data = window.__app.active.pageData(id);
      return { ink: JSON.stringify(data.strokes), ocr: data.texts.find((t) => t.id === 'ocr-result')?.text };
    }, page0Id);
    const ve2 = await view();
    check('cancelling finger erase keeps the original ink, a concurrent OCR edit, and undo depth',
      erasedMid && pageAfter.ink === pageBefore && pageAfter.ocr === 'Recognized text' &&
      (await undoDepth()) === uBeforeErase && ve2.zoom > ve.zoom * 1.1,
      `erasedMid=${erasedMid}, sameInk=${pageAfter.ink === pageBefore}, ocr=${pageAfter.ocr}, zoom ${ve.zoom.toFixed(3)} → ${ve2.zoom.toFixed(3)}`);
    await ed(() => window.__app.active.setTool('pen'));

    // ---------- 6. fingers never disturb the pen ----------
    n0 = await strokes();
    v = await view();
    const penEndScreen = [v.cx + 30, v.cy + 156];
    const releaseAt = await contentAt(penEndScreen[0], penEndScreen[1]);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: v.cx - 150, y: v.cy + 120, buttons: 1, ...pen });
    for (let k = 1; k <= 6; k++) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: v.cx - 150 + k * 15, y: v.cy + 120 + k * 3, buttons: 1, ...pen });
    const p0 = [v.cx + 100, v.cy - 100], p1 = [v.cx + 200, v.cy - 100];
    await touch('touchStart', [p0]);
    await touch('touchStart', [p0, p1]);
    await slide([p0, p1], [[p0[0] - 60, p0[1]], [p1[0] + 60, p1[1]]], 6);
    await lift();
    for (let k = 7; k <= 12; k++) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: v.cx - 150 + k * 15, y: v.cy + 120 + k * 3, buttons: 1, ...pen });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: penEndScreen[0], y: penEndScreen[1], buttons: 0, ...pen });
    const v6 = await view();
    const lastPt = releaseAt && await ed((idx) => {
      const e = window.__app.active, sts = e.pageData(e.pages[idx].id).strokes, st = sts[sts.length - 1];
      return st && st.p.length >= 3 ? { x: st.p[st.p.length - 3], y: st.p[st.p.length - 2] } : null;
    }, releaseAt.i);
    const endDist = releaseAt && lastPt ? Math.hypot(lastPt.x - releaseAt.x, lastPt.y - releaseAt.y) * v6.zoom : Infinity;
    check('fingers during a pen stroke neither zoom nor stop the pen',
      (await strokes()) === n0 + 1 && Math.abs(v6.zoom - v.zoom) < 1e-6 && endDist < 3,
      `${await strokes() - n0} new strokes, zoom ${v.zoom} → ${v6.zoom}, endDist ${endDist.toFixed(2)} px`);

    // ---------- 6b. palm before pen: touch gesture is cancelled and pen wins ----------
    n0 = await strokes();
    const uPalm = await undoDepth();
    v = await view();
    const palm0 = [v.cx - 140, v.cy - 60], palm1 = [v.cx - 60, v.cy - 40];
    await touch('touchStart', [palm0]);
    await slide([palm0], [palm1], 6);
    const palmActive = await ed(() => {
      const c = window.__app.active.tools.cur;
      return !!(c && c.kind === 'stroke' && c.pointerType === 'touch');
    });
    const penTo = [v.cx + 140, v.cy + 80];
    const penToAt = await contentAt(penTo[0], penTo[1]);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: v.cx + 20, y: v.cy + 40, buttons: 1, ...pen });
    for (let k = 1; k <= 8; k++) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: v.cx + 20 + k * 15, y: v.cy + 40 + k * 5, buttons: 1, ...pen });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: penTo[0], y: penTo[1], buttons: 0, ...pen });
    await lift();
    const palmLast = penToAt && await ed((idx) => {
      const e = window.__app.active, sts = e.pageData(e.pages[idx].id).strokes, st = sts[sts.length - 1];
      return st && st.p.length >= 3 ? { x: st.p[st.p.length - 3], y: st.p[st.p.length - 2] } : null;
    }, penToAt.i);
    const palmPenDist = penToAt && palmLast ? Math.hypot(palmLast.x - penToAt.x, palmLast.y - penToAt.y) * v.zoom : Infinity;
    check('palm before pen: touch gesture is cancelled and pen wins',
      palmActive && (await strokes()) === n0 + 1 && (await undoDepth()) === uPalm + 1 && palmPenDist < 3,
      `palmActive=${palmActive}, +strokes=${(await strokes()) - n0}, +undo=${(await undoDepth()) - uPalm}, dist=${palmPenDist.toFixed(2)} px`);

    // ---------- 7. touch interruption and pen cleanup ----------
    const setTool = (tool) => ed((tool) => window.__app.active.setTool(tool), tool);
    const blur = () => ed(() => window.dispatchEvent(new Event('blur')));
    const activeGesture = () => ed(() => window.__app.active.tools.cur?.kind);
    const penEvent = (type, [x, y]) => cdp.send('Input.dispatchMouseEvent', {
      ...pen, type, x, y, buttons: type === 'mouseReleased' ? 0 : 1,
    });
    const laserState = () => ed(() => {
      const { active, dot, trails } = window.__app.active.tools.laser;
      return { active, dot, trails: trails.map((trail) => trail.p.length) };
    });
    const loseCapture = (laser = false) => ed((laser) => {
      const t = window.__app.active.tools;
      const input = laser ? t.laser : t.cur;
      const s = t.viewer.scroller;
      if (!input || !s.hasPointerCapture(input.pointerId)) return false;
      s.releasePointerCapture(input.pointerId);
      return true;
    }, laser);

    await ed(() => {
      const e = window.__app.active;
      e.viewer.setZoom(1.5);
      e.viewer.scrollToPage(0, 260);
    });
    await win.waitForTimeout(200);
    v = await view();
    const start = [v.cx - 100, v.cy - 30], end = [v.cx + 80, v.cy + 30];
    n0 = await strokes();
    const uBeforeBlur = await undoDepth();
    await touch('touchStart', [start]);
    await slide([start], [end]);
    const touchWasDrawing = (await activeGesture()) === 'stroke';
    await blur();
    const blurCleaned = await ed(() => {
      const t = window.__app.active.tools;
      return !t.cur && !t.pinch && !t.touches.size && !document.querySelector('.live-canvas');
    });
    await lift();
    check('blur drops sampled touch ink and clears its gesture',
      touchWasDrawing && blurCleaned && (await strokes()) === n0 && (await undoDepth()) === uBeforeBlur);

    await penEvent('mousePressed', start);
    for (let k = 1; k <= 6; k++) await penEvent('mouseMoved', [start[0] + k * 20, start[1] + k * 5]);
    await blur();
    const penSavedOnBlur = (await strokes()) === n0 + 1 && (await undoDepth()) === uBeforeBlur + 1;
    await penEvent('mouseReleased', end);
    check('blur finishes sampled pen ink exactly once', penSavedOnBlur && (await strokes()) === n0 + 1 && !(await activeGesture()));

    n0 = await strokes();
    await touch('touchStart', [start]);
    await slide([start], [end]);
    const releasedTouch = await loseCapture();
    await slide([end], [[end[0] + 30, end[1]]], 2);
    check('capture loss discards touch ink before the finger lifts',
      releasedTouch && !(await activeGesture()) && (await strokes()) === n0);
    await lift();

    const other = [v.cx + 150, v.cy + 90];
    const selectionStart = [v.cx - 155, v.cy - 105];
    for (const [tool, kind, overlay] of [['lasso', 'lasso', '.lasso-svg'], ['select', 'band', '.band-rect']]) {
      await setTool(tool);
      await touch('touchStart', [selectionStart]);
      await slide([selectionStart], [end]);
      const gesture = await activeGesture();
      await touch('touchStart', [end, other]);
      const clean = await ed((overlay) => {
        const t = window.__app.active.tools;
        return !!t.pinch && !t.cur && !t.sel && !document.querySelector(overlay);
      }, overlay);
      await lift();
      check(`second finger cancels the ${kind} without applying it`, gesture === kind && clean, `gesture=${gesture}, clean=${clean}`);
    }

    await setTool('text');
    const textState = () => ed(() => {
      const e = window.__app.active;
      return { count: e.pages.reduce((n, p) => n + e.pageData(p.id).texts.length, 0), editing: !!e.textEdit };
    });
    const beforeText = await textState();
    await touch('touchStart', [start]);
    const beforeSecondFinger = await textState();
    await touch('touchStart', [start, other]);
    await slide([start, other], [[start[0] - 25, start[1]], [other[0] + 25, other[1]]]);
    await lift();
    const afterTextPinch = await textState();
    check('pinching with Text never creates or focuses a box',
      beforeSecondFinger.count === beforeText.count && !beforeSecondFinger.editing &&
      afterTextPinch.count === beforeText.count && !afterTextPinch.editing);
    await touch('touchStart', [start]);
    await lift();
    const afterTextTap = await textState();
    check('a single-finger tap creates and focuses a text box',
      afterTextTap.count === beforeText.count + 1 && afterTextTap.editing);
    await win.keyboard.press('Escape');

    await setTool('laser');
    await touch('touchStart', [start]);
    await slide([start], [end]);
    const touchLaser = await laserState();
    await touch('touchStart', [end, other]);
    const cancelledLaser = await laserState();
    await lift();
    check('second finger removes the active touch laser dot and trail',
      touchLaser.active && touchLaser.dot && !cancelledLaser.active && !cancelledLaser.dot && !cancelledLaser.trails.length);

    await penEvent('mousePressed', start);
    await penEvent('mouseMoved', end);
    const penLaser = await laserState();
    await touch('touchStart', [other]);
    await slide([other], [[other[0] - 50, other[1] + 30]]);
    await lift();
    const afterPalm = await laserState();
    check('a palm does not move or add to the active pen laser',
      penLaser.active && JSON.stringify(afterPalm) === JSON.stringify(penLaser));
    const releasedLaser = await loseCapture(true);
    await penEvent('mouseMoved', [end[0] + 20, end[1]]);
    const afterLaserLoss = await laserState();
    await penEvent('mouseReleased', end);
    check('lost capture removes the active laser trail',
      releasedLaser && !afterLaserLoss.active && !afterLaserLoss.trails.length);

    await setTool('eraser');
    await penEvent('mousePressed', start);
    await penEvent('mouseMoved', end);
    const cursor = () => ed(() => {
      const c = window.__app.active.tools.eraserCursor;
      return c.isConnected ? [c.style.left, c.style.top] : null;
    });
    const penCursor = await cursor();
    await touch('touchStart', [other]);
    await slide([other], [[other[0] - 50, other[1] + 30]]);
    await lift();
    check('a palm does not move the active pen eraser cursor',
      penCursor && JSON.stringify(await cursor()) === JSON.stringify(penCursor));
    await penEvent('mouseReleased', end);

    // ---------- 8. a phone-sized window: the top bar stays inside it ----------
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

    // ---------- 9. "Draw with finger" persists after a settings reload ----------
    await ed(async () => {
      if (window.__app.active) await window.__app.active.flush();
      await window.__app.saveSettings.flush();
    });
    await win.reload({ waitUntil: 'load' });
    await win.waitForFunction(() => window.__app && window.__app.settings);
    check('"Draw with finger" persists after a reload', await ed(() => window.__app.settings.fingerDraws === true));
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
