// Dictation with the microphone (a fake microphone that plays a tone with
// pauses, and a fake speech engine, src/main/speech-fake.js): the popover
// downloads the suggested model the first time; a model without streaming
// writes the text after the stop, a streaming model shows the words while
// speaking (lighter, never saved) and replaces them at the stop; the chat
// input; Settings → Add-ons → Speech to text lists, selects and deletes models.
// usage: xvfb-run -a -s "-screen 0 1600x1000x24" node test/e2e/dictation.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const { check, errors, finish } = require('./harness/report');
const { launch } = require('./harness/app');
const { wav } = require('./harness/voice');

const ULTRA = 'handy-computer/parakeet-ultra-gguf';
const STREAMING = 'handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf';

// every notebook file as it is on disk
function onDisk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).map((e) => (e.isDirectory() ? onDisk(path.join(dir, e.name)) : fs.readFileSync(path.join(dir, e.name), 'latin1'))).join('\n');
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-dict-'));
  wav(path.join(tmp, 'voice.wav'));
  const { app, win, ed } = await launch({
    tmp, env: { STUDYNOTES_SPEECH_FAKE: '1' },
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${path.join(tmp, 'voice.wav')}`],
  });
  await win.waitForFunction(() => window.__app && document.querySelector('.library'));
  await ed(async () => { const r = await window.api.createNotebook('', { title: 'Dictation', paper: 'lined', pageCount: 1 }); await window.__app.openNotebook(r); });
  await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
  const mic = win.locator('.tb-right .mic-btn');
  const texts = () => ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id).texts.map((t) => ({ y: t.y, text: t.text })); });
  const stop = async (btn = mic) => {
    await btn.click();
    await win.waitForFunction(() => !document.querySelector('.mic-btn.on') && !document.querySelector('.mic-btn.busy'), null, { timeout: 15000 });
  };

  // ---- first time: the popover downloads the suggested model ----
  await mic.click();
  const pop = win.locator('.mic-pop');
  await pop.waitFor();
  check('first click: the popover offers the suggested model for the user\'s languages', /Parakeet Ultra/i.test(await pop.textContent()), await pop.textContent());
  await pop.getByRole('button', { name: 'Download and start', exact: true }).click();
  await win.waitForFunction(() => document.querySelector('.mic-btn.on'), null, { timeout: 15000 });
  const sp = await ed(() => window.__app.settings.speech);
  check('after the download dictation starts; the model is remembered', !(await pop.isVisible()) && sp.enabled && sp.modelId === 'handy-computer/parakeet-ultra-gguf', JSON.stringify(sp));

  // ---- a model without streaming: nothing shows while speaking, the text comes at the stop ----
  await win.waitForTimeout(2500);
  check('no words while speaking with a model that does not stream', await ed(() => !document.querySelector('.dict-ghost')));
  await stop();
  await win.keyboard.press('Escape');
  await win.waitForTimeout(400);
  const one = await texts();
  check('the stop inserts the text into a new box on the first lines', one.length === 1 && /^fake transcript [\d.]+ s.* cpu\.$/i.test(one[0].text) && one[0].y < 120, JSON.stringify(one));
  const seconds = Number(/fake transcript ([\d.]+) s/.exec(one[0].text)?.[1]);
  check('the recording went to the engine (16 kHz, pauses left out)', seconds >= 1 && seconds < 20, String(seconds));

  // ---- a streaming model: the words show while speaking, never saved ----
  await ed(async (id) => { await window.api.speechDownload(id, 'e2e'); window.__app.settings.speech.modelId = id; await window.__app.saveSettings.flush(); }, STREAMING);
  await mic.click();
  await win.waitForFunction(() => /zzlive/.test(document.querySelector('.dict-ghost')?.textContent || ''), null, { timeout: 20000 });
  const during = await ed(() => ({ ghost: document.querySelector('.dict-ghost').textContent, opacity: getComputedStyle(document.querySelector('.dict-prov')).opacity }));
  const data = await texts();
  check('a streaming model shows the words while speaking, lighter', /^zzlive \d+ zzmore$/.test(during.ghost) && during.opacity === '0.5', JSON.stringify(during));
  check('they are not in the notebook', data.every((t) => !/zzlive/.test(t.text)) && !onDisk(path.join(tmp, 'Library')).includes('zzlive'));
  await stop();
  await win.keyboard.press('Escape');
  await win.waitForTimeout(400);
  const two = await texts();
  check('at the stop the final text replaces them, in a new box below', two.length === 2 && /^fake streamed [\d.]+ s cpu\.$/i.test(two[1].text) && two[1].y > two[0].y + 10
    && await ed(() => !document.querySelector('.dict-ghost')), JSON.stringify(two));

  // ---- cancelled: a dictation the app ends (Pro gone) leaves nothing ----
  await mic.click();
  await win.waitForFunction(() => document.querySelector('.mic-btn.on'), null, { timeout: 15000 });
  await ed(() => window.__app.dictation.stop({ discard: true }));
  await win.waitForFunction(() => !document.querySelector('.mic-btn.on'), null, { timeout: 15000 });
  await win.keyboard.press('Escape'); // (the new box was empty: it goes with the edit)
  await win.waitForTimeout(400);
  const three = await texts();
  check('a discarded dictation inserts nothing', three.length === 2, JSON.stringify(three));

  // ---- into the chat input ----
  await ed(() => { window.__app.settings.ai = { enabled: true, via: 'claudecode' }; });
  await win.keyboard.press('Control+j');
  await win.locator('.chat-input').waitFor();
  const chatMic = win.locator('.chat-mic');
  await chatMic.click();
  await win.waitForFunction(() => document.querySelector('.chat-mic.on'), null, { timeout: 15000 });
  await win.waitForTimeout(1500);
  await stop(chatMic);
  check('the chat microphone writes into the message box', /^fake streamed [\d.]+ s cpu\.$/i.test(await win.locator('.chat-input').inputValue()), await win.locator('.chat-input').inputValue());

  // ---- Settings → Add-ons → Speech to text ----
  await ed(() => window.__app.showSettings('addons'));
  const card = win.locator('.addon', { has: win.locator('.addon-title b', { hasText: /^Speech to text$/ }) });
  await card.click();
  const row = (id) => win.locator(`.sp-model[data-model="${id}"]`);
  await row(ULTRA).waitFor({ timeout: 10000 });
  const ultra = await row(ULTRA).textContent();
  check('Settings: the models with grades, speed, size and licence; Parakeet Ultra recommended',
    /Recommended/.test(ultra) && /Russian: [A-F]/.test(ultra) && /Speed: /.test(ultra) && /MB|GB/.test(ultra) && /Licen[cs]e/.test(ultra), ultra);
  check('the streaming model in use is marked "Selected" and has "Live preview"', /Selected/.test(await row(STREAMING).textContent()) && /Live preview/.test(await row(STREAMING).textContent()));
  await row(ULTRA).getByRole('button', { name: 'Use model', exact: true }).click();
  await win.waitForFunction((id) => window.__app.settings.speech.modelId === id, ULTRA);
  await row(STREAMING).getByRole('button', { name: 'Delete', exact: true }).click();
  await row(STREAMING).getByRole('button', { name: 'Download', exact: true }).waitFor({ timeout: 10000 });
  check('"Use model" switches, "Delete" removes a model (it can be downloaded again)', true);
  await win.locator('.sp-search').fill('nemotron');
  await win.waitForTimeout(200);
  const found = await win.locator('.sp-model').evaluateAll((els) => els.map((e) => e.dataset.model));
  check('the search filters the list (models for all of the user\'s languages)', found.length > 0 && found.every((id) => /nemotron/.test(id)), JSON.stringify(found));
  await win.getByRole('button', { name: 'Languages', exact: true }).click();
  await win.getByRole('menuitemradio', { name: 'All languages', exact: true }).click();
  await win.locator('.sp-search').fill('moonshine');
  await win.waitForTimeout(200);
  const english = await win.locator('.sp-model').evaluateAll((els) => els.map((e) => e.dataset.model));
  check('"All languages" also lists single-language models', english.length > 0 && english.every((id) => /moonshine/.test(id)), JSON.stringify(english));

  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
