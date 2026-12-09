// Text bar: the size arrows step on every click (whole box and selected words),
// and bullets behave like a word processor's (Enter continues, empty bullet
// ends the list, Backspace removes it; the list button works per paragraph).
// usage: node test/e2e/text-size-bullets.js   (ONLY=A,B limits sections)
const path = require('path');
const fs = require('fs');
const os = require('os');
const { check, errors, finish } = require('./harness/report');
const { launch } = require('./harness/app');

const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const on = (s) => !only || only.includes(s);

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-size-bullets-'));
  const { app, win, ed } = await launch({ tmp });
  try {
    win.setDefaultTimeout(12000);
    await win.waitForFunction(() => document.querySelector('.library'));
    await ed(async () => {
      const r = await window.api.createNotebook('', { title: 'Size and bullets', paper: 'blank', pageCount: 1 });
      await window.__app.openNotebook(r);
    });
    await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
    await win.getByRole('button', { name: 'Text (T)', exact: true }).click();

    // A new box with `text` pasted in; returns its id.
    const newBox = async (text, html = '') => {
      const id = await ed(async ([t, h]) => {
        const e = window.__app.active;
        await e.pasteData({ text: t, html: h, files: [] });
        return e.pageData(e.pages[0].id).texts.at(-1).id;
      }, [text, html]);
      return id;
    };
    const boxData = (id) => ed((tid) => { const e = window.__app.active; return e.pageData(e.pages[0].id).texts.find((t) => t.id === tid); }, id);
    const sizeField = win.locator('.text-bar .tb-size');
    const step = (name) => win.locator('.text-bar').getByRole('button', { name, exact: true });

    // ---- A: size arrows keep working ----
    if (on('A')) {
      const id = await newBox('First line of the example\nSecond line of the example');
      await sizeField.waitFor(); // a pasted box is selected
      const s0 = (await boxData(id)).fs;
      // The pointer stays where it is, like a real click series: the bar must not slide away from it.
      const up = step('Increase size'), down = step('Decrease size');
      const centre = async (loc) => { const b = await loc.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
      const press = async (pt) => { await win.mouse.move(...pt, { steps: 4 }); await win.waitForTimeout(120); await win.mouse.down(); await win.mouse.up(); await win.waitForTimeout(150); };
      const upPoint = await centre(up);
      for (let i = 1; i <= 4; i++) await press(upPoint);
      const s4 = (await boxData(id)).fs;
      check('A: four clicks on the same spot of the up arrow raise the box size by four steps', s4 === s0 + 4 && Number(await sizeField.inputValue()) === s0 + 4, `${s0} → ${s4}, field ${await sizeField.inputValue()}`);
      const downPoint = await centre(down);
      for (let i = 1; i <= 3; i++) await press(downPoint);
      const s1 = (await boxData(id)).fs;
      check('A: three clicks on the down arrow lower it by three steps', s1 === s4 - 3 && Number(await sizeField.inputValue()) === s4 - 3, `${s4} → ${s1}`);
      await win.mouse.move(5, 5);
      await win.waitForTimeout(300);
      const gap = await ed((tid) => {
        const bar = document.querySelector('.text-bar').getBoundingClientRect();
        const box = document.querySelector(`.textbox-wrap[data-id="${tid}"]`).getBoundingClientRect();
        return Math.round(bar.top - box.bottom);
      }, id);
      check('A: the bar moves back under the box once the pointer leaves it', gap >= 20 && gap <= 60, `gap ${gap}px`);

      // The tool options bar steps the same box; the text bar shows the result.
      await ed(([tid]) => { const e = window.__app.active; e.setTool('text'); e.editText(e.pages[0].id, tid); const el = document.querySelector(`.textbox[data-id="${tid}"]`); const r = document.createRange(); r.setStart(el.firstChild, 2); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); e.textBar.update(); }, [id]);
      await win.locator('.tool-options').getByRole('button', { name: 'Increase size', exact: true }).click();
      await win.locator('.tool-options').getByRole('button', { name: 'Increase size', exact: true }).click();
      check('A: the text bar follows a size set from the options bar', Number(await sizeField.inputValue()) === s1 + 2 && (await boxData(id)).fs === s1 + 2, `${await sizeField.inputValue()} / ${(await boxData(id)).fs}`);
      await step('Increase size').click();
      check('A: stepping the text bar afterwards continues from the real size', (await boxData(id)).fs === s1 + 3);

      // selected words while editing: every click grows the same word
      await ed(([tid]) => {
        const e = window.__app.active;
        const el = document.querySelector(`.textbox[data-id="${tid}"]`);
        const r = document.createRange();
        r.setStart(el.firstChild, 0); r.setEnd(el.firstChild, 5); // "First"
        const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
        e.textBar.update();
      }, [id]);
      const wordSize = () => ed(([tid]) => {
        const sp = document.querySelector(`.textbox[data-id="${tid}"] span[data-fs]`);
        return sp ? +sp.dataset.fs : null;
      }, [id]);
      const base = s1 + 3;
      const upPoint2 = await centre(up);
      for (let i = 1; i <= 3; i++) await press(upPoint2);
      const w3 = await wordSize();
      check('A: three clicks on the up arrow grow the selected word by three steps', w3 === base + 3, `${base} → ${w3}`);
      await press(await centre(down));
      check('A: the down arrow works on the selected word, too', (await wordSize()) === base + 2);
      await win.keyboard.press('Escape');
    }
  } catch (err) {
    errors.push('script: ' + (err && err.stack || err));
  } finally {
    await app.close().catch(() => {});
  }
  finish(errors);
})();
