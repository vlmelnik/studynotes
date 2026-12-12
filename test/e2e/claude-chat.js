// Chat with Claude Code inside StudyNotes (the Obsidian-plugin way): a fake
// `claude` (fixtures/fake-claude.js) receives the message, uses the StudyNotes
// MCP tools through the bridge in --mcp-config, and streams events back.
// Checks the settings, the chat panel, the tool use, resuming the conversation,
// the blocked built-in tools and the "not signed in" message.
// usage: xvfb-run -a -s "-screen 0 1600x1000x24" node test/e2e/claude-chat.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const { check, errors, finish } = require('./harness/report');
const { launch, root } = require('./harness/app');
const { at, chooseDropdown } = require('./harness/page');
const { worksheetPdf } = require('../fixtures/worksheet');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-cc-'));
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\sn-cc-test-${process.pid}` : path.join(tmp, 'mcp.sock');
  const fake = (name) => {
    const script = path.join(root, 'test', 'e2e', 'fixtures', name + '.js');
    if (process.platform !== 'win32') return script;
    const bin = path.join(tmp, name + '.cmd');
    fs.writeFileSync(bin, '@"' + process.execPath + '" "' + script + '" %*\r\n');
    return bin;
  };
  const claude = fake('fake-claude'), codex = fake('fake-codex');
  const pdf = path.join(tmp, 'Practice worksheet.pdf');
  fs.writeFileSync(pdf, await worksheetPdf());
  const { app, win, ed } = await launch({ tmp, env: { STUDYNOTES_MCP_PIPE: pipe, STUDYNOTES_CLAUDE_BIN: claude, STUDYNOTES_CODEX_BIN: codex, STUDYNOTES_SPEECH_FAKE: '1' } });
  await win.waitForFunction(() => window.__app && document.querySelector('.library'));
  const rel = await ed(async (f) => (await window.api.importFiles('', [f]))[0], pdf);
  await ed((r) => window.__app.openNotebook(r), rel);
  await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
  await win.waitForTimeout(800);

  // ---- settings ----
  await ed(() => window.__app.showSettings('ai'));
  const ai = win.locator('.ai-settings');
  check('Settings: with an assistant installed the AI button is already on', await ai.getByRole('switch', { name: 'AI button in notebooks' }).isChecked());
  await chooseDropdown(win, ai.getByLabel('Chat with', { exact: true }), 'claude');
  const provider = ai.locator('[data-provider=claude][data-state=ready]');
  await provider.waitFor();
  const found = await provider.locator('.provider-path').textContent();
  check('Settings: Claude Code is found', found.includes(path.basename(claude)), found);
  check('Settings: the note about the terms is shown', await ai.locator('.ai-note:visible', { hasText: 'not settled' }).count() === 1);
  await provider.locator('summary').click();
  await chooseDropdown(win, ai.getByLabel('Claude Code model'), 'sonnet');
  await win.getByRole('button', { name: 'Done', exact: true }).click();
  const cfg = await ed(() => window.__app.settings.ai);
  check('settings saved: via Claude Code, model', cfg.via === 'claudecode' && cfg.ccModel === 'sonnet' && cfg.enabled, JSON.stringify(cfg));

  // ---- chat ----
  await win.keyboard.press('Control+j');
  await win.locator('.chat-input').waitFor();
  check('Ctrl+J opens the chat', await win.locator('.chat-hello').isVisible());
  const g = await win.locator('.ai-resize').boundingBox();
  const w0 = await win.locator('.ai-panel').evaluate((el) => el.offsetWidth);
  await win.mouse.move(g.x + 3, g.y + 200); await win.mouse.down(); await win.mouse.move(g.x - 150, g.y + 200, { steps: 5 }); await win.mouse.up();
  const w1 = await win.locator('.ai-panel').evaluate((el) => el.offsetWidth);
  check('the chat panel is wider after dragging its edge, and remembers it', w1 > w0 + 100 && await ed(() => window.__app.settings.aiPanelWidth) === w1, JSON.stringify({ w0, w1 }));
  // the header fits when the panel is at its narrowest
  const g2 = await win.locator('.ai-resize').boundingBox();
  await win.mouse.move(g2.x + 3, g2.y + 200); await win.mouse.down(); await win.mouse.move(g2.x + 600, g2.y + 200, { steps: 4 }); await win.mouse.up();
  const fit = await win.evaluate(() => { const x = document.querySelector('.ai-head button[title^="Close"]').getBoundingClientRect(); const p = document.querySelector('.ai-panel').getBoundingClientRect(); return { right: x.right, pr: p.right, w: window.innerWidth, pw: p.width }; });
  check('narrowest panel: the close button stays inside the panel and the window', fit.right <= fit.pr - 2 && fit.pr <= fit.w && fit.pw <= 290, JSON.stringify(fit));
  await win.locator('.chat-input').fill('What notebooks do I have? Fill the worksheet.');
  await win.locator('.chat-input').press('Enter');
  await win.locator('.chat-msg.assistant .chat-text').first().waitFor({ timeout: 20000 });
  await win.waitForFunction(() => !document.querySelector('.chat-msg.assistant .ai-wait'), null, { timeout: 20000 });
  const reply = await win.locator('.chat-msg.assistant').last().textContent();
  check('the answer streams in with the worksheet tools', /list notebooks/.test(reply) && /fill answers/.test(reply) && /Practice worksheet \(path: Practice worksheet, 1 pages/.test(reply), reply.slice(0, 300));
  check('Claude Code got only the StudyNotes tools', /flags: strict=true blocked=true allowed=11/.test(reply), reply);
  check('read_notebook describes the figure, questions and filled status', /"kind":"figure"/.test(reply) && /Compare the two cases/.test(reply) && /filled after: 2/.test(reply), reply);
  check('add_text refuses to write on the PDF', /Use fill_answers for PDF answer boxes/.test(reply), reply);
  check('oversized answer reports fits_chars', /"area":"p1:a3","ok":false,"fits_chars":[1-9]/.test(reply), reply);
  const page = await ed(() => {
    const e = window.__app.active, p = e.pages[0];
    return e.pageData(p.id).texts;
  });
  check('fill_answers creates two editable boxes, preserves rich text and uses default and explicit colours',
    page.length === 2 && page[0].c === '#000000' && page[1].c === '#334455'
      && /<b>value<\/b>/.test(page[0].html) && /data-v="x=2"/.test(page[1].html)
      && page[0].x >= 44 && page[0].y >= 99 && page[0].y + page[0].h <= 144
      && page[1].x >= 44 && page[1].y >= 220 && page[1].y + page[1].h <= 263, JSON.stringify(page));
  check('the change is one Ctrl+Z away', await ed(() => { window.__app.active.tools.clearSelection(true); window.__app.active.undo(); return !window.__app.active.pageData(window.__app.active.pages[0].id).texts.length; }));

  // ---- the conversation continues (resume) ----
  await win.locator('.chat-input').fill('and now?');
  await win.locator('.chat-input').press('Enter');
  await win.waitForFunction(() => document.querySelectorAll('.chat-msg.assistant').length === 2 && !document.querySelector('.chat-msg.assistant .ai-wait'), null, { timeout: 20000 });
  check('the next message resumes the same conversation', /resumed sess-1/.test(await win.locator('.chat-msg.assistant').last().textContent()));

  // ---- not signed in ----
  await win.getByRole('button', { name: 'New chat', exact: true }).click();
  await win.locator('.chat-input').fill('not signed in test');
  await win.locator('.chat-input').press('Enter');
  await win.locator('.chat-msg.assistant .ai-error').waitFor({ timeout: 20000 });
  check('not signed in: says how to sign in', /run "claude" and sign in/.test(await win.locator('.chat-msg.assistant .ai-error').textContent()));

  // ---- attachments: a picture, a PDF and a text file; Claude puts the picture into the notes ----
  const png = (() => {
    const zlib = require('zlib');
    const w = 60, hh = 30, raw = Buffer.alloc((w * 3 + 1) * hh);
    for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) raw.set([30, 120, 220], y * (w * 3 + 1) + 1 + x * 3);
    const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
    const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(hh, 4); ihdr.set([8, 2, 0, 0, 0], 8);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  })();
  fs.writeFileSync(path.join(tmp, 'circuit.png'), png);
  fs.writeFileSync(path.join(tmp, 'notes.txt'), 'hello from a file');
  await win.getByRole('button', { name: 'New chat', exact: true }).click();
  await win.locator('.ai-panel input[type=file]').setInputFiles([path.join(tmp, 'circuit.png'), pdf, path.join(tmp, 'notes.txt')]);
  await win.waitForFunction(() => document.querySelectorAll('.chat-files .chat-file').length === 3);
  check('attached files show as chips', (await win.locator('.chat-files .chat-file').allTextContents()).join('|').includes('circuit.png'));
  const itemsBefore = await ed(() => window.__app.active.pageData(window.__app.active.pages[0].id).items.length);
  await win.locator('.chat-input').fill('picture test');
  await win.locator('.chat-input').press('Enter');
  await win.waitForFunction(() => document.querySelectorAll('.chat-msg.assistant').length === 1 && !document.querySelector('.chat-msg.assistant .ai-wait'), null, { timeout: 20000 });
  const pic = await win.locator('.chat-msg.assistant').last().textContent();
  check('Claude gets the picture and the PDF as attachments and the text file in the message', /seen: images=1 documents=1 text-file=true/.test(pic), pic);
  check('the answer is shown as Markdown (bold, list)', await win.locator('.chat-msg.assistant .chat-text.md b').count() > 0 && await win.locator('.chat-msg.assistant .chat-text.md li').count() === 2);
  const after = await ed(() => window.__app.active.pages.map((p) => window.__app.active.pageData(p.id).items.filter((it) => it.type === 'img').length).reduce((a, b) => a + b, 0));
  check('the attached picture is placed in the notebook', after === itemsBefore + 1 && /Wrote 2 block/.test(pic), JSON.stringify({ itemsBefore, after, pic }));
  if (process.env.SHOT) { fs.mkdirSync(process.env.SHOT, { recursive: true }); await win.screenshot({ path: path.join(process.env.SHOT, 'chat-files.png') }); }
  check('the user message lists its files', (await win.locator('.chat-msg.user .chat-file').count()) === 3);

  // ---- copy selected assistant text with Ctrl+C, right-click menu, and hover copy buttons ----
  const readClip = () => app.evaluate(async ({ clipboard }) => clipboard.readText());
  const writeClip = (s) => app.evaluate(async ({ clipboard }, text) => clipboard.writeText(text), s);
  // the real clipboard is used only on CI: locally it would overwrite the user's clipboard
  const clipWorks = !!process.env.CI && await app.evaluate(async ({ clipboard }) => {
    try { await clipboard.writeText('sn-clip-probe'); return (await clipboard.readText()) === 'sn-clip-probe'; } catch { return false; }
  });
  if (clipWorks) await writeClip('');
  await win.evaluate((v) => { window.__realClip = v; }, clipWorks);
  const selectedText = await win.evaluate(() => {
    window.__testApi.clear();
    window.__copyEvents = [];
    window.__onCopy = (e) => { window.__copyEvents.push({ sel: window.getSelection().toString(), prevented: e.defaultPrevented }); if (!window.__realClip) e.preventDefault(); };
    document.addEventListener('copy', window.__onCopy);
    const el = document.querySelector('.chat-msg.assistant .chat-text.md b');
    document.activeElement?.blur?.();
    const r = document.createRange();
    r.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    return sel.toString();
  });
  await win.keyboard.press('Control+c');
  await win.waitForTimeout(150);
  const ctrlCCopied = clipWorks ? await readClip() : '';
  const copyMeta = await win.evaluate(() => {
    document.removeEventListener('copy', window.__onCopy);
    return { events: window.__copyEvents, editorCopy: window.__testApi.calls().includes('clip:write') };
  });
  check('Ctrl+C copies selected assistant text instead of notebook objects',
    selectedText.length > 5 && !copyMeta.editorCopy
      && copyMeta.events.some((ev) => ev.sel === selectedText && !ev.prevented)
      && (!clipWorks || ctrlCCopied === selectedText),
    JSON.stringify({ selectedText, ctrlCCopied, clipWorks, copyMeta }));

  if (!clipWorks) {
    await win.evaluate(() => { window.__copiedText = ''; window.__testApi.stub('clip:text', (t) => { window.__copiedText = String(t || ''); }); });
  }
  const lastCopied = async () => (clipWorks ? readClip() : win.evaluate(() => window.__copiedText));
  const resetCopied = async () => (clipWorks ? writeClip('') : win.evaluate(() => { window.__copiedText = ''; }));

  await resetCopied();
  await win.locator('.chat-msg.assistant .chat-text.md b').first().click({ button: 'right' });
  const copyMenuItem = win.locator('.menu .menu-item', { hasText: 'Copy' });
  await copyMenuItem.waitFor({ timeout: 3000 });
  await copyMenuItem.click();
  await win.waitForTimeout(150);
  const ctxCopied = await lastCopied();
  check('right-click on chat selection offers Copy and copies selected text', ctxCopied === selectedText, JSON.stringify({ selectedText, ctxCopied }));

  await resetCopied();
  await win.evaluate(() => window.getSelection()?.removeAllRanges());
  await win.mouse.move(10, 10);
  await win.waitForTimeout(200);
  const assistantRow = win.locator('.chat-row.assistant').last();
  const assistantCopy = assistantRow.locator('.chat-copy');
  const hiddenOp = await assistantCopy.evaluate((el) => getComputedStyle(el).opacity);
  await assistantRow.hover();
  await win.waitForTimeout(200);
  const hoverCheck = await assistantRow.evaluate((row) => {
    const msg = row.querySelector('.chat-msg').getBoundingClientRect();
    const btn = row.querySelector('.chat-copy').getBoundingClientRect();
    const op = getComputedStyle(row.querySelector('.chat-copy')).opacity;
    return { op, rightOfBubble: btn.left >= msg.right - 1 };
  });
  await assistantCopy.click();
  await win.waitForTimeout(150);
  const mdCopied = await lastCopied();
  const hasCopiedState = await assistantCopy.evaluate((el) => el.classList.contains('copied'));
  check('hover copy button appears right of assistant bubble and copies original markdown',
    hiddenOp === '0' && hoverCheck.op === '1' && hoverCheck.rightOfBubble && hasCopiedState
      && /^\*\*seen: images=1 documents=1 text-file=true\*\*/.test(mdCopied),
    JSON.stringify({ hiddenOp, hoverCheck, hasCopiedState, mdCopied }));

  await resetCopied();
  const userRow = win.locator('.chat-row.user').last();
  await userRow.hover();
  await win.waitForTimeout(200);
  const userHover = await userRow.evaluate((row) => {
    const msg = row.querySelector('.chat-msg').getBoundingClientRect();
    const btn = row.querySelector('.chat-copy').getBoundingClientRect();
    const op = getComputedStyle(row.querySelector('.chat-copy')).opacity;
    return { op, leftOfBubble: btn.right <= msg.left + 1 };
  });
  await userRow.locator('.chat-copy').click();
  await win.waitForTimeout(150);
  const userCopied = await lastCopied();
  check('hover copy button appears left of user bubble and copies user message',
    userHover.op === '1' && userHover.leftOfBubble && userCopied === 'picture test',
    JSON.stringify({ userHover, userCopied }));
  // a chat selection left behind must not take Ctrl+A / Ctrl+C away from the page
  await win.evaluate(() => {
    window.__testApi.stub('clip:write', () => true);
    const r = document.createRange();
    r.selectNodeContents(document.querySelector('.chat-msg.assistant .chat-text'));
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(r);
  });
  // page 2 is in view and has the placed picture for Ctrl+A to select
  await ed(() => { const e = window.__app.active; e.tools.clearSelection(); e.viewer.view(1).el.scrollIntoView({ block: 'start' }); e.setTool('select'); });
  await win.waitForTimeout(300);
  const [px, py] = await at(ed, 40, 40, 1);
  const onPage = await ed(([x, y]) => window.__app.active.viewer.hit(x, y)?.index === 1 && !!document.elementFromPoint(x, y)?.closest('.viewer'), [px, py]);
  await win.mouse.click(px, py);
  await win.evaluate(() => window.__testApi.clear());
  await win.keyboard.press('Control+a');
  const pageSel = await ed(() => !!window.__app.active.tools.sel);
  await win.keyboard.press('Control+c');
  await win.waitForTimeout(150);
  const pageCopy = await win.evaluate(() => ({
    chatSel: window.getSelection().toString().length,
    wrote: window.__testApi.calls().includes('clip:write'),
  }));
  check('after clicking the page, Ctrl+A / Ctrl+C work on the page again, not on the old chat selection',
    onPage && pageCopy.chatSel === 0 && pageSel && pageCopy.wrote, JSON.stringify({ ...pageCopy, pageSel, onPage }));
  await win.evaluate(() => window.__testApi.unstub('clip:write'));
  await ed(() => window.__app.active.tools.clearSelection());
  if (!clipWorks) await win.evaluate(() => window.__testApi.unstub('clip:text'));

  // ---- history ----
  await win.getByRole('button', { name: 'Chat history' }).click();
  await win.locator('.chat-hist-row').first().waitFor();
  const rows = await win.locator('.chat-hist-row').count();
  if (process.env.SHOT) await win.screenshot({ path: path.join(process.env.SHOT, 'chat-history.png') });
  check('history: all chats, newest first', rows === 3 && /picture test/.test(await win.locator('.chat-hist-row').first().textContent()), String(rows));
  await win.locator('.chat-hist-open', { hasText: 'What notebooks do I have' }).click();
  await win.locator('.chat-msg.assistant').nth(1).waitFor();
  check('history: an old chat opens with its messages and continues its session', /resumed sess-1/.test(await win.locator('.chat-msg.assistant').nth(1).textContent()) && await win.evaluate(() => window.__app.active.aiPanel.chat.sessionId === 'sess-1'));
  await win.getByRole('button', { name: 'Chat history' }).click();
  await win.locator('.chat-hist-row', { hasText: 'not signed in test' }).getByRole('button', { name: /Delete chat/ }).click();
  await win.waitForFunction(() => document.querySelectorAll('.chat-hist-row').length === 2);
  const stored = JSON.parse(fs.readFileSync(path.join(tmp, 'u', 'chats.json'), 'utf8')).chats;
  check('history is saved on this computer, without the deleted chat and without file contents', stored.length === 2 && !JSON.stringify(stored).includes('hello from a file') && !stored.some((c) => /not signed in/.test(c.title)), JSON.stringify(stored.map((c) => c.title)));

  // ---- chat settings ----
  await win.getByRole('button', { name: 'Chat settings' }).click();
  await win.getByLabel('Your instructions for the chat').fill('Always answer in German.');
  await win.getByLabel('Your instructions for the chat').press('Tab');
  await win.locator('.chat-settings').getByLabel('Notes text size').fill('17');
  await win.locator('.chat-settings').getByLabel('Notes text size').press('Tab');
  if (process.env.SHOT) await win.screenshot({ path: path.join(process.env.SHOT, 'chat-settings.png') });
  const st = await ed(() => ({ mine: window.__app.settings.ai.ccInstructions, nb: window.__app.active.doc.nb.notesStyle, app: window.__app.settings.notesStyle }));
  check('chat settings: own instructions, and a notes style for this notebook only', st.mine === 'Always answer in German.' && st.nb && st.nb.fs === 17 && !(st.app && st.app.fs === 17), JSON.stringify(st));

  // ---- a recording: off → points to the add-on; on → transcribed on this computer, Claude gets the text ----
  const wav = (() => {
    const sr = 22050, n = Math.round(sr * 2.5), b = Buffer.alloc(44 + n * 2);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 440 * i / sr)), 44 + i * 2);
    return b;
  })();
  fs.writeFileSync(path.join(tmp, 'lecture.wav'), wav);
  await win.getByRole('button', { name: 'Chat settings' }).click(); // back to the chat
  await win.getByRole('button', { name: 'New chat', exact: true }).click();
  await win.locator('.ai-panel input[type=file]').setInputFiles(path.join(tmp, 'lecture.wav'));
  await win.locator('.toast', { hasText: 'Speech to text' }).waitFor();
  check('a recording without the add-on: says where to switch it on', (await win.locator('.chat-files .chat-file').count()) === 0);
  await ed(() => window.__app.showSettings('addons'));
  const spCard = win.locator('.addon', { has: win.locator('.addon-title b', { hasText: /^Speech to text$/ }) });
  check('Add-ons: "Speech to text" is there and off', await spCard.isVisible() && !(await spCard.getByRole('switch').isChecked()));
  await spCard.getByRole('switch').press('Space');
  await spCard.click();
  await win.getByRole('button', { name: 'Speech model', exact: true }).click();
  await win.getByRole('menuitemradio').first().waitFor(); // (count() does not wait)
  const modelCount = await win.getByRole('menuitemradio').count();
  await win.keyboard.press('Escape'); // (the open list can cover the next dropdown)
  await win.getByRole('button', { name: 'Language of the recordings', exact: true }).click();
  const selectedLanguage = await win.getByRole('menuitemradio', { checked: true }).getAttribute('data-value');
  // the state of the model is asked of the main process: it arrives after the page
  await win.locator('.addon-state', { hasText: /offline/ }).first().waitFor({ timeout: 10000 }).catch(() => {});
  const state = await win.locator('.addon-state').first().textContent();
  console.log('DEBUG', JSON.stringify(await win.evaluate(async () => ({ states: [...document.querySelectorAll('.addon')].map((c) => [c.querySelector('.addon-title b')?.textContent, c.querySelector('.addon-state')?.textContent, c.isConnected]).slice(0, 4), n: document.querySelectorAll('.addon-grid').length, line: document.querySelector('.addon .addon-settings')?.innerText, status: await window.api.speechStatus(window.__app.settings.speech.model).catch((e) => String(e)), speech: window.__app.settings.speech }))));
  check('its page: model, language (automatic), the model on this computer',
    modelCount === 5 && selectedLanguage === 'auto' && /offline/.test(state), JSON.stringify({ modelCount, selectedLanguage, state }));
  await chooseDropdown(win, win.getByRole('button', { name: 'Language of the recordings', exact: true }), 'german');
  await win.getByRole('button', { name: 'Done', exact: true }).click();
  await win.locator('.ai-panel input[type=file]').setInputFiles(path.join(tmp, 'lecture.wav'));
  await win.waitForFunction(() => { const c = document.querySelector('.chat-files .chat-file'); return c && /transcript/.test(c.textContent) && !c.querySelector('.chat-file-busy'); }, null, { timeout: 20000 });
  await win.locator('.chat-input').fill('transcript test');
  await win.locator('.chat-input').press('Enter');
  await win.waitForFunction(() => document.querySelectorAll('.chat-msg.assistant').length === 1 && !document.querySelector('.chat-msg.assistant .ai-wait'), null, { timeout: 20000 });
  const tx = await win.locator('.chat-msg.assistant').last().textContent();
  check('the recording is decoded (16 kHz) and transcribed in German, Claude gets the transcript', /fake transcript: 2\.5 s, german, base/.test(tx), tx);

  // "Automatic": the header names the language that was used. An older stored
  // language that was only the silent default of a German app is automatic too.
  const attach = async () => {
    const answers = await win.locator('.chat-msg.assistant').count();
    await win.locator('.ai-panel input[type=file]').setInputFiles(path.join(tmp, 'lecture.wav'));
    await win.waitForFunction(() => { const c = document.querySelector('.chat-files .chat-file'); return c && /transcript/.test(c.textContent) && !c.querySelector('.chat-file-busy'); }, null, { timeout: 20000 });
    await win.locator('.chat-input').fill('transcript test');
    await win.locator('.chat-input').press('Enter');
    await win.waitForFunction((n) => document.querySelectorAll('.chat-msg.assistant').length === n + 1 && !document.querySelector('.chat-msg.assistant .ai-wait'), answers, { timeout: 20000 });
    return win.locator('.chat-msg.assistant').last().textContent();
  };
  const before = await ed(() => ({ lang: window.__app.settings.lang, speech: { ...window.__app.settings.speech } }));
  await ed(() => { window.__app.settings.speech.fixedLanguage = 'auto'; });
  const auto = await attach();
  check('"Automatic": the transcript header names the detected language', /\(russian, made on this computer\)/.test(auto) && !/undefined/.test(auto), auto);
  await ed(() => { const s = window.__app.settings; s.lang = 'de'; delete s.speech.fixedLanguage; s.speech.language = 'german'; });
  const legacy = await attach();
  check('the silent default of an older version counts as "Automatic" for recordings', /\(russian, made on this computer\).*fake transcript: 2\.5 s, russian, base/.test(legacy), legacy);
  await ed((b) => { Object.assign(window.__app.settings, b); }, before);

  // ---- the same chat with ChatGPT (Codex) ----
  await ed(() => { window.__app.settings.ai.engine = 'codex'; });
  await win.locator('.chat-input').fill('codex test');
  await win.locator('.chat-input').press('Enter');
  await win.waitForFunction(() => /codex:/.test([...document.querySelectorAll('.chat-msg.assistant')].pop()?.textContent || '') && !document.querySelector('.chat-msg.assistant .ai-wait'), null, { timeout: 20000 });
  const cx = await win.locator('.chat-msg.assistant').last().textContent();
  check('ChatGPT (Codex): read-only, a new session (not Claude\'s), StudyNotes tools work', /list notebooks/.test(cx) && /sandbox=read-only/.test(cx) && /resumed=false/.test(cx) && /Practice worksheet/.test(cx), cx.slice(0, 300));
  await win.locator('.chat-input').fill('codex again');
  await win.locator('.chat-input').press('Enter');
  await win.waitForFunction(() => /resumed=true/.test([...document.querySelectorAll('.chat-msg.assistant')].pop()?.textContent || ''), null, { timeout: 20000 });
  check('the next message goes on with the Codex session', true);

  // ---- text tool: fitted even with Pro locked ----
  await ed(() => {
    const app = window.__app;
    app.info.pro.pro = false;
    app.active.aiPanel.close();
    app.showSettings('pen');
  });
  const locked = await ed(() => {
    const app = window.__app;
    return app.mcp.run('fill_answers', {
      notebook: app.active.rel, page: 1, answers: [{ area: 'p1:a3', blocks: [{ type: 'paragraph', text: 'Locked' }] }],
    }).then(() => '', (err) => err.message);
  });
  check('fill_answers is refused on Free', /StudyNotes Pro/.test(locked), locked);
  const color = win.getByLabel('Answer colour');
  check('answer colour defaults to black', await color.inputValue() === '#000000');
  await color.fill('#225588');
  await win.getByRole('button', { name: 'Done', exact: true }).click();
  const click = await ed(() => {
    const e = window.__app.active;
    e.viewer.scrollToPage(0);
    e.setTool('text');
    const worksheet = e.worksheet;
    e.worksheet = (p) => new Promise((resolve) => {
      e.releaseWorksheet = () => { e.worksheet = worksheet; resolve(worksheet.call(e, p)); };
    });
    const r = e.viewer.pageClientRect(0);
    return { x: r.left + 330 * e.viewer.zoom, y: r.top + 240 * e.viewer.zoom };
  });
  await win.mouse.click(click.x, click.y);
  await win.waitForFunction(() => document.activeElement?.classList.contains('textbox'));
  await win.keyboard.insertText('Manual ');
  await ed(() => window.__app.active.releaseWorksheet());
  await win.waitForFunction(() => {
    const e = window.__app.active;
    const t = e.pageData(e.pages[0].id).texts.find((t) => t.id === e.textEdit?.id);
    return t?.aw === false && document.activeElement?.dataset.id === t.id;
  });
  await win.keyboard.insertText('answer');
  const manual = await ed(() => {
    const e = window.__app.active;
    e.finishEditing(true);
    return e.pageData(e.pages[0].id).texts.at(-1);
  });
  check('clicking the empty right box types there with the configured colour on Free',
    manual.text === 'Manual answer' && manual.c === '#225588' && !manual.aw && manual.x === 266
      && manual.w === 190 && manual.y >= 220 && manual.y + manual.h <= 263, JSON.stringify(manual));

  const existing = win.locator(`.textbox[data-id="${manual.id}"]`);
  await existing.click();
  await win.keyboard.press('End');
  await win.keyboard.insertText(' edited');
  const edited = await ed(() => {
    const e = window.__app.active;
    e.finishEditing(true);
    return e.pageData(e.pages[0].id).texts.map((t) => t.text);
  });
  check('clicking existing worksheet text edits the same box', JSON.stringify(edited) === JSON.stringify(['Manual answer edited']), JSON.stringify(edited));

  // ---- draw: a B-H loop into a figure area, a buck converter into a box ----
  const drawPdf = path.join(tmp, 'Drawing worksheet.pdf');
  fs.writeFileSync(drawPdf, await worksheetPdf({ fourQuadrant: true }));
  const drawRel = await ed(async (f) => {
    const app = window.__app;
    app.info.pro.pro = true;
    app.settings.ai.engine = 'claude';
    return (await window.api.importFiles('', [f]))[0];
  }, drawPdf);
  await ed((r) => window.__app.openNotebook(r), drawRel);
  await win.waitForFunction((r) => window.__app.active?.rel === r && window.__app.active.viewer?.views.size > 0, drawRel);
  await win.keyboard.press('Control+j');
  await win.locator('.chat-input').waitFor();
  await win.getByRole('button', { name: 'New chat', exact: true }).click();
  await win.locator('.chat-input').fill('Draw the worksheet');
  await win.locator('.chat-input').press('Enter');
  await win.waitForFunction(() => /Drew|Error|error/.test([...document.querySelectorAll('.chat-msg.assistant')].pop()?.textContent || '')
    && !document.querySelector('.chat-msg.assistant .ai-wait'), null, { timeout: 30000 });
  const drew = await win.locator('.chat-msg.assistant').last().textContent();
  check('read_notebook gives the figure its data range and the box its size',
    /"kind":"figure"[^\n]*"data_range":\{"x":\[-1\.11,1\.11\]/.test(drew) && /"id":"p1:a1","kind":"box"[^\n]*"size":\[412,45\]/.test(drew), drew.slice(0, 600));
  check('draw reports both drawings without left-out items',
    /Drew 6 item\(s\) on page 1 in p1:a4/.test(drew) && /Drew 21 item\(s\) on page 1 in p1:a1/.test(drew) && !/Left out/.test(drew), drew.slice(-600));
  const pageInk = () => ed(() => {
    const e = window.__app.active, d = e.pageData(e.pages[0].id);
    return { strokes: d.strokes.map((s) => ({ t: s.t, c: s.c, s: s.s, sh: s.sh, p: s.p })), texts: d.texts.map(({ text, x, y, w, h, c, aw }) => ({ text, x, y, w, h, c, aw })) };
  });
  const ink = await pageInk();
  const pts = (st) => Array.from({ length: st.p.length / 3 }, (_, i) => [st.p[i * 3], st.p[i * 3 + 1]]);
  const inRect = (r) => (st) => pts(st).every(([x, y]) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1);
  const figureInk = ink.strokes.filter(inRect({ x0: 63, y0: 333, x1: 267, y1: 457 }));
  const boxInk = ink.strokes.filter(inRect({ x0: 43, y0: 98, x1: 457, y1: 145 }));
  // The Answer colour set above (#225588) is the default ink colour.
  check('every stroke is pen ink in the answer colour inside the figure or the box',
    ink.strokes.length > 30 && figureInk.length + boxInk.length === ink.strokes.length && figureInk.length >= 4 && boxInk.length > 20
      && ink.strokes.every((s) => s.t === 'pen' && s.c === '#225588' && s.sh === 1 && s.s > 0.5 && s.s < 2),
    JSON.stringify({ n: ink.strokes.length, figure: figureInk.length, box: boxInk.length, first: { ...ink.strokes[0], p: ink.strokes[0]?.p.slice(0, 6) } }));
  const labels = ink.texts.map((t) => t.text);
  check('labels are text boxes: B, H, B_r, H_c and the parts',
    ['B', 'H', 'B_r', 'H_c', 'V_{in}', 'S', 'D', 'L', 'C', 'R = 10 Ω'].every((l) => labels.includes(l)) && ink.texts.every((t) => t.aw && t.c === '#225588'),
    JSON.stringify(ink.texts));
  if (process.env.SHOT) await win.screenshot({ path: path.join(process.env.SHOT, 'worksheet-draw.png') });
  const loopOnly = await ed(() => { const e = window.__app.active; e.tools.clearSelection(true); e.undo(); const d = e.pageData(e.pages[0].id); return { strokes: d.strokes.length, texts: d.texts.map((t) => t.text) }; });
  check('one Ctrl+Z removes the whole schematic and keeps the loop',
    loopOnly.strokes === figureInk.length && JSON.stringify(loopOnly.texts) === JSON.stringify(['B_r', 'H_c', 'H', 'B']), JSON.stringify(loopOnly));
  const none = await ed(() => { const e = window.__app.active; e.tools.clearSelection(true); e.undo(); const d = e.pageData(e.pages[0].id); return d.strokes.length + d.texts.length; });
  check('the next Ctrl+Z removes the loop with its labels', none === 0, String(none));

  // ---- composer: auto-grow, cap, focus-on-click, disabled send, paste file fallback, stop button ----
  const input = win.locator('.chat-input');
  const sendBtn = win.locator('.chat-send');
  const hEmpty = await input.evaluate((el) => el.getBoundingClientRect().height);
  check('composer starts compact with send button disabled when empty',
    hEmpty >= 40 && hEmpty <= 70 && await sendBtn.isDisabled(), JSON.stringify({ hEmpty }));

  await win.evaluate(() => document.activeElement?.blur?.());
  await win.locator('.chat-composer').click({ position: { x: 6, y: 6 } });
  check('clicking the empty part of the composer focuses the textarea',
    await win.evaluate(() => document.activeElement?.classList.contains('chat-input')));

  await input.fill('line\n'.repeat(6) + 'end');
  const hMid = await input.evaluate((el) => el.getBoundingClientRect().height);
  check('composer grows with multi-line text and enables send button',
    hMid > hEmpty + 40 && !(await sendBtn.isDisabled()), JSON.stringify({ hEmpty, hMid }));

  await input.fill('line\n'.repeat(30) + 'end');
  const hCap = await input.evaluate((el) => ({ h: el.getBoundingClientRect().height, sh: el.scrollHeight, ch: el.clientHeight }));
  check('composer height is capped and scrolls on very long text',
    hCap.h <= 246 && hCap.sh > hCap.ch + 20, JSON.stringify(hCap));

  await input.fill('');
  const hReset = await input.evaluate((el) => el.getBoundingClientRect().height);
  check('composer shrinks back and disables send when cleared',
    Math.abs(hReset - hEmpty) <= 2 && await sendBtn.isDisabled(), JSON.stringify({ hEmpty, hReset }));

  // Explorer file-list paste fallback (stubbed clip:files)
  await win.evaluate((pngArr) => {
    window.__clipOpts = null;
    window.__testApi.stub('clip:files', (opts) => {
      window.__clipOpts = opts;
      return [
        { kind: 'pdf', name: 'pasted.pdf', bytes: new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]) },
        { kind: 'text', name: 'pasted.md', bytes: new TextEncoder().encode('# Hello') },
        { kind: 'image', name: 'pasted.png', bytes: new Uint8Array(pngArr) },
      ];
    });
    const dt = new DataTransfer();
    document.querySelector('.chat-input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, [...png]);
  await win.waitForFunction(() => document.querySelectorAll('.chat-composer .chat-files .chat-file').length === 3, null, { timeout: 5000 });
  const pastedCheck = await win.evaluate(() => {
    const names = [...document.querySelectorAll('.chat-composer .chat-files .chat-file-name')].map((el) => el.textContent);
    const opts = window.__clipOpts;
    window.__testApi.unstub('clip:files');
    return { names, opts };
  });
  check('pasting Explorer files falls back to clipboardFiles({ bytes: true }) and attaches PDF, text and image',
    pastedCheck.opts?.bytes === true
      && pastedCheck.names.includes('pasted.pdf')
      && pastedCheck.names.includes('pasted.md')
      && pastedCheck.names.includes('pasted.png')
      && !(await sendBtn.isDisabled()),
    JSON.stringify(pastedCheck));
  // Clear attached chips before stop test
  while (await win.locator('.chat-composer .chat-file .icon-btn').count() > 0) {
    await win.locator('.chat-composer .chat-file .icon-btn').first().click();
  }

  // Send button becomes Stop while running and stops the reply
  await input.fill('slow stop test');
  await sendBtn.click();
  await win.waitForFunction(() => document.querySelector('.chat-send')?.getAttribute('title') === 'Stop', null, { timeout: 10000 });
  const whileRunning = await sendBtn.evaluate((el) => ({ title: el.getAttribute('title'), disabled: el.disabled, stopClass: el.classList.contains('stop') }));
  await sendBtn.click();
  await win.waitForFunction(() => !document.querySelector('.chat-msg.assistant .ai-wait') && document.querySelector('.chat-send')?.getAttribute('title') === 'Send', null, { timeout: 10000 });
  check('send button becomes Stop while running and stops the reply',
    whileRunning.title === 'Stop' && !whileRunning.disabled && whileRunning.stopClass, JSON.stringify(whileRunning));

  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
