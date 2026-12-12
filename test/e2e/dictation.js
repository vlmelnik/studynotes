// Dictation with the microphone (a fake microphone that plays a tone with
// pauses, and a fake speech engine, src/main/speech-fake.js): the popover
// downloads the suggested model the first time; a model without streaming
// writes the text after the stop, a streaming model shows the words while
// speaking (lighter, never saved) and replaces them at the stop; the chat
// input; the recording pill (chat and notes, cancel, Send, the dictation key, every way a
// dictation ends); Settings → Add-ons → Speech to text lists, selects and deletes models.
// usage: xvfb-run -a -s "-screen 0 1600x1000x24" node test/e2e/dictation.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const { check, errors, finish } = require('./harness/report');
const { launch } = require('./harness/app');
const { wav } = require('./harness/voice');

const ULTRA = 'handy-computer/parakeet-ultra-gguf';
const STREAMING = 'handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf';
const SHOTS = process.env.PILL_SHOTS || ''; // (optional: pictures of the recording pill go here)
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

// every notebook file as it is on disk
function onDisk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).map((e) => (e.isDirectory() ? onDisk(path.join(dir, e.name)) : fs.readFileSync(path.join(dir, e.name), 'latin1'))).join('\n');
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-dict-'));
  wav(path.join(tmp, 'voice.wav'));
  wav(path.join(tmp, 'lecture.wav'), 80, 1); // 81 s: three pieces
  // a fake Claude Code answers the messages the pill tests send
  const fakeClaude = process.platform === 'win32' ? path.join(tmp, 'fake-claude.cmd') : path.join(__dirname, 'fixtures', 'fake-claude.js');
  if (process.platform === 'win32') fs.writeFileSync(fakeClaude, '@"' + process.execPath + '" "' + path.join(__dirname, 'fixtures', 'fake-claude.js') + '" %*\r\n');
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\sn-dict-test-${process.pid}` : path.join(tmp, 'mcp.sock');
  const { app, win, ed } = await launch({
    // slow like a real model: 1.2 s to load, 0.3 s per second of audio
    tmp, env: { STUDYNOTES_MCP_PIPE: pipe, STUDYNOTES_CLAUDE_BIN: fakeClaude, STUDYNOTES_SPEECH_FAKE: '1', STUDYNOTES_SPEECH_FAKE_LOAD_MS: '1200', STUDYNOTES_SPEECH_FAKE_RUN_MS: '300' },
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${path.join(tmp, 'voice.wav')}`],
  });
  await win.waitForFunction(() => window.__app && document.querySelector('.library'));
  await ed(async () => { const r = await window.api.createNotebook('', { title: 'Dictation', paper: 'lined', pageCount: 1 }); await window.__app.openNotebook(r); });
  await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
  // the microphone's tracks, to see when they are released
  await ed(() => {
    window.__tracks = [];
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => { const st = await get(c); window.__tracks.push(...st.getTracks()); return st; };
  });
  const micFree = () => ed(() => window.__tracks.length > 0 && window.__tracks.every((t) => t.readyState === 'ended'));
  const mic = win.locator('.tb-right .mic-btn');
  const texts =() => ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id).texts.map((t) => ({ y: t.y, text: t.text })); });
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
  await mic.click();
  // (one more buffer of audio first: up to 350 ms, more on a slow computer)
  const atStop = await win.waitForFunction(() => {
    const free = window.__tracks.length > 0 && window.__tracks.every((t) => t.readyState === 'ended');
    const btn = document.querySelector('.tb-right .mic-btn');
    const busy = btn.classList.contains('busy');
    return (free && busy) || (!busy && !btn.classList.contains('on')) ? { free, busy } : null;
  }, null, { timeout: 3000 }).then((r) => r.jsonValue(), () => ({ free: false, busy: false }));
  check('the microphone is free as soon as the user stops, while the text is still being made', atStop.free && atStop.busy, JSON.stringify(atStop));
  await win.waitForFunction(() => !document.querySelector('.mic-btn.on') && !document.querySelector('.mic-btn.busy'), null, { timeout: 15000 });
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

  // ---- stopped while the model is still loading ----
  await ed(() => window.api.speechUnload());
  await ed(() => { window.__tracks = []; });
  await mic.click();
  await win.waitForFunction(() => window.__tracks.length > 0, null, { timeout: 10000 });
  await win.waitForTimeout(150);
  await mic.click();
  await win.waitForFunction(() => window.__tracks.every((t) => t.readyState === 'ended'), null, { timeout: 1000 }).catch(() => {});
  const early = { free: await micFree(), on: await ed(() => !!document.querySelector('.tb-right .mic-btn.on')) };
  check('a click while the model loads stops: the microphone is free at once', early.free && !early.on, JSON.stringify(early));
  await win.waitForFunction(() => !document.querySelector('.mic-btn.busy'), null, { timeout: 15000 });
  await win.keyboard.press('Escape');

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

  // Keep the speech request pending across a user action, even on a fast machine.
  const race = await ed(async () => {
    const app = window.__app, editor = app.active, panel = editor.aiPanel, d = app.dictation;
    const original = panel.input.value;
    const results = {};
    const waitFor = async (condition, label) => {
      for (let i = 0; i < 500; i++) {
        if (condition()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('Timed out waiting for ' + label);
    };
    const toggle = panel.micBtn.toggle;
    const starts = [];
    panel.micBtn.toggle = () => { const p = toggle(); starts.push(p); return p; };
    panel.input.focus();
    for (let i = 0; i < 2; i++) {
      for (const type of ['keydown', 'keyup']) panel.input.dispatchEvent(new KeyboardEvent(type, {
        key: 'D', code: 'KeyD', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true,
      }));
    }
    await Promise.all(starts);
    panel.micBtn.toggle = toggle;
    results.taps = starts.length === 1 && !d.on;
    await d.stop({ discard: true });
    await waitFor(() => !d.session, 'taps');

    await toggle();
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    document.body.append(menu);
    const escape = () => panel.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    escape();
    results.menu = d.on;
    menu.remove();
    await d.stop({ discard: true });
    await toggle();
    let leaked = false;
    const listener = () => { leaked = true; };
    window.addEventListener('keydown', listener, true);
    escape();
    window.removeEventListener('keydown', listener, true);
    results.exclusive = !leaked && !d.on;
    await d.stop({ discard: true });

    for (const action of ['draft', 'model', 'assistant', 'chat', 'detach', 'cancel']) {
      panel.input.value = 'Draft';
      await toggle();
      const session = d.session;
      await session.ready;
      await new Promise((resolve) => setTimeout(resolve, 550));
      let release;
      session.ready = new Promise((resolve) => { release = resolve; });
      const ai = { ...app.settings.ai }, chat = panel.chat;
      panel.sendChat();
      let sent = false;
      panel.sendChat = () => { sent = true; };
      await waitFor(() => document.querySelector('.dict-pill[data-state="busy"]'), action + ' busy');
      if (action === 'draft') {
        panel.input.value = 'Edited';
        panel.input.dispatchEvent(new Event('input'));
      }
      if (action === 'model') panel.save(panel.engine, 'test-model', '');
      if (action === 'assistant') app.settings.ai.engine = 'codex';
      if (action === 'chat') panel.chat = { ...chat, id: 'another' };
      if (action === 'detach') {
        const parent = editor.el.parentNode, next = editor.el.nextSibling;
        editor.detach();
        parent.insertBefore(editor.el, next); // back before the next pill tick
      }
      if (action === 'cancel') {
        document.querySelector('.pill-cancel').click();
        results.cancel = !d.session && !document.querySelector('.dict-pill');
        if (results.cancel) await toggle();
      }
      release(true);
      await waitFor(() => d.session !== session, action + ' end');
      if (action === 'cancel') {
        results.cancel &&= d.on && !!document.querySelector('.chat-mic.on') && panel.input.value === 'Draft';
        await d.stop({ discard: true });
      } else {
        const expected = action === 'draft' ? 'Edited' : 'Draft';
        results[action] = !sent && (action === 'detach' ? panel.input.value === expected : panel.input.value.startsWith(expected + ' fake streamed'));
      }
      delete panel.sendChat;
      app.settings.ai = ai;
      panel.chat = chat;
    }
    panel.input.value = original;
    panel.syncComposer();
    return results;
  });
  for (const [action, passed] of Object.entries(race)) check('dictation race: ' + action, passed);

  // ---- a long recording in the chat: a dictation goes first; removing it stops it ----
  await ed(() => { window.__prog = []; window.api.onSpeechProgress((id, f) => window.__prog.push([id, f, Date.now()])); });
  await win.locator('.ai-panel input[type=file]').setInputFiles(path.join(tmp, 'lecture.wav'));
  await win.locator('.chat-files .chat-file-busy').waitFor({ timeout: 10000 });
  await chatMic.click();
  await win.waitForFunction(() => document.querySelector('.chat-mic.on'), null, { timeout: 15000 });
  await win.waitForTimeout(1500);
  await stop(chatMic);
  const meanwhile = { input: await win.locator('.chat-input').inputValue(), fileBusy: await win.locator('.chat-files .chat-file-busy').count() };
  check('a dictation during a long transcription is not kept waiting behind it', (meanwhile.input.match(/fake streamed/g) || []).length === 2 && meanwhile.fileBusy === 1, JSON.stringify(meanwhile));
  await win.waitForFunction(() => window.__prog.some(([id]) => !/^s/.test(id)), null, { timeout: 30000 });
  await win.locator('.chat-files .chat-file .icon-btn').click();
  const removedAt = await ed(() => Date.now());
  await win.waitForTimeout(12000);
  const prog = await ed((t) => window.__prog.filter(([id]) => !/^s/.test(id)).map(([, f, at]) => [f, at > t]), removedAt);
  check('removing the recording stops its transcription', prog.length > 0 && !prog.some(([f]) => f === 1) && prog.filter(([, after]) => after).length <= 1, JSON.stringify(prog));

  // ---- the recording pill ----
  // (a fake Claude Code answers the messages sent below)
  await win.waitForFunction(() => !document.querySelector('.mic-btn.on') && !document.querySelector('.mic-btn.busy'));
  const input = win.locator('.chat-input');
  const pill = win.locator('.chat-composer .dict-pill');
  const gone = () => win.waitForFunction(() => !document.querySelector('.dict-pill') && !document.querySelector('.mic-btn.on') && !document.querySelector('.mic-btn.busy') && !document.body.classList.contains('dictating'), null, { timeout: 20000 });
  const sentCount = () => ed(() => window.__app.active.aiPanel.chat.messages.filter((m) => m.role === 'user').length);
  const lastSent = () => ed(() => window.__app.active.aiPanel.chat.messages.filter((m) => m.role === 'user').at(-1)?.text);
  const settled = () => win.waitForFunction(() => !window.__app.active.aiPanel.running, null, { timeout: 20000 });
  const levels = async (n, ms) => { const seen = []; for (let i = 0; i < n; i++) { seen.push(await win.locator('.dict-pill .pill-wave i').evaluateAll((els) => els.map((e) => e.style.transform).join('|'))); await win.waitForTimeout(ms); } return seen; };
  const shot = async (name) => { if (SHOTS) await win.screenshot({ path: path.join(SHOTS, name + '.png') }); };
  await ed(() => { window.__app.active.aiPanel.chat.messages = []; });
  await input.fill('');
  await input.focus();

  await chatMic.click();
  await pill.waitFor();
  const rec = await pill.boundingBox();
  const parts = await ed(() => {
    const vis = (s) => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0; };
    const p = document.querySelector('.chat-composer .dict-pill'), c = document.querySelector('.chat-composer').getBoundingClientRect(), r = p.getBoundingClientRect();
    const send = document.querySelector('.chat-send');
    return {
      role: p.getAttribute('role'), label: p.getAttribute('aria-label'), bars: p.querySelectorAll('.pill-wave i').length,
      cancel: p.querySelector('.pill-cancel')?.getAttribute('aria-label'), ok: p.querySelector('.pill-ok')?.getAttribute('aria-label'),
      timerRole: p.querySelector('.pill-time').getAttribute('role'), live: p.querySelector('[role=status]')?.getAttribute('aria-live'),
      hidden: !vis('.chat-attach') && vis('.chat-mic') && !vis('.chat-model'), send: vis('.chat-send') && !send.disabled,
      inside: r.left >= c.left && r.right <= c.right, focus: document.activeElement === document.querySelector('.chat-input'),
      toast: [...document.querySelectorAll('.toast')].some((t) => /Listening/.test(t.textContent)),
    };
  });
  check('while recording the composer\'s bottom row is the pill with Send; the caret stays in the box', parts.role === 'group' && parts.label === 'Dictation' && parts.bars > 10 && parts.hidden && parts.send && parts.inside && parts.focus, JSON.stringify(parts));
  check('the pill: labelled buttons, a timer that is not announced, a polite status', parts.cancel === 'Cancel dictation' && /insert/i.test(parts.ok) && parts.timerRole === 'timer' && parts.live === 'polite', JSON.stringify(parts));
  check('the old "Listening…" toast is gone', !parts.toast);
  const seen = await levels(20, 170);
  const time = await win.locator('.dict-pill .pill-time').textContent();
  check('the timer counts and the bars move with the level of the microphone', /^0:0[1-9]$/.test(time) && new Set(seen).size > 4, JSON.stringify({ time, distinct: new Set(seen).size }));
  await shot('chat-light-recording');
  // motion: the dot pulses only where motion is wanted; the bars show data and keep moving
  const dotAnim = () => win.locator('.dict-pill .pill-dot').evaluate((e) => getComputedStyle(e).animationName);
  // Wait for the app's media-query listener before checking each mode.
  await win.emulateMedia({ reducedMotion: 'no-preference' });
  await win.waitForFunction(() => document.documentElement.dataset.motion === 'full');
  const full = await dotAnim();
  await win.emulateMedia({ reducedMotion: 'reduce' });
  await win.waitForFunction(() => document.documentElement.dataset.motion === 'calm');
  const reduced = await dotAnim();
  const moving = await levels(10, 170);
  await win.emulateMedia({ reducedMotion: 'no-preference' });
  await win.waitForFunction(() => document.documentElement.dataset.motion === 'full');
  await ed(() => { document.documentElement.dataset.motion = 'calm'; });
  const calm = await dotAnim();
  await ed(() => { document.documentElement.dataset.motion = 'off'; });
  const offMotion = await dotAnim();
  await win.emulateMedia({ reducedMotion: null });
  await ed(() => window.__app.applyMotion());
  check('reduced motion: no pulsing dot, but the bars still move', full !== 'none' && reduced === 'none' && calm === 'none' && offMotion === 'none' && new Set(moving).size > 2, JSON.stringify({ full, reduced, calm }));
  // the accept button: the busy state takes the same place
  // (a streaming model is quick: the busy state is read the moment it appears)
  await ed(() => {
    const p = document.querySelector('.dict-pill');
    window.__busy = null;
    new MutationObserver(() => {
      if (p.dataset.state !== 'busy' || window.__busy) return;
      const r = p.getBoundingClientRect(), t = p.querySelector('.pill-busy-text');
      window.__busy = { w: r.width, h: r.height, x: r.x, y: r.y, text: t.textContent, shown: getComputedStyle(t).display !== 'none', ok: p.querySelector('.pill-ok').disabled, status: p.querySelector('[role=status]').textContent };
    }).observe(p, { attributes: true, attributeFilter: ['data-state'] });
  });
  await win.locator('.dict-pill .pill-ok').click();
  await gone();
  const busy = await ed(() => window.__busy);
  check('while the text is made: a busy state in the same place, nothing jumps', busy && Math.abs(busy.w - rec.width) < 1 && Math.abs(busy.h - rec.height) < 1 && Math.abs(busy.x - rec.x) < 1 && Math.abs(busy.y - rec.y) < 1
    && busy.shown && /Making the text/.test(busy.text) && busy.ok && /Making the text/.test(busy.status), JSON.stringify({ rec, busy }));
  const back = await ed(() => ({ mic: getComputedStyle(document.querySelector('.chat-mic')).display !== 'none', picker: getComputedStyle(document.querySelector('.chat-model')).display !== 'none', value: document.querySelector('.chat-input').value }));
  check('the accept button inserts the text and the normal row returns', /^fake streamed [\d.]+ s cpu\.$/i.test(back.value) && back.mic && back.picker && await micFree(), JSON.stringify(back));

  // cancel: the cross, then Esc – nothing is inserted, the microphone is free
  await input.fill('');
  await input.focus();
  await chatMic.click();
  await pill.waitFor();
  await win.waitForTimeout(800);
  await win.locator('.dict-pill .pill-cancel').click();
  await gone();
  const afterCross = await input.inputValue();
  await ed(() => { window.__tracks = []; });
  await input.focus();
  await chatMic.click();
  await pill.waitFor();
  await win.waitForTimeout(800);
  await win.keyboard.press('Escape');
  await gone();
  check('the cross and Esc discard the recording: nothing inserted, the microphone is free', afterCross === '' && await input.inputValue() === '' && await micFree() && await ed(() => !!window.__app.active.aiPanel.el), afterCross);

  // Send while recording: finish, insert, send once
  const before = await sentCount();
  await input.focus();
  await chatMic.click();
  await pill.waitFor();
  await win.waitForTimeout(800);
  await win.locator('.chat-send').click();
  await win.locator('.chat-send').click({ force: true }).catch(() => {});
  await win.waitForFunction((n) => window.__app.active.aiPanel.chat.messages.filter((m) => m.role === 'user').length > n, before, { timeout: 15000 });
  await settled();
  await win.waitForTimeout(500);
  check('Send while recording inserts the text and sends it, once', await sentCount() === before + 1 && /^fake streamed [\d.]+ s cpu\.$/i.test(await lastSent()) && await input.inputValue() === '', `${await sentCount()} ${await lastSent()}`);
  // Enter does the same, with what was typed before
  await input.fill('Question:');
  await chatMic.click();
  await pill.waitFor();
  await win.waitForTimeout(800);
  await input.press('Enter');
  await input.press('Enter');
  await win.waitForFunction((n) => window.__app.active.aiPanel.chat.messages.filter((m) => m.role === 'user').length > n, before + 1, { timeout: 15000 });
  await settled();
  await win.waitForTimeout(500);
  check('Enter in the composer while recording: the typed text and the dictated text go out once', await sentCount() === before + 2 && /^Question: fake streamed/.test(await lastSent()), `${await sentCount()} ${await lastSent()}`);
  // Send, then cancel: nothing goes out
  await chatMic.click();
  await pill.waitFor();
  await win.waitForTimeout(800);
  await ed(() => {
    document.querySelector('.chat-send').click();
    document.querySelector('.dict-pill .pill-cancel').click();
  });
  await gone();
  await win.waitForTimeout(800);
  check('cancelling after Send sends nothing and inserts nothing', await sentCount() === before + 2 && await input.inputValue() === '');
  // a recognition that fails: an empty box sends nothing, a box with text sends that text
  // Drop the speech service session during the final audio flush. The renderer
  // still tries to finish it and receives a real IPC error.
  const failRecognition = async () => {
    await chatMic.click();
    await pill.waitFor();
    await ed(async () => {
      const session = window.__app.dictation.session;
      await session.ready;
      document.querySelector('.chat-send').click();
      await window.api.speechCancel(session.id);
    });
    await gone();
    await settled();
  };
  await failRecognition();
  const failedEmpty = { sent: await sentCount(), value: await input.inputValue() };
  await input.fill('Kept text');
  await failRecognition();
  check('Send after a failed recognition: nothing for an empty box, the typed text otherwise', failedEmpty.sent === before + 2 && failedEmpty.value === '' && await sentCount() === before + 3 && await lastSent() === 'Kept text', JSON.stringify([failedEmpty, await sentCount(), await lastSent()]));

  // ---- narrow: the pill fits at 390 px and in the narrowest chat panel ----
  const fits = async (name) => {
    await input.focus();
    await ed(() => { window.__tracks = []; });
    await chatMic.click();
    await pill.waitFor();
    await win.waitForTimeout(500);
    const f = await ed(() => {
      const panel = document.querySelector('.ai-panel'), row = document.querySelector('.chat-composer-row'), p = row.querySelector('.dict-pill'), s = row.querySelector('.chat-send');
      const pr = p.getBoundingClientRect(), sr = s.getBoundingClientRect(), rr = row.getBoundingClientRect();
      return { panel: panel.getBoundingClientRect().width, scroll: panel.scrollWidth - panel.clientWidth, pillOk: pr.right <= sr.left + 1 && pr.left >= rr.left - 1 && pr.width > 120, sendOk: sr.right <= rr.right + 1 && sr.right <= innerWidth, buttons: [...p.querySelectorAll('button')].every((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.right <= pr.right + 1 && r.left >= pr.left - 1; }) };
    });
    await shot(name);
    await win.locator('.dict-pill .pill-cancel').click();
    await gone();
    return f;
  };
  await win.locator('.toast.error').last().waitFor({ state: 'detached' });
  await ed(() => { window.__app.active.aiPanel.el.style.width = '280px'; });
  const narrowPanel = await fits('chat-light-narrow-panel');
  check('the pill fits in the narrowest chat panel', narrowPanel.scroll <= 0 && narrowPanel.pillOk && narrowPanel.sendOk && narrowPanel.buttons, JSON.stringify(narrowPanel));
  await ed(() => { window.__app.active.aiPanel.el.style.width = ''; });
  await win.setViewportSize({ width: 390, height: 844 });
  await win.waitForTimeout(300);
  const narrowWindow = await fits('chat-light-390');
  check('the pill fits at 390 px window width', narrowWindow.scroll <= 0 && narrowWindow.pillOk && narrowWindow.sendOk && narrowWindow.buttons, JSON.stringify(narrowWindow));
  await win.setViewportSize({ width: 1500, height: 940 });
  await win.waitForTimeout(300);
  await ed(() => { document.documentElement.dataset.theme = 'dark'; });
  await input.focus();
  await chatMic.click();
  await pill.waitFor();
  await win.waitForTimeout(1200);
  await shot('chat-dark-recording');
  await win.locator('.dict-pill .pill-cancel').click();
  await gone();
  await ed(() => { document.documentElement.dataset.theme = 'light'; });

  // ---- the same pill for the notes: floating in the page area, the caret stays ----
  const noteMic = win.locator('.tb-right .mic-btn');
  const fresh = () => ed(() => { window.__tracks = []; });
  const openBox = (id, y) => ed(async ({ id, y }) => {
    const e = window.__app.active, p = e.pages[0];
    e.addText(p.id, { id, x: 60, y, w: 300, aw: false, fs: 14, c: '#000000', text: 'Note', ff: 'carlito', b: false, i: false, u: false });
    e.editText(p.id, id);
    window.getSelection().collapseToEnd();
    await new Promise((r) => setTimeout(r, 200));
    return !!document.activeElement.closest('.textbox[contenteditable="true"]');
  }, { id, y });
  const boxText = (id) => ed((id) => document.querySelector(`.textbox[data-id="${id}"]`)?.textContent, id);
  check('the toolbar and chat microphones name the key in their tooltips', /\(Ctrl\+Shift\+D\)$/.test(await noteMic.getAttribute('title')) && /\(Ctrl\+Shift\+D\)$/.test(await chatMic.getAttribute('title')), await noteMic.getAttribute('title'));
  check('a box is being edited', await openBox('pb1', 300));
  await fresh();
  await noteMic.click();
  const npill = win.locator('.viewer-host .dict-pill.float');
  await npill.waitFor();
  await win.waitForTimeout(600);
  const note = await ed(() => {
    const p = document.querySelector('.dict-pill.float').getBoundingClientRect(), host = document.querySelector('.viewer-host').getBoundingClientRect(), b = document.querySelector('.textbox[data-id="pb1"]').getBoundingClientRect();
    return { inHost: p.left >= host.left && p.right <= host.right && p.bottom <= host.bottom && p.top >= host.top, apart: p.bottom < b.top || p.top > b.bottom || p.right < b.left || p.left > b.right,
      focus: document.activeElement === document.querySelector('.textbox[data-id="pb1"]'), toast: [...document.querySelectorAll('.toast')].some((t) => /Listening/.test(t.textContent)) };
  });
  check('notes: the pill floats in the page area, clear of the box, and the caret stays in the box', note.inHost && note.apart && note.focus, JSON.stringify(note));
  check('notes: no "Listening…" toast', !note.toast);
  await shot('note-light-recording');
  // a box where the pill would sit: the pill moves to the top
  await ed(() => { const b = document.querySelector('.textbox[data-id="pb1"]'); b.dataset.was = b.getAttribute('style') || ''; const box = b.getBoundingClientRect();
    const pill = document.querySelector('.dict-pill.float').getBoundingClientRect();
    const scale = box.width / b.offsetWidth;
    b.style.translate = (pill.left - box.left) / scale + 'px ' + (pill.top - box.top) / scale + 'px'; });
  await win.waitForFunction(() => document.querySelector('.dict-pill.float.top'), null, { timeout: 3000 });
  const moved = await ed(() => { const p = document.querySelector('.dict-pill.float').getBoundingClientRect(), b = document.querySelector('.textbox[data-id="pb1"]').getBoundingClientRect(); return p.bottom < b.top || p.top > b.bottom || p.right < b.left || p.left > b.right; });
  check('notes: a box in the pill\'s place moves the pill out of the way', moved);
  await ed(() => { const b = document.querySelector('.textbox[data-id="pb1"]'); b.setAttribute('style', b.dataset.was); });
  // a click on the microphone finishes and inserts
  await noteMic.click();
  await win.waitForFunction(() => !document.querySelector('.dict-pill') && !document.querySelector('.mic-btn.on') && !document.querySelector('.mic-btn.busy'), null, { timeout: 20000 });
  check('notes: a click on the microphone finishes and inserts into the box', /^Note ?fake streamed [\d.]+ s cpu\.$/i.test(await boxText('pb1')) && await micFree(), await boxText('pb1'));
  // dark, and 390 px
  await fresh();
  await ed(() => { document.documentElement.dataset.theme = 'dark'; });
  await noteMic.click();
  await npill.waitFor();
  await win.waitForTimeout(1100);
  await shot('note-dark-recording');
  await noteMic.click();
  await gone();
  await ed(() => { document.documentElement.dataset.theme = 'light'; });
  await win.setViewportSize({ width: 390, height: 844 });
  await win.waitForTimeout(300);
  await ed(() => window.__app.active.aiPanel.close());
  await openBox('pb1b', 420);
  await fresh();
  await ed(() => window.__app.active.micBtn.click());
  await npill.waitFor();
  await win.waitForTimeout(900);
  const narrowNote = await ed(() => { const p = document.querySelector('.dict-pill.float').getBoundingClientRect(); return { inWindow: p.left >= 0 && p.right <= innerWidth && p.top >= 0 && p.bottom <= innerHeight, width: p.width }; });
  await shot('note-light-390');
  await ed(() => window.__app.active.micBtn.click());
  await gone();
  check('notes: the pill fits at 390 px', narrowNote.inWindow && narrowNote.width >= 200, JSON.stringify(narrowNote));
  await win.setViewportSize({ width: 1500, height: 940 });
  await win.waitForTimeout(300);
  await win.keyboard.press('Escape');
  await win.keyboard.press('Control+j');
  await input.waitFor();

  // ---- the dictation key: Ctrl+Shift+D ----
  const dictating = () => ed(() => !!window.__app.dictation.on);
  const piece = (id) => boxText(id);
  await openBox('pk1', 300);
  await fresh();
  await win.keyboard.press('Control+Shift+D'); // a tap starts
  await npill.waitFor();
  await win.waitForTimeout(1200);
  const tapOn = await dictating();
  await win.keyboard.press('Control+Shift+D'); // the next tap finishes
  await gone();
  check('Ctrl+Shift+D, tap: with the caret in a box it starts and the next tap finishes into that box', tapOn && /^Note ?fake streamed/.test(await piece('pk1')) && await micFree(), await piece('pk1'));
  await fresh();
  await openBox('pk2', 360);
  await win.keyboard.down('Control'); await win.keyboard.down('Shift'); await win.keyboard.down('D');
  await npill.waitFor();
  await win.waitForTimeout(700); // longer than a tap
  for (let i = 0; i < 4; i++) { await win.keyboard.down('D'); await win.waitForTimeout(40); } // key repeat
  const heldOn = await dictating();
  await win.keyboard.up('D');
  await gone();
  await win.keyboard.up('Shift'); await win.keyboard.up('Control');
  check('Ctrl+Shift+D, hold: records while held, finishes on release, key repeat does not retrigger', heldOn && /^Note ?fake streamed/.test(await piece('pk2')) && await micFree(), await piece('pk2'));
  // objects selected, no text being edited: it still duplicates
  await win.keyboard.press('Escape');
  const nBefore = await ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id).texts.length; });
  await ed(() => { const e = window.__app.active; e.tools.select(0, e.pages[0].id, new Set(), new Set(['pk1']), new Set()); document.activeElement?.blur?.(); });
  await win.keyboard.press('Control+Shift+D');
  await win.waitForTimeout(500);
  const dup = await ed(() => { const e = window.__app.active; return { n: e.pageData(e.pages[0].id).texts.length, pill: !!document.querySelector('.dict-pill') }; });
  check('Ctrl+Shift+D with objects selected still duplicates them (no dictation)', dup.n === nBefore + 1 && !dup.pill, JSON.stringify([nBefore, dup]));
  // nothing selected, chat visible: it dictates into the chat
  await input.fill('');
  await ed(() => { window.__app.active.tools.clearSelection(); document.activeElement?.blur?.(); });
  await fresh();
  await win.keyboard.press('Control+Shift+D');
  await pill.waitFor();
  await win.waitForTimeout(1000);
  await win.keyboard.press('Control+Shift+D');
  await gone();
  check('Ctrl+Shift+D with nothing selected and the chat open dictates into the chat', /^fake streamed/.test(await input.inputValue()) && await micFree(), await input.inputValue());
  // the caret in the chat composer
  await input.fill('');
  await input.focus();
  await win.keyboard.press('Control+Shift+D');
  await pill.waitFor();
  await win.waitForTimeout(700);
  await win.keyboard.press('Escape');
  await gone();
  check('Ctrl+Shift+D in the chat composer dictates there; Esc discards', await input.inputValue() === '');
  // A custom binding replaces the default and updates both microphone hints.
  await ed(() => {
    const app = window.__app;
    window.__oldKeys = app.settings.keys;
    app.settings.keys = { ...app.settings.keys, dictate: 'Ctrl+Alt+K' };
    app.refreshShortcutLabels();
  });
  await input.press('Control+Shift+D');
  const replaced = !(await dictating());
  await input.press('Control+Alt+k');
  await pill.waitFor();
  check('custom dictation key and microphone hints', replaced && (await chatMic.getAttribute('title')).includes('Ctrl+Alt+K') && (await noteMic.getAttribute('title')).includes('Ctrl+Alt+K'));
  await win.keyboard.press('Escape');
  await gone();
  await ed(() => { window.__app.settings.keys = window.__oldKeys; window.__app.refreshShortcutLabels(); });
  // the window loses the focus while the key is held
  await fresh();
  await win.keyboard.down('Control'); await win.keyboard.down('Shift'); await win.keyboard.down('D');
  await pill.waitFor();
  await win.waitForTimeout(700);
  await ed(() => window.dispatchEvent(new Event('blur')));
  await gone();
  await win.keyboard.up('D'); await win.keyboard.up('Shift'); await win.keyboard.up('Control');
  check('losing the window focus while the key is held finishes the recording', /^fake streamed/.test(await input.inputValue()) && await micFree(), await input.inputValue());

  // ---- everything that ends a dictation leaves no pill and no open microphone ----
  const toastText = () => ed(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | '));
  await input.fill('');
  await fresh();
  await chatMic.click();
  await pill.waitFor();
  await ed(() => { window.__app.dictation.session.heard = 300 * 16000; }); // the 5 minutes are over at the next buffer
  await gone();
  check('the 5 minute limit ends the pill and inserts the text', /5 minutes/.test(await toastText()) && /^fake streamed/.test(await input.inputValue()) && await micFree(), await toastText());
  await input.fill('');
  await fresh();
  await chatMic.click();
  await pill.waitFor();
  await win.waitForTimeout(700);
  await ed(async () => { window.__other = (await window.api.speechBegin({})).session; });
  await gone();
  await ed(() => window.api.speechCancel(window.__other));
  check('another window taking the dictation ends the pill (the words said so far are inserted)', /another window/i.test(await toastText()) && await micFree(), await toastText());
  await input.fill('');
  await fresh();
  await chatMic.click();
  await pill.waitFor();
  // Keep the detached input for inspection. Locking Pro closes the chat.
  await ed(() => { window.__draft = document.querySelector('.chat-input'); window.__app.agreementPending = true; });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('licence:changed', { pro: false })));
  await gone();
  check('losing Pro ends the pill and inserts nothing', await ed(() => window.__draft.value === '') && await micFree());
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('licence:changed', { pro: true })));
  await win.waitForFunction(() => window.__app.hasPro());
  await ed(() => { window.__app.agreementPending = false; window.__app.active.aiPanel.open(); });
  await ed(() => { window.__gum = navigator.mediaDevices.getUserMedia; navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error('Permission denied')); });
  await chatMic.click();
  await win.waitForTimeout(800);
  const micError = { pill: await win.locator('.dict-pill').count(), on: await win.locator('.mic-btn.on').count(), toast: await toastText() };
  await ed(() => { navigator.mediaDevices.getUserMedia = window.__gum; });
  check('a microphone error shows no pill', micError.pill === 0 && micError.on === 0 && /could not be used/.test(micError.toast), JSON.stringify(micError));
  await fresh();
  await chatMic.click();
  await pill.waitFor();
  await win.locator('.ai-head button[title^="Close"]').click();
  await gone();
  check('closing the chat while recording ends the pill and frees the microphone', await micFree() && await win.locator('.ai-panel').count() === 0);
  // chat closed, nothing selected, no caret: the key does nothing
  await ed(() => { document.activeElement?.blur?.(); });
  await win.keyboard.press('Control+Shift+D');
  await win.waitForTimeout(700);
  check('Ctrl+Shift+D with nothing to dictate into does nothing', await win.locator('.dict-pill').count() === 0 && !(await dictating()));
  // a notebook that closes during a dictation
  await fresh();
  await ed(() => window.__app.active.micBtn.click());
  await npill.waitFor();
  await ed(() => window.__app.closeEditor(window.__app.active));
  await gone();
  check('closing the notebook while recording ends the pill and frees the microphone', await micFree());

  // ---- a window that goes away during a dictation ends it ----
  const begun = await ed(() => window.api.speechBegin({}));
  await win.reload({ waitUntil: 'load' });
  await win.waitForFunction(() => !!window.__app?.settings, null, { timeout: 20000 });
  const after = await ed(() => Promise.race([
    window.api.speechTranscribe(Float32Array.from({ length: 16000 }, (_, k) => 0.2 * Math.sin(k / 5)), {}).then((r) => r.text),
    new Promise((r) => setTimeout(() => r('still waiting'), 15000))]));
  check('a window reloaded while it dictates does not block audio files', begun.streaming === true && /^fake transcript/.test(after), JSON.stringify([begun, after]));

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

  // the add-on's switch is saved
  const saved = async () => { await ed(() => window.__app.saveSettings.flush()); return ed(async () => (await window.api.info()).settings.speech.enabled); };
  await win.getByRole('button', { name: '← All add-ons', exact: true }).click();
  await card.getByRole('switch').press('Space');
  const off = await saved();
  await card.getByRole('switch').press('Space');
  const on = await saved();
  check('the add-on\'s on/off switch is saved', off === false && on === true, JSON.stringify([off, on]));

  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
