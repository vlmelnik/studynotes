// Text bar: the size arrows step on every click (whole box and selected words),
// and lists behave like a word processor's (Enter continues, empty bullet
// ends the list, Backspace removes it; the list button works per paragraph;
// levels with Tab, numbers counted per level, one Ctrl+Z per change, the same
// hanging indent in the editor and in the PDF).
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
      const centre = async (loc) => { await win.waitForTimeout(150); await loc.waitFor(); const b = await loc.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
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

    // ---- B: bullets like a word processor ----
    if (on('B')) {
      const listButton = win.locator('.text-bar').getByRole('button', { name: 'Bullet list', exact: true });
      const caretAtEnd = (tid) => ed((x) => {
        const el = document.querySelector(`.textbox[data-id="${x}"]`);
        el.focus();
        const r = document.createRange();
        r.selectNodeContents(el);
        r.collapse(false);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      }, tid);
      const textOf = async (id) => (await boxData(id)).text;
      const startEdit = (id) => ed((tid) => { const e = window.__app.active; e.finishEditing(true); e.setTool('text'); e.editText(e.pages[0].id, tid); }, id);

      // typing a list: the button, then Enter continues it, an empty bullet ends it
      const id = await newBox('Item one');
      await startEdit(id);
      await caretAtEnd(id);
      await listButton.click();
      check('B: the list button puts a bullet before the text', await textOf(id) === '• Item one', JSON.stringify(await textOf(id)));
      check('B: the list button shows it is on', await listButton.evaluate((b) => b.classList.contains('active')));
      await caretAtEnd(id);
      await win.keyboard.press('Enter');
      await win.keyboard.type('Item two');
      await win.keyboard.press('Enter');
      await win.keyboard.type('Item three');
      await win.keyboard.press('Enter');
      check('B: Enter at the end of a bulleted paragraph starts the next one with a bullet', await textOf(id) === '• Item one\n• Item two\n• Item three\n• ', JSON.stringify(await textOf(id)));
      await win.keyboard.press('Enter');
      check('B: Enter on an empty bullet removes it and ends the list', await textOf(id) === '• Item one\n• Item two\n• Item three\n', JSON.stringify(await textOf(id)));
      await win.keyboard.type('Plain paragraph');
      await win.keyboard.press('Enter');
      await win.keyboard.type('Another plain one');
      check('B: Enter in a paragraph without a bullet is unchanged', await textOf(id) === '• Item one\n• Item two\n• Item three\nPlain paragraph\nAnother plain one', JSON.stringify(await textOf(id)));

      // Enter in the middle of a bulleted paragraph splits it, the rest gets a bullet
      await ed((tid) => {
        const el = document.querySelector(`.textbox[data-id="${tid}"]`);
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const at = n.nodeValue.indexOf('Item two');
          if (at < 0) continue;
          const r = document.createRange();
          r.setStart(n, at + 4); r.collapse(true); // "Item| two"
          const s = getSelection(); s.removeAllRanges(); s.addRange(r);
          return;
        }
      }, id);
      await win.keyboard.press('Enter');
      check('B: Enter in the middle of a bulleted paragraph carries the bullet to the rest', (await textOf(id)).includes('• Item\n•  two\n'), JSON.stringify(await textOf(id)));

      // Backspace right after the bullet removes it, in one undo step
      const placeAfterBullet = (tid, word) => ed(([x, w]) => {
        const el = document.querySelector(`.textbox[data-id="${x}"]`);
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const at = n.nodeValue.indexOf('• ' + w);
          if (at < 0) continue;
          const r = document.createRange();
          r.setStart(n, at + 2); r.collapse(true);
          const s = getSelection(); s.removeAllRanges(); s.addRange(r);
          return true;
        }
        return false;
      }, [tid, word]);
      check('B: (found the bullet of "Item one")', await placeAfterBullet(id, 'Item one'));
      await win.keyboard.press('Backspace');
      check('B: Backspace right after the bullet removes only the bullet', (await textOf(id)).startsWith('Item one\n• Item\n'), JSON.stringify(await textOf(id)));
      await win.keyboard.press('Control+z');
      check('B: one undo brings the bullet back', (await textOf(id)).startsWith('• Item one\n• Item\n'), JSON.stringify(await textOf(id)));
      await win.keyboard.press('Control+y');
      await win.keyboard.press('Control+z');
      // Backspace elsewhere is still an ordinary Backspace
      await placeAfterBullet(id, 'Item one');
      await win.keyboard.press('ArrowRight');
      await win.keyboard.press('Backspace');
      check('B: Backspace inside the text of a bulleted paragraph deletes a letter as usual', (await textOf(id)).startsWith('• tem one'), JSON.stringify(await textOf(id)));
      await win.keyboard.press('Escape');
    }

    // ---- C: the list button works per paragraph ----
    if (on('C')) {
      const listButton = win.locator('.text-bar').getByRole('button', { name: 'Bullet list', exact: true });
      const html = 'Intro<div>Alpha<br>soft line</div><div><b>Beta</b> <i>tail</i></div><div>Gamma</div>';
      const id = await newBox('placeholder');
      await ed(([tid, h]) => {
        const e = window.__app.active, pid = e.pages[0].id, before = e.pageData(pid);
        const plain = 'Intro\nAlpha\nsoft line\nBeta tail\nGamma';
        e.commit(pid, before, { ...before, texts: before.texts.map((t) => (t.id === tid ? { ...t, html: h, text: plain } : t)) });
        e.finishEditing(true);
        e.tools.select(0, pid, new Set(), new Set([tid]));
      }, [id, html]);
      await listButton.waitFor();
      await listButton.click();
      let t = await boxData(id);
      check('C: a selected box gets one bullet per paragraph, none for a line break inside one',
        t.html === '<div data-li="1">• Intro</div><div data-li="1">• Alpha<br>soft line</div><div data-li="1"><b>• Beta</b> <i>tail</i></div><div data-li="1">• Gamma</div>', t.html);
      check('C: the plain text of the box reads with the bullets', t.text === '• Intro\n• Alpha\nsoft line\n• Beta tail\n• Gamma', JSON.stringify(t.text));
      check('C: the list button shows it is on', await listButton.evaluate((b) => b.classList.contains('active')));
      await listButton.click();
      t = await boxData(id);
      check('C: clicking again takes the bullets off and restores the paragraphs (as blocks)', t.html === '<div>Intro</div><div>Alpha<br>soft line</div><div><b>Beta</b> <i>tail</i></div><div>Gamma</div>' && t.text === 'Intro\nAlpha\nsoft line\nBeta tail\nGamma', t.html);

      // only the selected paragraphs while editing
      await ed(([tid]) => {
        const e = window.__app.active;
        e.setTool('text');
        e.editText(e.pages[0].id, tid);
        const el = document.querySelector(`.textbox[data-id="${tid}"]`);
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const find = (s) => { walker.currentNode = el; for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue.includes(s)) return n; };
        const a = find('Alpha'), b = find('Beta');
        const r = document.createRange();
        r.setStart(a, 2); r.setEnd(b, 2);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        e.textBar.update();
      }, [id]);
      await listButton.click();
      t = await boxData(id);
      check('C: with words selected only the paragraphs they touch get a bullet', t.text === 'Intro\n• Alpha\nsoft line\n• Beta tail\nGamma', JSON.stringify(t.text));
      check('C: inline formatting stays whole', /<b>• Beta<\/b>/.test(t.html) && !/<b>[^<]*<br>/.test(t.html), t.html);
      check('C: the button shows the selected paragraphs have the list', await listButton.evaluate((b) => b.classList.contains('active')));
      await listButton.click();
      t = await boxData(id);
      check('C: toggling off affects the same paragraphs only', t.text === 'Intro\nAlpha\nsoft line\nBeta tail\nGamma' && !t.html.includes('•'), t.html);
      await win.keyboard.press('Escape');

      // Enter inside a rich (block) box
      await ed(([tid]) => {
        const e = window.__app.active; e.finishEditing(true); e.setTool('text'); e.editText(e.pages[0].id, tid);
        const el = document.querySelector(`.textbox[data-id="${tid}"]`);
        const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        e.textBar.update();
      }, [id]);
      await listButton.click(); // (whole box selected: every paragraph)
      await ed(([tid]) => {
        const el = document.querySelector(`.textbox[data-id="${tid}"]`);
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let last; for (let n = walker.nextNode(); n; n = walker.nextNode()) last = n;
        const r = document.createRange(); r.setStart(last, last.nodeValue.length); r.collapse(true);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      }, [id]);
      await win.keyboard.press('Enter');
      await win.keyboard.type('Delta');
      t = await boxData(id);
      check('C: Enter after the last paragraph of a block box continues the list', t.text.endsWith('• Gamma\n• Delta'), JSON.stringify(t.text));
      await win.keyboard.press('Escape');

      // the stored text is still plain "• " text: search and export read it
      const found = await ed(async () => { const e = window.__app.active; return JSON.stringify(e.pageData(e.pages[0].id).texts.map((x) => x.text)); });
      check('C: the stored text uses the literal bullet prefix', found.includes('• Delta'), found);
    }

    // ---- D: keys inside a formula edited in place are not list keys ----
    if (on('D')) {
      const id = await newBox('• $x+1$ tail');
      await win.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
      await ed((tid) => { const e = window.__app.active; e.finishEditing(true); e.setTool('text'); e.editText(e.pages[0].id, tid); }, id);
      const box = win.locator(`.textbox[data-id="${id}"]`);
      const formula = box.locator('[data-x="rich-paste:math"]');
      await formula.locator('.katex-html').waitFor();
      const r = await formula.boundingBox();
      await win.mouse.click(r.x + r.width - 3, r.y + r.height / 2);
      const field = formula.locator('math-field');
      await field.waitFor();
      await win.waitForFunction(() => document.activeElement && document.activeElement.tagName === 'MATH-FIELD');
      await win.keyboard.press('Home');
      await win.keyboard.press('Backspace');
      await win.keyboard.press('Enter');
      await field.waitFor({ state: 'detached' });
      await win.keyboard.press('Escape');
      await win.waitForTimeout(300);
      const t = await boxData(id);
      check('D: Backspace / Enter inside a formula being edited do not touch the paragraph\'s bullet', t.text.startsWith('• ') && !t.text.includes('\n'), JSON.stringify(t.text));
    }

    // ---- E: the bar gets out of the way of a growing box while the pointer rests on it ----
    if (on('E')) {
      const editAtEnd = async (tid) => {
        await ed((x) => { const e = window.__app.active; e.finishEditing(true); e.setTool('text'); e.editText(e.pages[0].id, x); }, tid);
        await win.waitForTimeout(250);
        await ed((x) => { const el = document.querySelector(`.textbox[data-id="${x}"]`); el.focus(); const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }, tid);
      };
      const id = await newBox('Short line');
      await sizeField.waitFor();
      const up = step('Increase size');
      const b = await up.boundingBox();
      await win.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 4 });
      await win.waitForTimeout(150);
      await win.mouse.down(); await win.mouse.up();
      await win.waitForTimeout(150);
      await editAtEnd(id);
      for (let i = 0; i < 6; i++) { await win.keyboard.press('Enter'); await win.keyboard.type('More text on a new line'); }
      await win.waitForTimeout(400);
      const overlap = await ed((tid) => {
        const bar = document.querySelector('.text-bar').getBoundingClientRect();
        const box = document.querySelector(`.textbox-wrap[data-id="${tid}"]`).getBoundingClientRect();
        const w = Math.min(box.right, bar.right) - Math.max(box.left, bar.left), h = Math.min(box.bottom, bar.bottom) - Math.max(box.top, bar.top);
        return w > 0 && h > 0 ? Math.round(h) : 0;
      }, id);
      check('E: typing with the pointer left on the bar: the bar does not cover the growing box', overlap === 0, `bar and box overlap by ${overlap}px`);
      await win.keyboard.press('Escape');
    }

    // ---- F: the lines of a plain box are paragraphs for Enter ----
    if (on('F')) {
      const editAtEnd = async (tid) => {
        await ed((x) => { const e = window.__app.active; e.finishEditing(true); e.setTool('text'); e.editText(e.pages[0].id, x); }, tid);
        await win.waitForTimeout(250);
        await ed((x) => { const el = document.querySelector(`.textbox[data-id="${x}"]`); el.focus(); const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }, tid);
      };
      const id = await newBox('• alpha\nbeta');
      await ed((tid) => { const e = window.__app.active; e.finishEditing(true); e.setTool('text'); e.editText(e.pages[0].id, tid); }, id);
      await win.waitForTimeout(250);
      await ed((tid) => { const el = document.querySelector(`.textbox[data-id="${tid}"]`); el.focus(); const r = document.createRange(); r.setStart(el.firstChild, 7); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }, id);
      await win.keyboard.press('Enter');
      await win.keyboard.type('x');
      let t = await boxData(id);
      const dom = await ed((x) => document.querySelector(`.textbox[data-id="${x}"]`).innerHTML, id);
      check('F: Enter at the end of "• alpha" in a two-line box: the new paragraph is its own block, the next line is not pulled into it', t.text === '• alpha\n• x\nbeta' && !/• x<br>/.test(dom), JSON.stringify([t.text, dom]));
      await ed((tid) => { const el = document.querySelector(`.textbox[data-id="${tid}"]`); const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let last; for (let n = w.nextNode(); n; n = w.nextNode()) last = n; const r = document.createRange(); r.setStart(last, last.nodeValue.length); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }, id);
      await win.keyboard.press('Enter');
      await win.keyboard.type('y');
      t = await boxData(id);
      check('F: Enter at the end of the unbulleted line "beta" starts an unbulleted paragraph', t.text === '• alpha\n• x\nbeta\ny', JSON.stringify(t.text));
      await win.keyboard.press('Escape');
      const id2 = await newBox('• one\ntwo');
      await editAtEnd(id2);
      await win.keyboard.press('Enter');
      t = await boxData(id2);
      check('F: Enter at the end of the last line of a plain box adds no bullet to a non-bulleted line', t.text === '• one\ntwo\n', JSON.stringify(t.text));
      await win.keyboard.press('Escape');
    }

    // ---- G: Enter / Backspace keep the rest of the box as it is, and undo restores it ----
    if (on('G')) {
      const html0 = (id) => ed((x) => document.querySelector(`.textbox[data-id="${x}"]`).innerHTML, id);
      // A box with `text` (plain) or `html`, edited, the caret placed by `place(el)` in the page.
      const editBox = async (text, html, place) => {
        const id = await newBox(text.replace(/\n/g, ' ') || 'placeholder');
        await ed(([tid, tx, h]) => {
          const e = window.__app.active, pid = e.pages[0].id, before = e.pageData(pid);
          e.commit(pid, before, { ...before, texts: before.texts.map((t) => {
            if (t.id !== tid) return t;
            const n = { ...t, text: tx };
            if (h) n.html = h; else delete n.html;
            return n;
          }) });
          e.finishEditing(true);
          e.setTool('text');
          e.editText(pid, tid);
        }, [id, text, html]);
        await win.waitForTimeout(200);
        await ed(([tid, fn]) => {
          const el = document.querySelector(`.textbox[data-id="${tid}"]`);
          el.focus();
          const [node, off] = new Function('el', fn)(el);
          const r = document.createRange(); r.setStart(node, off); r.collapse(true);
          const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        }, [id, `return (${place})(el);`]);
        return id;
      };
      const endOf = (word) => `(el) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { const at = n.nodeValue.indexOf(${JSON.stringify(word)}); if (at >= 0) return [n, at + ${word.length}]; } }`;
      const startOf = (word) => `(el) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { const at = n.nodeValue.indexOf(${JSON.stringify(word)}); if (at >= 0) return [n, at]; } }`;
      const stored = async (id) => { const t = await boxData(id); return { text: t.text, html: t.html }; };
      const reopen = async (id) => {
        await ed((tid) => { const e = window.__app.active; e.finishEditing(true); e.setTool('text'); e.editText(e.pages[0].id, tid); }, id);
        await win.waitForTimeout(150);
      };

      // finding 1: a blank line stays one blank line
      let id = await editBox('• a\n\nb', '', endOf('• a'));
      await win.keyboard.press('Enter');
      let t = await stored(id);
      check('G: Enter after "• a" in "• a\\n\\nb" adds one bulleted line, the blank line stays one line', t.text === '• a\n• \n\nb', JSON.stringify(t));
      await win.keyboard.type('c');
      await reopen(id);
      await ed((tid) => { const el = document.querySelector(`.textbox[data-id="${tid}"]`); el.focus(); const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }, id);
      await win.keyboard.type('d');
      t = await stored(id);
      check('G: …and after editing it again the box still has exactly one blank line', t.text === '• a\n• c\n\nbd', JSON.stringify(t));
      await win.keyboard.press('Escape');

      id = await editBox('• a\n\n\nb', '', endOf('• a'));
      await win.keyboard.press('Enter');
      await win.keyboard.press('Control+z');
      t = await stored(id);
      check('G: Enter then one Ctrl+Z on "• a\\n\\n\\nb" gives back exactly that text', t.text === '• a\n\n\nb' && t.html === undefined, JSON.stringify(t));
      await win.keyboard.press('Control+z');
      t = await stored(id);
      check('G: a second Ctrl+Z adds no blank lines either', t.text === '• a\n\n\nb', JSON.stringify(t));
      await win.keyboard.press('Escape');

      id = await editBox('• a\n\nb', '', `(el) => [el.firstChild, 2]`);
      await win.keyboard.press('Backspace');
      t = await stored(id);
      check('G: Backspace after the bullet of "• a\\n\\nb" removes just the bullet', t.text === 'a\n\nb', JSON.stringify(t));
      await win.keyboard.press('Escape');

      id = await editBox('a', '', endOf('a'));
      await win.keyboard.press('Enter');
      await win.keyboard.press('Enter');
      await win.keyboard.type('b');
      t = await stored(id);
      check('G: typing a, Enter, Enter, b in a plain box stores three lines', t.text === 'a\n\nb', JSON.stringify(t));
      await win.keyboard.press('Escape');

      // finding 2: the caret between the box's own children, before a line break
      id = await editBox('• a\n• b', '<b>• a</b><br>• b', `(el) => [el, 1]`);
      await win.keyboard.press('Enter');
      await win.keyboard.type('Z');
      t = await stored(id);
      check('G: Enter with the caret right after a bold "• a" (before the <br>) puts the new bullet under it', t.text === '• a\n• Z\n• b', JSON.stringify(t));
      await win.keyboard.press('Escape');

      // (a formula at the end of a loose line, the caret right after it – before the <br>)
      id = await editBox('• $x+1$\n• b', '• <span data-x="rich-paste:math" data-v="x+1">$x+1$</span><br>• b', `(el) => [el, el.childNodes.length]`);
      await win.locator(`.textbox[data-id="${id}"] [data-x="rich-paste:math"] .katex-html`).waitFor();
      await ed((tid) => {
        const el = document.querySelector(`.textbox[data-id="${tid}"]`);
        const f = el.querySelector('[data-x="rich-paste:math"]');
        el.focus();
        const r = document.createRange(); r.setStartAfter(f); r.collapse(true);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      }, id);
      await win.keyboard.press('Enter');
      await win.keyboard.type('Z');
      t = await stored(id);
      check('G: Enter right after a formula at the end of a bulleted line (before the <br>) puts the new bullet under it', t.text === '• $x+1$\n• Z\n• b', JSON.stringify(t));
      await win.keyboard.press('Escape');

      // caret at the start, middle and end of a line; inside <b>; empty box
      id = await editBox('• one\n• two\nend', '', startOf('• two'));
      await win.keyboard.press('Enter');
      await win.keyboard.type('Z');
      t = await stored(id);
      check('G: Enter at the start of a bulleted line puts an empty bullet above it, the caret stays on the line', t.text === '• one\n• \n• Ztwo\nend', JSON.stringify(t));
      await win.keyboard.press('Escape');
      id = await editBox('• one\n• two\nend', '', endOf('• t'));
      await win.keyboard.press('Enter');
      await win.keyboard.type('Z');
      t = await stored(id);
      check('G: Enter in the middle of a bulleted plain line splits only that line', t.text === '• one\n• t\n• Zwo\nend', JSON.stringify(t));
      await win.keyboard.press('Escape');
      id = await editBox('• one\n• two', '<div><b>• one</b></div><div>• two</div>', endOf('• one'));
      await win.keyboard.press('Enter');
      await win.keyboard.type('Z');
      t = await stored(id);
      check('G: Enter at the end of a bold bulleted block adds a bulleted block under it', t.text === '• one\n• Z\n• two', JSON.stringify(t));
      await win.keyboard.press('Escape');
      id = await editBox('', '', `(el) => [el, 0]`);
      await win.keyboard.press('Enter');
      await win.keyboard.type('Z');
      t = await stored(id);
      check('G: Enter in an empty box is an ordinary Enter', t.text === '\nZ', JSON.stringify(t));
      await win.keyboard.press('Escape');

      // finding 3: typing before the Enter stays undoable on its own
      id = await editBox('• a\nb', '', endOf('• a'));
      await win.keyboard.type('xyz');
      await win.keyboard.press('Enter');
      t = await stored(id);
      check('G: (Enter after typing continues the list)', t.text === '• axyz\n• \nb', JSON.stringify(t));
      await win.keyboard.press('Control+z');
      t = await stored(id);
      check('G: one Ctrl+Z after Enter undoes only the Enter', t.text === '• axyz\nb', JSON.stringify(t));
      for (let i = 0; i < 3 && t.text !== '• a\nb'; i++) { // (typing may undo in one or more steps)
        await win.keyboard.press('Control+z');
        t = await stored(id);
      }
      check('G: further Ctrl+Z undo the typing before it', t.text === '• a\nb', JSON.stringify(t));
      await win.keyboard.press('Escape');

      // finding 4: undo restores the markup, too
      for (const [html, text, place] of [
        ['<b>• a</b><br>• b', '• a\n• b', endOf('• a')],
        ['<div><b>• a</b></div><div>• b</div>', '• a\n• b', endOf('• a')],
      ]) {
        id = await editBox(text, html, place);
        const dom = await html0(id);
        await win.keyboard.press('Enter');
        await win.keyboard.press('Control+z');
        t = await stored(id);
        check(`G: Enter + one Ctrl+Z in ${html} restores the stored text and markup`, t.text === text && t.html === html && await html0(id) === dom, JSON.stringify([t, await html0(id)]));
        await win.keyboard.press('Escape');
      }

      // lines without a bullet are left to the browser: Enter there changes nothing else
      id = await editBox('plain\n• b', '', endOf('plain'));
      const before = await html0(id);
      await win.keyboard.press('Enter');
      t = await stored(id);
      check('G: Enter at the end of a line without a bullet adds no bullet', t.text === 'plain\n\n• b', JSON.stringify([t, before, await html0(id)]));
      await win.keyboard.press('Escape');

      // the stored text of a plain box is what the browser's innerText gave before – except
      // that an empty block line counts once
      id = await editBox('x', '', `(el) => [el, 0]`);
      const parity = await ed((tid) => {
        const e = window.__app.active, pid = e.pages[0].id;
        const el = document.querySelector(`.textbox[data-id="${tid}"]`);
        const same = ['a', 'a\nb', 'a\n', 'a\n\n', 'a\n\nb', '\na', 'a<br>b', 'a<br>', 'a<br><br>', '<br>', 'a<div>b</div>', '<div>a</div><div>b</div>',
          'a<div><br></div>', '<div>a</div><div><br></div>', '<div><br></div>', '<div>a<br>b</div>', 'a&nbsp;b', 'a  b', 'x<span style="color:red">y</span>z',
          '<div><div>a</div><div>b</div></div>', 'a<div>b<div>c</div>d</div>', 'a\tb'];
        const fixed = [['<div>a</div><div><br></div><div>b</div>', 'a\n\nb'], ['a<div><br></div><div>b</div>', 'a\n\nb'], ['<div><br></div><div>a</div>', '\na'], ['<div>a</div><div><br></div><div><br></div>', 'a\n\n']];
        const textOf = (h) => { el.innerHTML = h; e.syncTextFromDom(pid, tid, el); return e.pageData(pid).texts.find((t) => t.id === tid).text; };
        const bad = [];
        for (const h of same) { el.innerHTML = h; const old = (el.innerText || '').replace(/\n$/, ''); const now = textOf(h); if (now !== old) bad.push([h, old, now]); }
        for (const [h, want] of fixed) { const now = textOf(h); if (now !== want) bad.push([h, want, now]); }
        el.innerHTML = 'x'; e.syncTextFromDom(pid, tid, el);
        return bad;
      }, id);
      check('G: a plain box stores the text innerText gave, but an empty line typed with Enter counts once', parity.length === 0, JSON.stringify(parity));
      await win.keyboard.press('Escape');

      // a table cell: a blank line is one line
      const tableId = await ed(async () => {
        const e = window.__app.active;
        await e.pasteData({ text: 'c1\tc2\nc3\tc4', html: '', files: [] });
        const d = e.pageData(e.pages[0].id);
        return d.items.at(-1).id;
      });
      await ed((tid) => { const e = window.__app.active; e.finishEditing(true); e.editCell(e.pages[0].id, tid, 0, 0); const td = document.activeElement; const r = document.createRange(); r.selectNodeContents(td); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }, tableId);
      await win.keyboard.press('Enter');
      await win.keyboard.press('Enter');
      await win.keyboard.type('x');
      await win.keyboard.press('Escape');
      const cell = await ed((tid) => { const e = window.__app.active; return e.pageData(e.pages[0].id).items.find((x) => x.id === tid).cells[0][0].t; }, tableId);
      check('G: Enter, Enter, x in a table cell stores three lines', cell === 'c1\n\nx', JSON.stringify(cell));
    }

    // ---- L: list levels and numbers ----
    if (on('L')) {
      const numButton = win.locator('.text-bar').getByRole('button', { name: 'Numbered list', exact: true });
      const listButton = win.locator('.text-bar').getByRole('button', { name: 'Bullet list', exact: true });
      const startEdit = async (id) => {
        await ed((tid) => { const e = window.__app.active; e.finishEditing(true); e.setTool('text'); e.editText(e.pages[0].id, tid); }, id);
        await win.waitForTimeout(150);
      };
      const caretAtEnd = (tid) => ed((x) => {
        const el = document.querySelector(`.textbox[data-id="${x}"]`);
        el.focus();
        const r = document.createRange(); r.selectNodeContents(el); r.collapse(false);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      }, tid);
      // the caret at the end (or start) of `word`; with `to`: a selection from there to the end of `to`
      const place = (tid, word, { start = false, to = null } = {}) => ed(([x, w, st, t2]) => {
        const el = document.querySelector(`.textbox[data-id="${x}"]`);
        el.focus();
        const find = (s) => { const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let n = tw.nextNode(); n; n = tw.nextNode()) { const at = n.nodeValue.indexOf(s); if (at >= 0) return [n, at]; } return null; };
        const a = find(w);
        if (!a) return false;
        const r = document.createRange();
        r.setStart(a[0], st ? a[1] : a[1] + w.length);
        if (t2) { const b = find(t2); r.setEnd(b[0], b[1] + t2.length); } else r.collapse(true);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        window.__app.active.textBar.update();
        return true;
      }, [tid, word, start, to]);
      const stored = async (id) => { const t = await boxData(id); return { text: t.text, html: t.html || '' }; };
      const levels = (id) => ed((x) => [...document.querySelectorAll(`.textbox[data-id="${x}"] div`)].map((d) => Number(d.dataset.li || 0)), id);
      // Ctrl+Z until the box reads `text` (typing may undo in one or more steps) -> how many, or -1
      const undoUntil = async (id, text, max = 8) => {
        let n = 0;
        for (; n < max && (await boxData(id)).text !== text; n++) await win.keyboard.press('Control+z');
        return (await boxData(id)).text === text ? n : -1;
      };

      // the numbered list button, Enter continues the numbers
      const id = await newBox('Apples');
      await startEdit(id);
      await caretAtEnd(id);
      await numButton.click();
      check('L: the numbered list button numbers the paragraph', (await stored(id)).text === '1. Apples', JSON.stringify(await stored(id)));
      check('L: the numbered list button shows it is on (and the bullet button off)', await numButton.evaluate((b) => b.classList.contains('active')) && !(await listButton.evaluate((b) => b.classList.contains('active'))));
      await caretAtEnd(id);
      for (const w of ['Pears', 'Plums', 'Figs']) { await win.keyboard.press('Enter'); await win.keyboard.type(w); }
      let t = await stored(id);
      check('L: Enter continues with the next number', t.text === '1. Apples\n2. Pears\n3. Plums\n4. Figs', JSON.stringify(t));

      // Tab / Shift+Tab, numbers per level, one undo step with the numbers
      await place(id, 'Plums');
      await win.keyboard.press('Tab');
      t = await stored(id);
      check('L: Tab moves the item one level deeper, each level counts on its own', t.text === '1. Apples\n2. Pears\na. Plums\n3. Figs' && t.html.includes('<div data-li="2">a. Plums</div>'), JSON.stringify(t));
      check('L: the caret stays in the item after Tab', await ed(() => getSelection().anchorNode.textContent.includes('Plums')));
      await win.keyboard.type(' ripe');
      t = await stored(id);
      check('L: typing goes on where the caret was', t.text === '1. Apples\n2. Pears\na. Plums ripe\n3. Figs', JSON.stringify(t));
      const typingSteps = await undoUntil(id, '1. Apples\n2. Pears\na. Plums\n3. Figs');
      check('L: Ctrl+Z undoes the typing after the Tab first', typingSteps > 0, JSON.stringify(await stored(id)));
      await win.keyboard.press('Control+z');
      t = await stored(id);
      check('L: one more Ctrl+Z undoes the level and the numbers together', t.text === '1. Apples\n2. Pears\n3. Plums\n4. Figs' && JSON.stringify(await levels(id)) === '[1,1,1,1]', JSON.stringify([t, await levels(id)]));
      await win.keyboard.press('Control+y');
      t = await stored(id);
      check('L: Ctrl+Y redoes it', t.text === '1. Apples\n2. Pears\na. Plums\n3. Figs' && JSON.stringify(await levels(id)) === '[1,1,2,1]', JSON.stringify([t, await levels(id)]));
      for (let i = 0; i < typingSteps; i++) await win.keyboard.press('Control+y');
      t = await stored(id);
      check('L: …and Ctrl+Y again the typing', t.text === '1. Apples\n2. Pears\na. Plums ripe\n3. Figs', JSON.stringify(t));
      await place(id, 'ripe');
      await win.keyboard.press('Shift+Tab');
      t = await stored(id);
      check('L: Shift+Tab moves it back up', t.text === '1. Apples\n2. Pears\n3. Plums ripe\n4. Figs', JSON.stringify(t));

      // Enter on an empty item: one level up, at level 1 the list ends
      await place(id, 'Figs');
      await win.keyboard.press('Enter');
      await win.keyboard.press('Tab');
      t = await stored(id);
      check('L: Enter then Tab: an empty item one level deeper', t.text.endsWith('4. Figs\na. '), JSON.stringify(t));
      await win.keyboard.press('Enter');
      t = await stored(id);
      check('L: Enter on an empty item of level 2 moves it to level 1', t.text.endsWith('4. Figs\n5. ') && (await levels(id)).at(-1) === 1, JSON.stringify(t));
      await win.keyboard.press('Enter');
      t = await stored(id);
      check('L: Enter on an empty item of level 1 ends the list', t.text === '1. Apples\n2. Pears\n3. Plums ripe\n4. Figs\n', JSON.stringify(t));
      await win.keyboard.type('After the list');
      t = await stored(id);
      check('L: what is typed after it is a plain paragraph', t.text.endsWith('\nAfter the list') && (await levels(id)).at(-1) === 0, JSON.stringify([t, await levels(id)]));

      // Enter in the middle renumbers the rest; one Ctrl+Z restores text and markup
      const dom0 = await ed((x) => document.querySelector(`.textbox[data-id="${x}"]`).innerHTML, id);
      const s0 = await stored(id);
      await place(id, 'Apples');
      await win.keyboard.press('Enter');
      t = await stored(id);
      check('L: Enter in the middle of a list renumbers what follows', t.text.startsWith('1. Apples\n2. \n3. Pears\n4. Plums ripe\n5. Figs'), JSON.stringify(t));
      await win.keyboard.press('Control+z');
      t = await stored(id);
      check('L: one Ctrl+Z undoes the new item and the new numbers', t.text === s0.text && t.html === s0.html && await ed((x) => document.querySelector(`.textbox[data-id="${x}"]`).innerHTML, id) === dom0, JSON.stringify(t));

      // deleting an item renumbers; one Ctrl+Z brings both back
      await place(id, 'Apples', { to: 'Pears' });
      await win.keyboard.press('Backspace');
      t = await stored(id);
      check('L: deleting an item renumbers the rest', t.text.startsWith('1. Apples\n2. Plums ripe\n3. Figs'), JSON.stringify(t));
      await win.keyboard.press('Control+z');
      t = await stored(id);
      check('L: one Ctrl+Z restores the item and its numbers', t.text === s0.text, JSON.stringify(t));

      // several selected items move together; bullets get the glyph of their level
      await place(id, 'Pears', { start: true, to: 'Plums' });
      await listButton.click();
      t = await stored(id);
      check('L: the bullet button turns the selected numbered items into bullets', t.text.startsWith('1. Apples\n• Pears\n• Plums ripe\n1. Figs'), JSON.stringify(t));
      await place(id, 'Pears', { start: true, to: 'Plums' });
      await win.keyboard.press('Tab');
      t = await stored(id);
      check('L: Tab on several selected items moves them all', t.text.startsWith('1. Apples\n◦ Pears\n◦ Plums ripe\n2. Figs'), JSON.stringify(t));
      await win.keyboard.press('Shift+Tab');
      await win.keyboard.press('Shift+Tab');
      t = await stored(id);
      check('L: Shift+Tab at level 1 stays at level 1', t.text.startsWith('1. Apples\n• Pears\n• Plums ripe\n1. Figs'), JSON.stringify(t));
      await place(id, 'Pears');
      await win.keyboard.press('Tab');
      await win.keyboard.press('Escape');
      await ed((tid) => { const e = window.__app.active; e.finishEditing(true); e.applyHeading({ pageId: e.pages[0].id, ids: [tid], editing: false }, 2); }, id);
      t = await stored(id);
      check('L: a heading on a list box keeps its levels and markers', t.html.includes('data-heading="2"') && t.html.includes('<div data-li="2">') && t.text.startsWith('1. Apples\n◦ Pears\n• Plums ripe'), JSON.stringify(t));
      await ed(() => window.__app.active.undo());

      // "1. text" typed in a plain paragraph, Enter: a numbered list
      const id2 = await newBox('Shopping');
      await startEdit(id2);
      await caretAtEnd(id2);
      await win.keyboard.press('Enter');
      await win.keyboard.type('1. Milk');
      await win.keyboard.press('Enter');
      await win.keyboard.type('Bread');
      t = await stored(id2);
      check('L: "1. " typed at the start of a paragraph and Enter continue with "2. "', t.text === 'Shopping\n1. Milk\n2. Bread' && t.html.includes('data-li="1"'), JSON.stringify(t));
      const undone = await undoUntil(id2, 'Shopping\n1. Milk\n2. ');
      await win.keyboard.press('Control+z');
      t = await stored(id2);
      check('L: Ctrl+Z after the typing takes back that Enter and the list in one step', undone >= 0 && t.text === 'Shopping\n1. Milk' && !t.html.includes('data-li'), JSON.stringify(t));
      await win.keyboard.press('Escape');

      // a box from before: Enter on a plain line wraps it in a block; the bullets after it still continue
      const id3 = await newBox('x\n• one');
      await startEdit(id3);
      await place(id3, 'x');
      await win.keyboard.press('Enter');
      await win.keyboard.type('y');
      await place(id3, 'one');
      await win.keyboard.press('Enter');
      await win.keyboard.type('two');
      t = await stored(id3);
      check('L: in an older plain box the bullet continues after a native Enter on a plain line', t.text === 'x\ny\n• one\n• two', JSON.stringify([t, await ed((x) => document.querySelector(`.textbox[data-id="${x}"]`).innerHTML, id3)]));
      await win.keyboard.press('Escape');

      // Tab in a table cell still moves to the next cell
      const tableId = await ed(async () => {
        const e = window.__app.active;
        await e.pasteData({ text: 'k1\tk2\nk3\tk4', html: '', files: [] });
        return e.pageData(e.pages[0].id).items.at(-1).id;
      });
      await ed((tid) => { const e = window.__app.active; e.finishEditing(true); e.editCell(e.pages[0].id, tid, 0, 0); }, tableId);
      await win.keyboard.press('Tab');
      await win.waitForTimeout(150);
      check('L: Tab in a table cell moves to the next cell', await ed(() => document.activeElement && document.activeElement.textContent === 'k2'), await ed(() => document.activeElement && document.activeElement.outerHTML.slice(0, 80)));
      await win.keyboard.press('Escape');

      // hanging indent: the editor and the PDF start the lines at the same places (the box alone on its page)
      const fsz = 20;
      const html = '<div data-li="1">1. Short</div><div data-li="2">a. A second level item that is long enough to wrap onto more lines</div>';
      const id4 = await newBox('placeholder');
      await ed(([tid, h, f]) => {
        const e = window.__app.active, pid = e.pages[0].id, before = e.pageData(pid);
        e.commit(pid, before, { ...before, items: [], texts: before.texts.filter((x) => x.id === tid).map((x) => (x.id === tid ? { ...x, html: h, text: '1. Short\na. A second level item that is long enough to wrap onto more lines', w: 260, fs: f, ff: 'sans', aw: false, x: 60, y: 500 } : x)) });
        e.finishEditing(true);
      }, [id4, html, fsz]);
      await win.waitForTimeout(300);
      const onScreen = await ed((tid) => {
        const el = document.querySelector(`.textbox[data-id="${tid}"]`);
        const zoom = window.__app.active.viewer.zoom;
        const starts = [];
        for (const div of el.querySelectorAll('div')) {
          const r = document.createRange(); r.selectNodeContents(div);
          const tops = new Map();
          for (const q of r.getClientRects()) { if (q.width < 1) continue; const k = Math.round(q.top); tops.set(k, Math.min(tops.get(k) ?? Infinity, q.left)); }
          for (const k of [...tops.keys()].sort((a, b) => a - b)) starts.push(tops.get(k) / zoom);
        }
        return starts.map((x) => x - starts[0]);
      }, id4);
      const file = path.join(tmp, 'lists.pdf');
      await ed(async (f) => { const e = window.__app.active; await e.flush(); await window.api.exportTo(e.rel, [e.pages[0].id], f); }, file);
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), disableFontFace: true }).promise;
      const pdfPage = await doc.getPage(1);
      const pageH = pdfPage.getViewport({ scale: 1 }).height;
      const content = await pdfPage.getTextContent();
      const rows = [];
      for (const it of content.items) {
        if (!it.str.trim()) continue;
        const y = pageH - it.transform[5], x0 = it.transform[4];
        if (x0 < 0) continue;
        let row = rows.find((r) => Math.abs(r.y - y) < fsz * 0.4);
        if (!row) rows.push(row = { y, x: Infinity, s: '' });
        row.x = Math.min(row.x, it.transform[4]); row.s += it.str;
      }
      const listRows = rows.sort((a, b) => a.y - b.y);
      const inPdf = listRows.map((r) => r.x - listRows[0].x);
      const same = inPdf.length === onScreen.length && inPdf.every((v, i) => Math.abs(v - onScreen[i]) < 1.5);
      check('L: a level indents the item and its wrapped lines hang after the marker – the same in the editor and the PDF',
        same && onScreen.length >= 3 && Math.abs(onScreen[1] - 1.5 * fsz) < 1.5 && onScreen[2] > onScreen[1] + 5,
        JSON.stringify({ onScreen: onScreen.map(Math.round), inPdf: inPdf.map(Math.round) }));
    }

    // ---- H: a touch on the text bar does not let it slide away at once ----
    if (on('H')) {
      await newBox('Touch target');
      await sizeField.waitFor();
      const held = await ed(() => {
        const bar = document.querySelector('.text-bar'), tb = window.__app.active.textBar;
        bar.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
        bar.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', bubbles: true }));
        bar.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'touch' }));
        const touch = tb.pressed;
        bar.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
        return [touch, tb.pressed];
      });
      check('H: the bar stays put after a touch lifts (touch pointerleave is ignored), a mouse leaving releases it', held[0] === true && held[1] === false, JSON.stringify(held));
      await win.keyboard.press('Escape');
    }
  } catch (err) {
    errors.push('script: ' + (err && err.stack || err));
  } finally {
    await app.close().catch(() => {});
  }
  finish(errors);
})();
