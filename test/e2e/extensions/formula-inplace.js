// A formula in a text box is edited where it is: one click puts the caret into
// it (MathLive), a typed character keeps the formula's format, Enter keeps it,
// Esc drops it, one Ctrl+Z undoes it; a double-click still opens the source.
// Run after npm run build: node test/e2e/extensions/formula-inplace.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check, errors, finish } = require('../harness/report');
const { launch } = require('../harness/app');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-formula-'));
  const { app, win, ed } = await launch({ tmp });
  try {
    win.setDefaultTimeout(12000);
    await win.waitForFunction(() => document.querySelector('.library'));
    await ed(async () => { const r = await window.api.createNotebook('', { title: 'Formulas', paper: 'blank', pageCount: 1 }); await window.__app.openNotebook(r); });
    await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
    const id = await ed(async () => {
      const e = window.__app.active;
      await e.pasteData({ text: 'Power $P_1 = U I$ here', html: '', files: [] });
      return e.pageData(e.pages[0].id).texts.at(-1).id;
    });
    const box = win.locator(`.textbox[data-id="${id}"]`);
    const formula = box.locator('[data-x="rich-paste:math"]');
    await formula.locator('.katex-html').waitFor();
    const stored = () => ed((tid) => { const e = window.__app.active; const t = e.pageData(e.pages[0].id).texts.find((x) => x.id === tid); return { text: t.text, html: t.html }; }, id);

    // edit the box, then one click into the formula
    await win.getByRole('button', { name: 'Text (T)', exact: true }).click();
    await box.click({ position: { x: 4, y: 4 } });
    await win.waitForFunction((tid) => document.activeElement && document.activeElement.closest(`.textbox[data-id="${tid}"]`), id);
    const r = await formula.boundingBox();
    await win.mouse.click(r.x + r.width - 3, r.y + r.height / 2);
    const field = formula.locator('math-field');
    await field.waitFor();
    check('one click on a formula while the box is edited: the formula itself becomes editable', await field.count() === 1);
    check('the formula is not replaced by its source text', !(await box.textContent()).includes('$P_1'));
    await win.waitForFunction(() => document.activeElement && document.activeElement.tagName === 'MATH-FIELD');
    await win.keyboard.type('+1');
    await win.keyboard.press('Enter');
    await field.waitFor({ state: 'detached' });
    const v = await formula.getAttribute('data-v');
    check('the caret is where it was clicked (the end), typed characters go there, Enter keeps them (LaTeX stays the stored form)', /^P_\{?1\}?=UI\+1$/.test(v.replace(/\s+/g, '')), v);
    check('after Enter the formula is set again (KaTeX) and the box is still being edited',
      await formula.locator('.katex-html').count() === 1 && await ed((tid) => !!document.activeElement.closest(`.textbox[data-id="${tid}"]`), id));
    await win.keyboard.press('Escape');
    await win.waitForTimeout(300);
    const s1 = await stored();
    check('the notebook keeps the new formula', s1.text.includes('+1') && /data-v="[^"]*\+1/.test(s1.html), JSON.stringify(s1));

    // Esc drops a change
    await box.click({ position: { x: 4, y: 4 } });
    const r2 = await formula.boundingBox();
    await win.mouse.click(r2.x + r2.width - 3, r2.y + r2.height / 2);
    await field.waitFor();
    await win.waitForFunction(() => document.activeElement && document.activeElement.tagName === 'MATH-FIELD');
    await win.keyboard.type('9');
    await win.keyboard.press('Escape');
    await field.waitFor({ state: 'detached' });
    check('Esc drops the change', !(await formula.getAttribute('data-v')).includes('9'));

    // a click into a formula without a change leaves its LaTeX exactly as it was
    const before = await formula.getAttribute('data-v');
    const r3 = await formula.boundingBox();
    await win.mouse.click(r3.x + r3.width / 2, r3.y + r3.height / 2);
    await field.waitFor();
    await win.waitForFunction(() => document.activeElement && document.activeElement.tagName === 'MATH-FIELD');
    await win.keyboard.press('Enter');
    await field.waitFor({ state: 'detached' });
    check('a click without a change does not rewrite the formula', await formula.getAttribute('data-v') === before);

    // the user's example: the caret right after the subscript 1, delete it, write 2 – still a subscript
    const sub = await formula.locator('.katex-html .msupsub .mord').first().boundingBox(); // the glyph 1 itself
    await win.mouse.click(sub.x + sub.width - 1, sub.y + sub.height / 2);
    await field.waitFor();
    await win.waitForFunction(() => document.activeElement && document.activeElement.tagName === 'MATH-FIELD');
    await win.keyboard.press('Backspace');
    await win.keyboard.type('2');
    await win.keyboard.press('Enter');
    await field.waitFor({ state: 'detached' });
    const v2 = (await formula.getAttribute('data-v')).replace(/\s+/g, '');
    check('click after the subscript 1, Backspace, 2: the subscript becomes 2', /^P_\{?2\}?=UI\+1$/.test(v2), v2);
    await win.keyboard.press('Escape');
    await win.waitForTimeout(300);

    // one undo brings the old formula back
    await ed(() => window.__app.active.undo());
    await win.waitForTimeout(300);
    const s2 = await stored();
    check('one Ctrl+Z brings the formula before the last edit back', /P_\{?1\}?=UI\+1/.test(s2.text.replace(/\s+/g, '')), JSON.stringify(s2));

    // double-click still opens the source
    await box.click({ position: { x: 4, y: 4 } });
    await formula.dblclick();
    const input = win.locator('.modal-body input');
    await input.waitFor();
    check('a double-click still opens the LaTeX source', /P_1/.test(await input.inputValue()));
    await input.press('Escape');
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
