'use strict';
// Big A1 poster notebook export e2e: opens a synthetic A1 poster (~40 text boxes
// across georgia/cambria/lato/ptserif/sans with Russian + English + mixed text,
// 17 PNG pictures, 26 strokes), reads on-screen DOM line counts and rects,
// exports to PDF, verifies per-box line counts, bounding boxes, and reading order
// via poppler `pdftotext -bbox-layout`, and compares a `pdftoppm` raster of the
// exported PDF against a screenshot of the page at the same scale.
// usage: node test/e2e/big-notebook-export.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { check, errors, finish } = require('./harness/report');
const { launch } = require('./harness/app');
const { createBigNotebook, PAGE_W, PAGE_H } = require('./fixtures/big-notebook');

function decodeXml(s) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function parseBboxWords(xml) {
  const words = [];
  const re = /<word xMin="([^"]+)" yMin="([^"]+)" xMax="([^"]+)" yMax="([^"]+)">([^<]*)<\/word>/g;
  let m;
  while ((m = re.exec(xml))) {
    const text = decodeXml(m[5]).trim();
    if (!text) continue;
    words.push({ x0: +m[1], y0: +m[2], x1: +m[3], y1: +m[4], text });
  }
  return words;
}

const normWord = (s) => s.normalize('NFKC').replace(/\s+/g, '');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-big-export-'));
  const libDir = path.join(tmp, 'Library');
  const nbRel = 'synthetic-a1-poster';
  const nbDir = path.join(libDir, nbRel);
  const fixture = await createBigNotebook(nbDir);

  const { app, win, ed } = await launch({ tmp, library: libDir });
  try {
    win.setDefaultTimeout(20000);
    await win.waitForFunction(() => document.querySelector('.library'));
    await ed(async (rel) => { await window.__app.openNotebook(rel); }, nbRel);
    await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
    await ed(async () => {
      await document.fonts.ready;
      const imgs = [...document.querySelectorAll('.img-item img')];
      await Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : new Promise((r) => { img.onload = r; img.onerror = r; }))));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    await win.waitForTimeout(300);

    // 1. Read every box's on-screen line count and page-space bounding rect from the DOM.
    const screenBoxes = await ed(() => {
      const e = window.__app.active;
      const p = e.pages[0];
      const d = e.pageData(p.id);
      const view = e.viewer.viewById(p.id);
      return d.texts.map((t) => {
        const el = view.el.querySelector(`.textbox[data-id="${t.id}"]`);
        const ys = [];
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walk.nextNode())) {
          if (!node.nodeValue || !node.nodeValue.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const cr of range.getClientRects()) {
            if (cr.width < 0.5 || cr.height < 0.5) continue;
            const cy = (cr.top + cr.bottom) / 2;
            if (!ys.some((y) => Math.abs(y - cy) < cr.height * 0.45)) ys.push(cy);
          }
        }
        const domLines = ys.length || Math.max(1, Math.round(el.offsetHeight / (t.fs * (t.lh || 1.3))));
        return {
          id: t.id,
          ff: t.ff,
          fs: t.fs,
          aw: !!t.aw,
          x: t.x,
          y: t.y,
          w: Math.round(el.offsetWidth * 100) / 100,
          h: Math.round(el.offsetHeight * 100) / 100,
          domLines,
          expectedWords: (t.text || '').trim().split(/\s+/).filter(Boolean),
        };
      });
    });

    check('fixture loaded all 40 text boxes, 17 pictures, 26 strokes',
      screenBoxes.length === 40 && fixture.items.length === 17 && fixture.strokes.length === 26,
      `${screenBoxes.length} boxes, ${fixture.items.length} imgs, ${fixture.strokes.length} strokes`);

    // 2. Export to PDF.
    const pdfPath = path.join(tmp, 'poster-export.pdf');
    await ed(([r, f]) => window.api.exportTo(r, null, f), [nbRel, pdfPath]);
    check('PDF export wrote non-empty file', fs.existsSync(pdfPath) && fs.statSync(pdfPath).size > 20000);

    // 3. Map `pdftotext -bbox-layout` words back to boxes and verify every box.
    const bboxXml = execFileSync('pdftotext', ['-bbox-layout', pdfPath, '-'], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
    const allWords = parseBboxWords(bboxXml);
    check('pdftotext extracted exported words', allWords.length > 200, `${allWords.length} words`);

    const byBox = new Map(screenBoxes.map((b) => [b.id, []]));
    const unmapped = [];
    for (const w of allWords) {
      const cx = (w.x0 + w.x1) / 2;
      const cy = (w.y0 + w.y1) / 2;
      // Find the box containing the word centre (or nearest within generous fallback margin).
      let owner = screenBoxes.find((b) => {
        const tol = Math.max(8, b.fs * 0.4);
        return cx >= b.x - tol && cx <= b.x + b.w + tol && cy >= b.y - tol && cy <= b.y + b.h + tol;
      });
      if (!owner) {
        let bestDist = Infinity;
        for (const b of screenBoxes) {
          const dx = Math.max(b.x - cx, 0, cx - (b.x + b.w));
          const dy = Math.max(b.y - cy, 0, cy - (b.y + b.h));
          const dist = Math.hypot(dx, dy);
          if (dist < bestDist) { bestDist = dist; owner = b; }
        }
        if (bestDist > 25) { unmapped.push({ w, bestDist }); continue; }
      }
      byBox.get(owner.id).push(w);
    }

    const lineDiffs = [];
    const bboxViolations = [];
    const orderViolations = [];
    for (const b of screenBoxes) {
      const ws = byBox.get(b.id);
      const tol = Math.max(8, b.fs * 0.45);
      // Group words into visual lines by vertical centre.
      const lines = [];
      for (const w of ws) {
        const cy = (w.y0 + w.y1) / 2;
        let ln = lines.find((l) => Math.abs(l.cy - cy) < b.fs * 0.45);
        if (!ln) { ln = { cy, words: [] }; lines.push(ln); }
        ln.words.push(w);
      }
      lines.sort((a, z) => a.cy - z.cy);
      if (lines.length !== b.domLines) {
        lineDiffs.push(`${b.id}(${b.ff} ${b.fs}pt): screen=${b.domLines} pdf=${lines.length}`);
      }
      for (const w of ws) {
        if (w.x0 < b.x - tol || w.x1 > b.x + b.w + tol || w.y0 < b.y - tol || w.y1 > b.y + b.h + tol) {
          bboxViolations.push(`${b.id} "${w.text}" [${w.x0.toFixed(1)},${w.y0.toFixed(1)},${w.x1.toFixed(1)},${w.y1.toFixed(1)}] outside [${b.x},${b.y},${(b.x + b.w).toFixed(1)},${(b.y + b.h).toFixed(1)}]`);
        }
      }
      // Verify reading order (top-to-bottom lines, left-to-right within each line).
      const ordered = lines.flatMap((l) => l.words.sort((a, z) => a.x0 - z.x0).map((w) => normWord(w.text))).join('');
      const expected = b.expectedWords.map(normWord).join('');
      if (ordered !== expected) {
        orderViolations.push(`${b.id}: got="${ordered.slice(0, 40)}" exp="${expected.slice(0, 40)}"`);
      }
    }

    check('every exported word maps to a text box', unmapped.length === 0, `${unmapped.length} unmapped`);
    check('all 40 boxes have the exact same line count on screen and in PDF', lineDiffs.length === 0, lineDiffs.slice(0, 8).join('; '));
    check('every word bbox stays inside its box rect', bboxViolations.length === 0, bboxViolations.slice(0, 5).join('; '));
    check('all 40 boxes preserve exact reading order and text', orderViolations.length === 0, orderViolations.slice(0, 5).join('; '));

    // 4. Raster comparison: zoom the A1 page to 24 DPI (scale = 1/3 → ~561x795 px,
    //    fits completely inside the viewport), screenshot the page element, rasterize
    //    the exported PDF at 24 DPI with pdftoppm, and compare mean absolute pixel diff.
    const dpi = 24;
    const scale = dpi / 72;
    await ed((z) => {
      const e = window.__app.active;
      e.setTool('hand');
      // Collapse sidebar and hide floating chrome so the whole A1 page sits cleanly in view.
      e.el.classList.add('no-sidebar');
      for (const sel of ['.zoom-pill', '.toast-host']) {
        const n = document.querySelector(sel);
        if (n) n.style.visibility = 'hidden';
      }
      e.viewer.setZoom(z);
      e.viewer.scroller.scrollTop = 0;
      e.viewer.scroller.scrollLeft = 0;
    }, scale);
    // Wait for pdf.js page canvas & ink region canvas to finish rendering at the new zoom.
    await win.waitForFunction(() => {
      const p = document.querySelector('.page');
      const bg = p && p.querySelector('.page-bg canvas');
      return p && bg && bg.width > 0 && bg.height > 0;
    });
    await ed(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await win.waitForTimeout(400);

    const screenBuf = await win.locator('.page').first().screenshot();
    const ppmBase = path.join(tmp, 'pdf-raster');
    execFileSync('pdftoppm', ['-png', '-r', String(dpi), '-singlefile', pdfPath, ppmBase]);
    const pdfBuf = fs.readFileSync(`${ppmBase}.png`);

    const diff = await ed(async ([screenB64, pdfB64]) => {
      const load = async (b64) => {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      };
      const [sBmp, pBmp] = await Promise.all([load(screenB64), load(pdfB64)]);
      const w = pBmp.width, h = pBmp.height;
      const toData = (bmp) => {
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const g = c.getContext('2d');
        g.drawImage(bmp, 0, 0, w, h);
        return g.getImageData(0, 0, w, h).data;
      };
      const sd = toData(sBmp), pd = toData(pBmp);
      const n = w * h;
      const pxDiff = (a, i, b, j) => (Math.abs(a[i] - b[j]) + Math.abs(a[i + 1] - b[j + 1]) + Math.abs(a[i + 2] - b[j + 2])) / 3;
      const nearDiff = (a, b, x, y, r) => {
        const i = (y * w + x) * 4;
        let best = pxDiff(a, i, b, i);
        if (best < 4) return best;
        for (let dy = -r; dy <= r; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -r; dx <= r; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= w) continue;
            const d = pxDiff(a, i, b, (ny * w + nx) * 4);
            if (d < best) best = d;
          }
        }
        return best;
      };
      let rawSum = 0;
      let aaSum = 0;
      let aaBigPx = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          rawSum += pxDiff(sd, i, pd, i);
          // Symmetric 2px tolerance ignores Chromium vs Poppler glyph hinting / anti-aliasing
          // while still catching missing images, shifted boxes, or text overflow in either direction.
          const d = Math.max(nearDiff(sd, pd, x, y, 2), nearDiff(pd, sd, x, y, 2));
          aaSum += d;
          if (d > 48) aaBigPx++;
        }
      }
      return {
        w, h,
        screenSize: [sBmp.width, sBmp.height],
        rawMad: Math.round((rawSum / n) * 100) / 100,
        aaMad: Math.round((aaSum / n) * 100) / 100,
        aaBigPct: Math.round((aaBigPx / n) * 10000) / 100,
      };
    }, [screenBuf.toString('base64'), pdfBuf.toString('base64')]);

    check('screen and PDF rasters match closely (anti-aliasing-tolerant MAD < 6, big-diff < 2.5%, raw MAD < 18)',
      diff.aaMad < 6 && diff.aaBigPct < 2.5 && diff.rawMad < 18,
      `aaMad=${diff.aaMad} aaBig=${diff.aaBigPct}% rawMad=${diff.rawMad} pdf=${diff.w}x${diff.h} screen=${diff.screenSize.join('x')} (A1 ${Math.round(PAGE_W)}x${Math.round(PAGE_H)})`);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
