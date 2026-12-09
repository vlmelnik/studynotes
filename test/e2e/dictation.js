// Dictation with the microphone (a fake microphone that plays a tone with
// pauses, and a fake speech model): the setup popover the first time, text
// phrase by phrase into a new text box on the page or the box being edited,
// and into the chat input; stop with a second click. Then, with long phrases,
// the text that shows while speaking: provisional until the pause, never saved.
// usage: xvfb-run -a -s "-screen 0 1600x1000x24" node test/e2e/dictation.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const { check, errors, finish } = require('./harness/report');
const { launch } = require('./harness/app');
const { chooseDropdown } = require('./harness/page');

function wav(file, speech = 1.5, quiet = 1.5) {
  // by default 1.5 s speech-like formant voice, 1.5 s quiet (the fake microphone plays it in a loop;
  // pure sine tones are rejected by Silero VAD, whereas formant-filtered glottal pulses trigger it)
  const sr = 16000, voiced = Math.round(sr * speech), n = voiced + Math.round(sr * quiet), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  const vowels = [
    [730, 80, 1090, 100, 2440, 120],
    [530, 60, 1840, 90, 2480, 120],
    [270, 50, 2290, 90, 3010, 120],
    [570, 70, 840, 80, 2410, 120],
    [660, 70, 1720, 90, 2410, 120],
    [440, 60, 1020, 80, 2240, 120],
  ];
  const samples = new Float32Array(voiced);
  let phase = 0, prevGlot = 0, seed = 42, peak = 0;
  const y1 = [0, 0, 0], y2 = [0, 0, 0];
  const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5);
  for (let i = 0; i < voiced; i++) {
    const t = i / sr;
    const f0 = 130 + 30 * Math.sin(2 * Math.PI * 1.7 * t) + 12 * Math.sin(2 * Math.PI * 4.3 * t);
    phase += f0 / sr;
    if (phase >= 1) phase -= 1;
    const glot = phase < 0.45 ? Math.sin(Math.PI * phase / 0.45) : 0;
    const dglot = (glot - prevGlot) + 0.04 * rnd();
    prevGlot = glot;
    const syll = 0.25 + 0.75 * Math.pow(Math.abs(Math.sin(Math.PI * 3.8 * t)), 0.45);
    const v = vowels[Math.floor(t * 4.5) % vowels.length];
    let x = dglot * syll;
    for (let k = 0; k < 3; k++) {
      const F = v[k * 2], B = v[k * 2 + 1];
      const r = Math.exp(-Math.PI * B / sr);
      const a1 = -2 * r * Math.cos(2 * Math.PI * F / sr);
      const a2 = r * r;
      const y = (1 + a1 + a2) * x - a1 * y1[k] - a2 * y2[k];
      y2[k] = y1[k]; y1[k] = y;
      x = y;
    }
    samples[i] = x;
    if (Math.abs(x) > peak) peak = Math.abs(x);
  }
  const scale = 12000 / (peak || 1);
  for (let i = 0; i < voiced; i++) b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(samples[i] * scale))), 44 + i * 2);
  fs.writeFileSync(file, b);
}

// every notebook file as it is on disk
function onDisk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).map((e) => (e.isDirectory() ? onDisk(path.join(dir, e.name)) : fs.readFileSync(path.join(dir, e.name), 'latin1'))).join('\n');
}

// ---- text while speaking: 5 s phrases; the live passes answer "zzprovisional words" ----
async function whileSpeaking() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-live-'));
  wav(path.join(tmp, 'long.wav'), 5, 2.5);
  const { app, win, ed } = await launch({
    tmp, env: { STUDYNOTES_SPEECH_FAKE: '1' },
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${path.join(tmp, 'long.wav')}`],
  });
  await win.waitForFunction(() => window.__app && document.querySelector('.library'));
  await ed(async () => {
    window.__app.settings.speech = { enabled: true, model: 'base' };
    const r = await window.api.createNotebook('', { title: 'Live', paper: 'lined', pageCount: 1 });
    await window.__app.openNotebook(r);
  });
  await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
  await app.evaluate(({ ipcMain }) => {
    globalThis.said = { live: 0, final: 0, noise: false };
    ipcMain.removeHandler('speech:transcribe');
    ipcMain.handle('speech:transcribe', (_e, _samples, opts) => {
      const s = globalThis.said;
      if (opts.live) {
        s.live++;
        // hold: the pass hangs until released, so no new pass redraws the words meanwhile
        if (s.hold) return new Promise((r) => { s.release = () => r({ text: 'zzprovisional words', language: 'russian' }); });
        return { text: 'zzprovisional words', language: 'russian' };
      }
      s.final++;
      return { text: s.noise ? '' : `final phrase ${s.final}.`, language: 'russian' };
    });
  });
  const mic = win.locator('.tb-right .mic-btn');
  const ghost = () => ed(() => document.querySelector('.dict-ghost')?.textContent ?? null);
  const boxText = () => ed(() => document.querySelector('.textbox')?.textContent ?? null);
  const data = () => ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id).texts.map((t) => t.text); });
  const waitGhost = () => win.waitForFunction(() => /zzprovisional/.test(document.querySelector('.dict-ghost')?.textContent || ''), null, { timeout: 25000 });
  const waitFinal = (n) => win.waitForFunction((n) => (document.querySelector('.textbox')?.textContent || '').includes(`final phrase ${n}.`) && !document.querySelector('.dict-ghost'), n, { timeout: 25000 });
  const stop = async () => { await mic.click(); await win.waitForFunction(() => !document.querySelector('.mic-btn.on'), null, { timeout: 15000 }); };

  await mic.click();
  await waitGhost();
  const during = await ed(() => ({
    ghost: document.querySelector('.dict-ghost').textContent,
    opacity: getComputedStyle(document.querySelector('.dict-prov')).opacity,
    box: document.querySelector('.textbox').textContent,
    undo: window.__app.active.undoStack.length,
  }));
  const finalsSoFar = await app.evaluate(() => globalThis.said.final);
  check('provisional words show during the phrase, lighter, before any final pass', during.ghost === 'zzprovisional words' && during.opacity === '0.5' && finalsSoFar === 0, JSON.stringify({ during, finalsSoFar }));
  await ed(() => window.__app.active.save());
  check('they are not in the text box, the undo history or the saved notebook', during.box === '' && during.undo === 0 && !onDisk(path.join(tmp, 'Library')).includes('zzprovisional'), JSON.stringify(during));

  await waitFinal(1);
  check('at the pause the final words replace them', await boxText() === 'final phrase 1.', await boxText());
  await waitGhost();
  check('the next phrase shows after the words already there', await ghost() === 'final phrase 1. zzprovisional words', await ghost());
  if (process.env.E2E_SHOT) await win.screenshot({ path: process.env.E2E_SHOT });
  await waitFinal(2);
  await stop();
  const both = 'final phrase 1. final phrase 2.';
  check('after stopping, only final words', JSON.stringify(await data()) === JSON.stringify([both]) && await ghost() === null, JSON.stringify(await data()));

  await win.keyboard.press('Control+z');
  const typedUndo = await boxText();
  await win.keyboard.press('Control+y');
  check('Ctrl+Z in the box takes back one phrase', typedUndo === 'final phrase 1.' && await boxText() === both, JSON.stringify([typedUndo, await boxText()]));
  const undoButton = win.getByRole('button', { name: 'Undo (Ctrl+Z)' });
  await undoButton.click();
  const one = await data();
  await undoButton.click();
  check('Undo takes back one phrase per step', JSON.stringify(one) === '["final phrase 1."]' && JSON.stringify(await data()) === '[]', JSON.stringify([one, await data()]));
  await win.getByRole('button', { name: /^Redo/ }).click();

  // into the middle of a text: the words show where they will be put
  await ed(() => {
    const e = window.__app.active;
    const t = e.pageData(e.pages[0].id).texts[0];
    e.editText(e.pages[0].id, t.id);
    const el = document.querySelector('.textbox');
    const r = document.createRange(); r.setStart(el.firstChild, 5); r.collapse(true);
    getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  await app.evaluate(() => { globalThis.said.final = 6; });
  await mic.click();
  await waitGhost();
  const mid = await ghost();
  await waitFinal(7);
  await stop();
  check('with the caret inside a text the words show and land there', mid === 'final zzprovisional words phrase 1.' && await boxText() === 'final final phrase 7. phrase 1.', JSON.stringify([mid, await boxText()]));
  await win.keyboard.press('Escape');

  // cancelled in the middle of a phrase
  const before = await data();
  await mic.click();
  await waitGhost();
  await ed(() => window.__app.dictation.stop({ discard: true }));
  await win.waitForFunction(() => !document.querySelector('.mic-btn.on'));
  const left = await ghost();
  await win.keyboard.press('Escape');
  await ed(() => window.__app.active.save());
  check('cancel in mid-phrase leaves nothing', left === null && JSON.stringify(await data()) === JSON.stringify(before) && !onDisk(path.join(tmp, 'Library')).includes('zzprovisional'), JSON.stringify([left, await data()]));

  // the recogniser hears no words in the phrase
  await app.evaluate(() => { globalThis.said.noise = true; globalThis.said.final = 0; });
  await mic.click();
  await waitGhost();
  await win.waitForFunction(() => !document.querySelector('.dict-ghost'), null, { timeout: 25000 });
  const heardNothing = await app.evaluate(() => globalThis.said.final);
  await stop();
  await win.keyboard.press('Escape');
  check('a phrase without words takes its provisional words with it', heardNothing > 0 && JSON.stringify(await data()) === JSON.stringify(before), JSON.stringify([heardNothing, await data()]));

  // switched off in the settings
  await app.evaluate(() => { globalThis.said.noise = false; globalThis.said.live = 0; globalThis.said.final = 0; });
  await ed(() => { window.__app.settings.speech.live = false; });
  await mic.click();
  await win.waitForFunction(() => [...document.querySelectorAll('.textbox')].some((el) => el.textContent === 'final phrase 1.'), null, { timeout: 25000 });
  await stop();
  await win.keyboard.press('Escape');
  const lives = await app.evaluate(() => globalThis.said.live);
  check('"Show text while speaking" off: no live passes, the text comes at the pause', lives === 0 && await ghost() === null, String(lives));

  await ed(() => { window.__app.settings.speech.live = true; });
  await app.evaluate(() => { globalThis.said.final = 20; });

  // the caret moves, the formatting changes: the words follow; the caret stays visible
  await ed(() => {
    const e = window.__app.active;
    e.addText(e.pages[0].id, { id: 'move', x: 60, y: 500, w: 300, fs: 14, c: '#1c1c1e', text: 'alpha beta', ff: 'carlito' });
    const el = document.querySelector('.textbox[data-id="move"]');
    el.focus();
    const r = document.createRange(); r.setStart(el.firstChild, 5); r.collapse(true);
    getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  await mic.click();
  await win.waitForFunction(() => /zzprovisional/.test(document.querySelector('.dict-ghost')?.textContent || ''), null, { timeout: 25000 });
  const caretAt = () => ed(() => {
    const g = document.querySelector('.dict-ghost');
    const c = g && g.querySelector('.dict-caret');
    const r = c && c.getBoundingClientRect();
    return { text: g && g.textContent, caretBefore: !!(c && c.nextSibling && c.nextSibling.classList && c.nextSibling.classList.contains('dict-prov')), visible: !!r && r.height > 5 };
  });
  // from here no live pass redraws the words: only the caret and format changes can
  await app.evaluate(() => { globalThis.said.hold = true; });
  const heldAt = await app.evaluate(() => globalThis.said.live);
  await new Promise((r) => setTimeout(r, 1500));
  const held = await app.evaluate(() => globalThis.said.live);
  const first = await caretAt();
  check('the caret stays visible at the insertion point while the words show', first.caretBefore && first.visible, JSON.stringify(first));
  await ed(() => {
    const el = document.querySelector('.textbox[data-id="move"]');
    const r = document.createRange(); r.setStart(el.firstChild, 2); r.collapse(true);
    getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  await win.waitForTimeout(150); // sooner than the next live pass
  const moved = await caretAt();
  check('moving the caret moves the words (and the caret) with it', /^al\s*zzprovisional words/.test(moved.text) && moved.caretBefore && moved.visible, JSON.stringify(moved));
  await ed(() => {
    const el = document.querySelector('.textbox[data-id="move"]');
    const r = document.createRange(); r.setStart(el.firstChild, 0); r.setEnd(el.firstChild, 2);
    getSelection().removeAllRanges(); getSelection().addRange(r);
    document.execCommand('bold');
    const c = document.createRange(); c.setStart(el.querySelector('b').firstChild, 1); c.collapse(true);
    getSelection().removeAllRanges(); getSelection().addRange(c);
  });
  await win.waitForTimeout(150);
  const bold = await ed(() => { const g = document.querySelector('.dict-ghost'); return { html: g && g.innerHTML, box: document.querySelector('.textbox[data-id="move"]').innerHTML }; });
  check('a format change shows in the copy, the words stay where the caret is', /<b>a/.test(bold.html || '') && /zzprovisional/.test(bold.html || ''), JSON.stringify(bold));
  const heldEnd = await app.evaluate(() => globalThis.said.live);
  check('(no live pass ran while the caret moved and the format changed)', held > heldAt && heldEnd === held, JSON.stringify([heldAt, held, heldEnd]));
  await app.evaluate(() => { const s = globalThis.said; s.hold = false; if (s.release) s.release(); s.release = null; });

  // an input method composing: the box is back in view, the words wait
  await ed(() => document.querySelector('.textbox[data-id="move"]').dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
  const composing = await ed(() => ({ ghost: !!document.querySelector('.dict-ghost'), live: !!document.querySelector('.textbox-wrap.dict-live'), opacity: getComputedStyle(document.querySelector('.textbox[data-id="move"]')).opacity }));
  await win.waitForTimeout(2500); // later live passes must not bring the copy back
  const still = await ed(() => ({ ghost: !!document.querySelector('.dict-ghost'), live: !!document.querySelector('.textbox-wrap.dict-live') }));
  check('while composing the copy is gone and the box is visible', !composing.ghost && !composing.live && composing.opacity === '1' && !still.ghost && !still.live, JSON.stringify([composing, still]));
  // a phrase ends while still composing: the next words must not hide the composition again
  const finalsBefore = await app.evaluate(() => globalThis.said.final);
  await win.waitForFunction((n) => (document.querySelector('.textbox[data-id="move"]')?.textContent || '').includes(`final phrase ${n + 1}.`), finalsBefore, { timeout: 25000 });
  const livesAt = await app.evaluate(() => globalThis.said.live);
  for (let t = 0; t < 60 && (await app.evaluate(() => globalThis.said.live)) < livesAt + 2; t++) await new Promise((r) => setTimeout(r, 250)); // live passes of the next phrase
  await new Promise((r) => setTimeout(r, 300));
  const afterPhrase = await ed(() => ({ ghost: !!document.querySelector('.dict-ghost'), live: !!document.querySelector('.textbox-wrap.dict-live') }));
  check('a phrase end during a composition does not bring the copy back', !afterPhrase.ghost && !afterPhrase.live, JSON.stringify(afterPhrase));
  await ed(() => document.querySelector('.textbox[data-id="move"]').dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await waitGhost();
  check('after the composition the words show again', await ed(() => !!document.querySelector('.textbox-wrap.dict-live')));
  await stop();
  await ed(() => { window.__app.active.finishEditing(true); });
  await win.keyboard.press('Escape');

  // a click away before the first phrase is in: the new box is not lost
  await app.evaluate(() => { globalThis.said.final = 30; });
  const boxes = await ed(() => document.querySelectorAll('.textbox').length);
  await mic.click();
  await win.waitForFunction((n) => document.querySelectorAll('.textbox').length === n + 1, boxes, { timeout: 10000 });
  await ed(() => document.activeElement.blur()); // the empty box is dropped at once
  await win.waitForFunction(() => [...document.querySelectorAll('.textbox')].some((el) => el.textContent.includes('final phrase 31.')), null, { timeout: 25000 });
  await stop();
  await win.keyboard.press('Escape');
  const kept = await data();
  check('clicking away before the first phrase does not lose it', kept.some((t) => t.includes('final phrase 31.')), JSON.stringify(kept));

  // the user then edits a box on another page before the first phrase: the phrase still lands
  await ed(() => {
    const e = window.__app.active;
    e.addPageSameStyle();
    e.viewer.zoomTo(0.3, undefined, undefined, false);
    e.viewer.update();
  });
  await win.waitForFunction(() => (() => { const e = window.__app.active; e.viewer.update(); return e.pages.length === 2 && !!e.viewer.viewById(e.pages[1].id) && !!e.viewer.viewById(e.pages[0].id); })(), null, { timeout: 10000 });
  // the box being edited: on the page that is not the current one (the new box goes on the current one)
  const here = await ed(() => {
    const e = window.__app.active;
    const idx = e.viewer.currentIndex;
    e.addText(e.pages[1 - idx].id, { id: 'other', x: 60, y: 100, w: 300, fs: 14, c: '#1c1c1e', text: 'other page', ff: 'carlito' });
    e.finishEditing(true);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    return idx;
  });
  await app.evaluate(() => { globalThis.said.final = 34; });
  const before2 = await ed(() => document.querySelectorAll('.textbox').length);
  await mic.click();
  await win.waitForFunction((n) => document.querySelectorAll('.textbox').length === n + 1, before2, { timeout: 10000 });
  await ed((idx) => { const e = window.__app.active; e.editText(e.pages[1 - idx].id, 'other'); document.querySelector('.textbox[data-id="other"]').focus(); }, here);
  await win.waitForFunction(() => { const e = window.__app.active; return e.pages.some((p) => e.pageData(p.id).texts.some((t) => (t.text || '').includes('final phrase 35.'))); }, null, { timeout: 25000 });
  await stop();
  await win.keyboard.press('Escape');
  const where = await ed(() => { const e = window.__app.active; return e.pages.map((p) => e.pageData(p.id).texts.map((t) => t.text)); });
  check('editing a box on another page before the first phrase does not lose it', where[here].some((t) => t.includes('final phrase 35.')) && where[1 - here].includes('other page'), JSON.stringify([here, where]));

  // a box with dictated text that the user deletes is not brought back: the next phrase shows in a toast
  await app.evaluate(() => { globalThis.said.final = 37; });
  await mic.click();
  await win.waitForFunction(() => { const e = window.__app.active; return e.pages.some((p) => e.pageData(p.id).texts.some((t) => (t.text || '').includes('final phrase 38.'))); }, null, { timeout: 25000 });
  const gone = await ed(() => { const e = window.__app.active; const p = e.pages.find((q) => e.pageData(q.id).texts.some((t) => (t.text || '').includes('final phrase 38.'))); const t = e.pageData(p.id).texts.find((q) => (q.text || '').includes('final phrase 38.')); e.finishEditing(true); e.tools.deleteSelection({ pageId: p.id, strokeIds: new Set(), textIds: new Set([t.id]), itemIds: new Set() }); return { id: t.id }; });
  await win.waitForFunction(() => /could not be placed: final phrase 39\./.test(document.body.textContent), null, { timeout: 25000 });
  await stop();
  const back = await ed((id) => { const e = window.__app.active; return e.pages.some((p) => e.pageData(p.id).texts.some((t) => t.id === id)); }, gone.id);
  check('a dictated box the user deleted is not re-created; the phrase is shown in a toast', !back, JSON.stringify(gone));

  // the chat input shows the words, never sends them
  await ed(() => { window.__app.settings.ai = { enabled: true, via: 'claudecode' }; });
  await win.keyboard.press('Control+j');
  await win.locator('.chat-input').waitFor();
  await app.evaluate(() => { globalThis.said.final = 40; });
  await win.locator('.chat-mic').click();
  await win.waitForFunction(() => /zzprovisional/.test(document.querySelector('.chat-live')?.textContent || ''), null, { timeout: 25000 });
  const chat = await ed(() => ({ value: document.querySelector('.chat-input').value, sent: window.__app.active.aiPanel.chat.messages.length }));
  check('chat: the provisional words show apart from the message, nothing is sent', chat.value === '' && chat.sent === 0, JSON.stringify(chat));
  await win.waitForFunction(() => /final phrase 41\./.test(document.querySelector('.chat-input').value) && !(document.querySelector('.chat-live')?.textContent), null, { timeout: 25000 });
  await win.locator('.chat-mic').click();
  await win.waitForFunction(() => !document.querySelector('.mic-btn.on'), null, { timeout: 15000 });
  check('chat: the final words replace them in the input', /^final phrase 41\./.test(await win.locator('.chat-input').inputValue()) && !(await ed(() => document.querySelector('.chat-live')?.textContent)));
  await ed(() => { window.__app.active.aiPanel.input.value = ''; });

  // the app closes in the middle of a phrase
  await mic.click();
  await waitGhost();
  await app.close();
  const disk = onDisk(path.join(tmp, 'Library'));
  check('closing the app in mid-phrase saves no provisional words', disk.includes('final phrase') && !disk.includes('zzprovisional'));
  fs.rmSync(tmp, { recursive: true, force: true });
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-dict-'));
  wav(path.join(tmp, 'voice.wav'));
  const { app, win, ed } = await launch({
    tmp, env: { STUDYNOTES_SPEECH_FAKE: '1' },
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${path.join(tmp, 'voice.wav')}`],
  });
  let vadWorker = null;
  win.on('worker', (w) => { if (/vad-worker\.js/.test(w.url())) vadWorker = w; });
  await win.waitForFunction(() => window.__app && document.querySelector('.library'));
  await ed(async () => { const r = await window.api.createNotebook('', { title: 'Dictation', paper: 'lined', pageCount: 1 }); await window.__app.openNotebook(r); });
  await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);

  // ---- first time: the popover asks for language and model ----
  const mic = win.locator('.tb-right .mic-btn');
  await mic.click();
  await win.locator('.mic-pop').waitFor();
  check('first click: the dictation popover with language and model', await win.locator('.mic-pop').getByRole('button', { name: 'Language of the recordings', exact: true }).isVisible() && await win.locator('.mic-pop').getByRole('button', { name: 'Speech model', exact: true }).isVisible());
  await win.locator('.mic-pop').getByRole('button', { name: 'Speech model', exact: true }).click();
  const modelOpts = await win.getByRole('menuitemradio').evaluateAll((els) => els.map((e) => e.dataset.value));
  check('model picker offers stronger multilingual and English-only models', modelOpts.includes('base') && modelOpts.includes('small') && modelOpts.includes('medium') && modelOpts.includes('large-v3-turbo') && modelOpts.includes('distil-small-en'), JSON.stringify(modelOpts));
  await chooseDropdown(win, win.locator('.mic-pop').getByRole('button', { name: 'Speech model', exact: true }), 'distil-small-en');
  check('English-only model disables the language picker', await win.locator('.mic-pop').getByRole('button', { name: 'Language of the recordings', exact: true }).isDisabled());
  await chooseDropdown(win, win.locator('.mic-pop').getByRole('button', { name: 'Speech model', exact: true }), 'base');
  check('switching back to multilingual re-enables the language picker', !(await win.locator('.mic-pop').getByRole('button', { name: 'Language of the recordings', exact: true }).isDisabled()));
  check('the language is "Automatic" unless picked by hand', /Automatic/.test(await win.locator('.mic-pop').getByRole('button', { name: 'Language of the recordings', exact: true }).textContent()));
  await chooseDropdown(win, win.locator('.mic-pop').getByRole('button', { name: 'Language of the recordings', exact: true }), 'russian');
  await win.locator('.mic-pop').getByRole('button', { name: /Start/ }).click();
  await win.waitForFunction(() => document.querySelector('.tb-right .mic-btn.on'), null, { timeout: 10000 });
  check('settings remembered: speech to text on, Russian', await ed(() => window.__app.settings.speech.enabled && window.__app.settings.speech.fixedLanguage === 'russian'));

  // ---- phrases arrive in a new text box on the next free line ----
  await win.waitForFunction(() => {
    const e = window.__app.active; const d = e.pageData(e.pages[0].id);
    const el = document.querySelector('.textbox[contenteditable="true"]');
    return el && /fake transcript.*fake transcript/s.test(el.textContent);
  }, null, { timeout: 20000 });
  const txt = await win.evaluate(() => document.querySelector('.textbox[contenteditable="true"]').textContent);
  check('phrase by phrase into a new text box (Russian, 16 kHz)', /^fake transcript: [\d.]+ s, russian, base fake transcript/.test(txt), txt);
  const vadMode = await ed(() => window.__app.dictation.vadMode);
  check('Silero VAD worker loaded and is active for phrase cuts', !!vadWorker && vadMode === 'silero', JSON.stringify({ worker: !!vadWorker, vadMode }));
  await mic.click();
  await win.waitForFunction(() => !document.querySelector('.mic-btn.on'), null, { timeout: 10000 });
  await win.keyboard.press('Escape');
  await win.waitForTimeout(400);
  const saved = await ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id).texts.map((t) => ({ y: t.y, text: t.text })); });
  check('second click stops; the text is in the notebook, on the first lines', saved.length === 1 && /fake transcript/.test(saved[0].text) && saved[0].y < 120, JSON.stringify(saved));
  const n0 = saved[0].text.length;

  // ---- the next dictation goes to a new box below ----
  await mic.click();
  await win.waitForFunction(() => document.querySelectorAll('.textbox').length === 2 && /fake transcript/.test(document.querySelectorAll('.textbox')[1].textContent), null, { timeout: 20000 });
  await mic.click();
  await win.waitForFunction(() => !document.querySelector('.mic-btn.on'), null, { timeout: 10000 });
  await win.keyboard.press('Escape');
  await win.waitForTimeout(400);
  const two = await ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id).texts.map((t) => ({ y: t.y, text: t.text })); });
  check('no popover the second time; a new box below the first', two.length === 2 && two[1].y > two[0].y + 10 && two[0].text.length === n0, JSON.stringify(two));

  // ---- into the chat input ----
  await ed(() => { window.__app.settings.ai = { enabled: true, via: 'claudecode' }; });
  await win.keyboard.press('Control+j');
  await win.locator('.chat-input').waitFor();
  await win.locator('.chat-mic').click();
  await win.waitForFunction(() => /fake transcript/.test(document.querySelector('.chat-input').value), null, { timeout: 20000 });
  await win.locator('.chat-mic').click();
  await win.waitForFunction(() => !document.querySelector('.mic-btn.on'), null, { timeout: 10000 });
  check('the chat microphone writes into the message box', /^fake transcript: [\d.]+ s, russian/.test(await win.locator('.chat-input').inputValue()));

  // ---- the notebook's headings and bold words go along as a spelling hint ----
  await ed(() => {
    const e = window.__app.active;
    e.addText(e.pages[0].id, { id: 'terms', x: 60, y: 400, w: 300, fs: 14, c: '#1c1c1e', text: 'Hysterese of the trigger', html: '<b>Hysterese</b> of the trigger', ff: 'carlito' });
    window.__app.active.aiPanel.input.value = '';
  });
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('speech:transcribe');
    ipcMain.handle('speech:transcribe', (_e, _samples, opts) => { globalThis.heardTerms = opts.terms; return { text: 'heard', language: 'russian' }; });
  });
  await win.locator('.chat-mic').click();
  await win.waitForFunction(() => /heard/.test(document.querySelector('.chat-input').value), null, { timeout: 20000 });
  await win.locator('.chat-mic').click();
  await win.waitForFunction(() => !document.querySelector('.mic-btn.on'), null, { timeout: 10000 });
  const heard = await app.evaluate(() => globalThis.heardTerms);
  check('a phrase carries the notebook\'s stressed words, not its other text', JSON.stringify(heard) === '["Hysterese"]', JSON.stringify(heard));

  // ---- Settings → Add-ons → Speech to text: pick a stronger model and remove it ----
  await ed(() => window.__app.showSettings('addons'));
  const spCard = win.locator('.addon', { has: win.locator('.addon-title b', { hasText: /^Speech to text$/ }) });
  await spCard.click();
  await win.getByRole('button', { name: 'Speech model', exact: true }).waitFor();
  await chooseDropdown(win, win.getByRole('button', { name: 'Speech model', exact: true }), 'large-v3-turbo');
  await win.getByRole('button', { name: 'Delete the model' }).click();
  await win.getByRole('button', { name: 'Download the model' }).waitFor();
  const hintAfterDel = await win.locator('.addon-settings .hint').filter({ hasText: /1\.1 GB/ }).first().textContent();
  check('Settings: deleting a model shows its download size and Download button', /About 1\.1 GB download/.test(hintAfterDel), hintAfterDel);
  await win.getByRole('button', { name: 'Done', exact: true }).click();

  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  await whileSpeaking();
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
