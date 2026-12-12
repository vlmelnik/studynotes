// Smoke test (under 3 minutes): boot, new notebook, one pen stroke, save and
// reopen after a restart, export to PDF. Needs pdfinfo and pdftotext (poppler).
// usage: npm run test:e2e:smoke   (on Linux: xvfb-run -a -s "-screen 0 1600x1000x24" ...)
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const { exitsWithRunner } = require('./harness/orphan-check');
const { check, errors, finish } = require('./harness/report');
const { onDesktop, launch } = require('./harness/app');
const { at } = require('./harness/page');

const runnerTmp = process.argv[2];
if (runnerTmp) {
  launch({ tmp: runnerTmp }).then(async ({ app }) => {
    process.send(await app.evaluate(({ app }) => ({
      root: process.pid, children: app.getAppMetrics().map((p) => p.pid).filter((pid) => pid !== process.pid),
    })));
  });
} else (async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-smoke-'));
  const pageData = (ed) => ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id); });

  const orphanTmp = path.join(tmp, 'orphan');
  if (onDesktop('runner cleanup', 'Electron process lifetime')) {
    check('cleanup: Electron exits when the test runner is killed', await exitsWithRunner(__filename, orphanTmp));
  }

  // ---------- boot ----------
  let { app, win, ed } = await launch({ tmp });
  await win.waitForFunction(() => document.querySelector('.library'), null, { timeout: 30000 });
  check('boot: the app starts and shows the library', true);

  const disabledOpacity = await ed(() => {
    const button = document.createElement('button');
    button.className = 'btn';
    button.disabled = true;
    document.body.append(button);
    const opacity = getComputedStyle(button).opacity;
    button.remove();
    return opacity;
  });
  check('desktop: a disabled standard button retains its original opacity', disabledOpacity === '1', disabledOpacity);

  const rollbackSaves = await ed(async () => {
    const app = window.__app;
    const rel = await window.api.createNotebook('', { title: 'Rollback' });
    const makeTab = app.makeTab;
    const results = [];
    try {
      for (const queued of [false, true]) {
        let failed;
        let releaseSave;
        app.makeTab = function (editor) {
          failed = editor;
          editor.mount = () => {
            editor.doc.nb.title = 'Failed editor';
            editor.markDirty();
            if (queued) {
              editor.saving = new Promise((resolve) => { releaseSave = resolve; });
              editor.save();
            }
            throw new Error('injected mount failure');
          };
          return makeTab.call(this, editor);
        };
        let error;
        try { await app.openNotebook(rel); } catch (err) { error = err.message; }
        const nb = await window.api.readNotebook(rel);
        await window.api.writeNotebook(rel, { ...nb, title: 'Newer metadata' });
        if (releaseSave) releaseSave();
        await new Promise((resolve) => setTimeout(resolve, 600));
        await failed.saving;
        results.push({ queued, error, destroyed: failed.destroyed, title: (await window.api.readNotebook(rel)).title });
      }
    } finally { app.makeTab = makeTab; }
    return results;
  });
  check('rollback: desktop saves queued by a failed editor cannot overwrite newer metadata',
    rollbackSaves.every((r) => r.error === 'injected mount failure' && r.destroyed && r.title === 'Newer metadata'),
    JSON.stringify(rollbackSaves));

  // ---------- notebook + one pen stroke ----------
  const rel = await ed(async () => {
    const r = await window.api.createNotebook('', { title: 'Smoke', paper: 'lined', pageCount: 2 });
    await window.__app.openNotebook(r);
    return r;
  });
  await win.waitForTimeout(600);
  const pages = await ed(() => window.__app.active.pages.length);
  check('notebook: created and opened with its pages', pages === 2, `${pages} pages`);
  const endBtn = await win.evaluate(() => {
    const btn = document.querySelector('.page-end-btn'), svg = btn && btn.querySelector('.page-end-plus svg');
    if (!btn || !svg) return null;
    const b = btn.getBoundingClientRect(), s = svg.getBoundingClientRect();
    return { dx: Math.abs((s.left + s.right) / 2 - (b.left + b.right) / 2), dy: Math.abs((s.top + s.bottom) / 2 - (b.top + b.bottom) / 2) };
  });
  check('new page button: + icon is centred in its circle', !!endBtn && endBtn.dx < 0.5 && endBtn.dy < 0.5, JSON.stringify(endBtn));
  await win.keyboard.press('p');
  const [x0, y0] = await at(ed, 100, 200);
  await win.mouse.move(x0, y0);
  await win.mouse.down();
  for (let i = 1; i <= 30; i++) {
    const [x, y] = await at(ed, 100 + i * 8, 200 + Math.sin(i / 3) * 15);
    await win.mouse.move(x, y, { steps: 3 });
  }
  await win.mouse.up();
  await win.waitForTimeout(300);
  const drawn = (await pageData(ed)).strokes;
  check('pen: one stroke is drawn', drawn.length === 1 && drawn[0].p.length >= 30 * 3, `${drawn.length} stroke(s), ${drawn[0] && drawn[0].p.length / 3} points`);

  // ---------- save, restart, reopen ----------
  const closeSaved = await ed(async () => {
    const app = window.__app;
    const editor = app.active;
    editor.doc.nb.title = 'Saved on close';
    editor.markDirty();
    await app.closeEditor(editor);
    return app.active === null && (await window.api.readNotebook(editor.rel)).title === 'Saved on close';
  });
  check('close: desktop flushes pending metadata edits before destroying the editor', closeSaved);
  await app.close();
  ({ app, win, ed } = await launch({ tmp }));
  await ed((r) => window.__app.openNotebook(r), rel);
  await win.waitForTimeout(800);
  const again = (await pageData(ed)).strokes;
  check('reopen: the stroke is still there after a restart', again.length === 1 && again[0].p.length === drawn[0].p.length, `${again.length} stroke(s)`);

  // ---------- export ----------
  const pdf = path.join(tmp, 'smoke.pdf');
  await ed(([r, f]) => window.api.exportTo(r, null, f), [rel, pdf]);
  const info = execFileSync('pdfinfo', [pdf]).toString();
  check('export: pdfinfo reads the PDF with both pages', /Pages:\s+2\b/.test(info), (/Pages:.*/.exec(info) || [''])[0]);
  let textOk = true;
  try { execFileSync('pdftotext', [pdf, '-']); } catch { textOk = false; }
  check('export: pdftotext reads the PDF', textOk);

  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
