// Run after npm run build: node test/e2e/contents.js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { PDFDocument, PDFName, PDFString } = require('pdf-lib');
const { launch } = require('./harness/app');
const { check, errors, finish } = require('./harness/report');

async function makePdf(file, count, title, named) {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < count; i++) pdf.addPage();
  const { context } = pdf;
  const outlines = context.nextRef();
  const destination = [pdf.getPage(count - 1).ref, PDFName.of('Fit')];
  if (named) pdf.catalog.set(PDFName.of('Dests'), context.obj({ chapter: destination }));
  const item = context.register(context.obj({
    Title: PDFString.of(title), Parent: outlines, Dest: named ? PDFName.of('chapter') : destination,
  }));
  context.assign(outlines, context.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  pdf.catalog.set(PDFName.of('Outlines'), outlines);
  fs.writeFileSync(file, await pdf.save());
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-contents-'));
  const screenshot = process.env.STUDYNOTES_CONTENTS_SCREENSHOT || path.join(tmp, 'contents.png');
  let app;
  try {
    const first = path.join(tmp, 'Course.pdf'), second = path.join(tmp, 'Appendix.pdf');
    await makePdf(first, 3, 'Course outline', false);
    await makePdf(second, 2, 'Appendix outline', true);
    const session = await launch({ tmp });
    ({ app } = session);
    const { win, ed } = session;
    win.setDefaultTimeout(12000);
    const rel = await ed(async (file) => {
      const [id] = await window.api.importFiles('', [file]);
      await window.__app.openNotebook(id);
      return id;
    }, first);
    const toolbar = win.getByRole('toolbar', { name: 'Text formatting' });
    const currentPage = (index) => win.waitForFunction((i) => window.__app.active?.viewer.currentIndex === i, index);
    async function addHeading(index, title, level) {
      await ed((i) => window.__app.active.viewer.scrollToPage(i), index);
      await currentPage(index);
      const id = await ed(async ({ title, index, level }) => {
        const editor = window.__app.active;
        const text = level === 1 ? 'Body paragraph\n' + title : 'Body paragraph';
        await editor.pasteData({ text, html: '', files: [] });
        const pageId = editor.pages[index].id;
        const box = editor.pageData(pageId).texts.at(-1);
        editor.editText(pageId, box.id);
        return box.id;
      }, { title, index, level });
      const box = win.locator(`.textbox[data-id="${id}"]`);
      await box.evaluate((el) => {
        const range = document.createRange();
        range.setStart(el.firstChild, el.firstChild.length);
        range.collapse(true);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
      if (level === 2) {
        await win.keyboard.press('Enter');
        await win.keyboard.insertText(title);
      }
      const button = toolbar.getByRole('button', { name: `Heading ${level}`, exact: true });
      await button.click();
      await box.locator(`[data-heading="${level}"]`).waitFor();
      check(`H${level} applies only to the caret paragraph and marks the toolbar toggle`,
        await box.locator(`[data-heading="${level}"]`).textContent() === title && await button.getAttribute('aria-pressed') === 'true');
      await button.click();
      check(`H${level} can be toggled off without losing the text`, await box.locator('[data-heading]').count() === 0 && (await box.textContent()).includes(title));
      await button.click();
      await ed(() => window.__app.active.finishEditing(true));
    }

    await addHeading(0, 'Chapter One', 1);
    await ed(() => window.__app.active.viewer.scrollToPage(1));
    await currentPage(1);
    const multiId = await ed(async () => {
      const editor = window.__app.active;
      const pageId = editor.pages[1].id;
      await editor.pasteData({ text: 'First\nSecond\nUnselected', html: '', files: [] });
      const box = editor.pageData(pageId).texts.at(-1);
      editor.editText(pageId, box.id);
      return box.id;
    });
    const multiBox = win.locator(`.textbox[data-id="${multiId}"]`);
    await multiBox.evaluate((el) => {
      const range = document.createRange();
      range.setStart(el.firstChild, 2);
      range.setEnd(el.firstChild, el.firstChild.textContent.indexOf('Unselected'));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    const h3 = toolbar.getByRole('button', { name: 'Heading 3', exact: true });
    await h3.click();
    check('H3 applies to all selected paragraphs and excludes a paragraph starting at the selection end',
      JSON.stringify(await multiBox.locator('[data-heading="3"]').allTextContents()) === '["First","Second"]');
    await h3.click();
    await ed(() => window.__app.active.finishEditing(true));
    await addHeading(2, 'Worked Example', 2);
    const tab = win.getByRole('button', { name: 'Contents', exact: true });
    if (!(await tab.isVisible())) await win.getByRole('button', { name: 'Pages (Ctrl+Shift+B)' }).click();
    await tab.click();
    const row = (title) => win.locator('.contents-row', { has: win.getByText(title, { exact: true }) });
    await row('Course outline').waitFor();
    check('Contents shows the heading hierarchy and original page numbers',
      await row('Chapter One').locator('.contents-number').textContent() === '1' &&
      await row('Worked Example').locator('.contents-number').textContent() === '3' &&
      await win.locator('li[data-level="1"] li[data-level="2"]').count() >= 1);

    await row('Chapter One').click();
    await currentPage(0);
    await row('Worked Example').click();
    await currentPage(2);
    check('Clicking a heading moves to its page and flashes its position', await win.locator('.page .flash').count() > 0);
    await row('Chapter One').click();
    await currentPage(0);
    await win.getByRole('button', { name: 'Insert contents page' }).click();
    await win.getByRole('button', { name: 'Update contents page' }).waitFor();
    const linked = () => win.locator('.contents-link').filter({ hasText: 'Worked Example' });
    await linked().waitFor();
    check('The inserted page numbers include the new page itself', /\.{4,} 4$/.test(await linked().textContent()));
    await linked().click();
    await currentPage(3);
    check('A row on the inserted page jumps to the heading', true);

    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, second);
    await win.getByRole('button', { name: 'Add a PDF…' }).click();
    await win.getByRole('button', { name: 'Insert', exact: true }).click();
    await row('Appendix outline').waitFor();
    check('Both PDF groups have their own mapped outlines, including a named destination',
      await row('Course outline').locator('.contents-number').textContent() === '4' &&
      await row('Appendix outline').locator('.contents-number').textContent() === '6');
    await row('Appendix outline').click();
    await currentPage(5);

    await ed(() => {
      const editor = window.__app.active;
      editor.movePage(5, 2);
      editor.viewer.scrollToPage(1);
    });
    await currentPage(1);
    await win.getByRole('button', { name: 'Update contents page' }).click();
    await win.waitForFunction(() => [...document.querySelectorAll('.contents-link')].some((el) => /Worked Example .* 5$/.test(el.textContent)));
    check('Update incorporates a reordered page and the new PDF', /\.{4,} 5$/.test(await linked().textContent()) &&
      await win.locator('.contents-link').filter({ hasText: 'Appendix outline' }).count() === 1);
    await win.screenshot({ path: screenshot });
    console.log('Contents screenshot:', screenshot);

    const file = path.join(tmp, 'exported-notebook.pdf');
    await ed(async ([rel, file]) => {
      const editor = window.__app.active;
      await editor.flush();
      await window.api.exportTo(rel, null, file);
    }, [rel, file]);
    let text;
    try {
      text = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), disableFontFace: true }).promise;
      const pieces = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        pieces.push(content.items.map((item) => item.str || '').join(' '));
      }
      text = pieces.join('\n');
      await doc.destroy();
    }
    check('Exported PDF has both the source headings and the numbered contents page',
      (text.match(/Chapter One/g) || []).length === 2 &&
      (text.match(/Worked Example/g) || []).length === 2 && /Contents/.test(text) && /Worked Example\s+\.{4,}\s+5/.test(text));

    await ed(async (id) => {
      await window.__app.closeEditor(window.__app.active);
      await window.__app.openNotebook(id);
    }, rel);
    await tab.click();
    await row('Appendix outline').waitFor();
    check('Saved headings and PDF outlines survive reopening', await row('Worked Example').locator('.contents-number').textContent() === '5');
  } finally {
    if (app) await app.close();
  }
  finish(errors);
})().catch((error) => { console.error(error); process.exit(2); });
