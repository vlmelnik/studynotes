// Study session: the bar over everything, copied text and pictures collected,
// region (snip) / screen captures, own notes, then the review in the main
// window – laid out without AI, and filed by Claude (fake Claude Code) with
// the pictures as attachments.
// usage: xvfb-run -a -s "-screen 0 1600x1000x24" node test/e2e/study.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const zlib = require('zlib');
const { check, errors, finish } = require('./harness/report');
const { launch, root } = require('./harness/app');

function png(w, hh) {
  const raw = Buffer.alloc((w * 3 + 1) * hh);
  for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) raw.set([(x * 255 / w) | 0, (y * 255 / hh) | 0, 160], y * (w * 3 + 1) + 1 + x * 3);
  const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(hh, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-study-'));
  const screenPng = path.join(tmp, 'screen.png');
  fs.writeFileSync(screenPng, png(1600, 1000));
  const clipPng = path.join(tmp, 'clip.png');
  fs.writeFileSync(clipPng, png(300, 200));
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\sn-study-test-${process.pid}` : path.join(tmp, 'mcp.sock');
  const clipboardFile = path.join(tmp, 'clipboard.json');
  const setClip = (value) => fs.writeFileSync(clipboardFile, JSON.stringify(value));
  setClip({ text: 'this was on the clipboard before' });
  const fakeClaude = path.join(root, 'test', 'e2e', 'fixtures', 'fake-claude.js');
  let claudeBin = fakeClaude;
  if (process.platform === 'win32') {
    claudeBin = path.join(tmp, 'fake-claude.cmd');
    fs.writeFileSync(claudeBin, '@"' + process.execPath + '" "' + fakeClaude + '" %*\r\n');
  }
  const { app, win, ed } = await launch({ tmp, env: {
    STUDYNOTES_STUDY_FAKE_SCREEN: screenPng, STUDYNOTES_STUDY_FAKE_CLIPBOARD: clipboardFile,
    STUDYNOTES_MCP_PIPE: pipe, STUDYNOTES_MCP_NO_LAUNCH: '1', STUDYNOTES_CLAUDE_BIN: claudeBin,
  } });
  await win.waitForFunction(() => window.__app && document.querySelector('.library'));
  if (process.env.DEBUG) { win.on('console', (m) => console.log('CONSOLE', m.type(), m.text().slice(0, 3000))); win.on('pageerror', (e) => console.log('STACK', e.stack)); }
  await ed(async () => { const r = await window.api.createNotebook('', { title: 'Semiconductors', paper: 'lined', pageCount: 1 }); await window.__app.openNotebook(r); });
  await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);

  const start = async (viaKey) => {
    const wait = app.waitForEvent('window');
    if (viaKey) { await ed(() => window.__app.active.tools.clearSelection(true)); await win.locator('.editor-body').click({ position: { x: 5, y: 5 } }).catch(() => {}); await win.keyboard.press('Control+E'); }
    else { await win.locator('.editor').getByRole('button', { name: 'More', exact: true }).click(); await win.getByRole('menuitem', { name: 'Study session…' }).click(); }
    const bar = await wait;
    await bar.waitForSelector('.sb-bar');
    check(`starts at once, no dialog${viaKey ? ' (Ctrl+E)' : ''}`, await win.locator('.modal').count() === 0);
    return bar;
  };
  const count = (bar) => bar.evaluate(() => Number(document.querySelector('.sb-count').textContent));
  const waitCount = (bar, n) => bar.waitForFunction((k) => Number(document.querySelector('.sb-count').textContent) === k, n, { timeout: 10000 });

  // ---- session 1: everything, then laid out without AI ----
  const bar = await start();
  check('the bar: small, on top, nothing collected yet (old clipboard ignored)', await count(bar) === 0 && await bar.getByRole('button', { name: 'Spoken note' }).count() === 1 && await bar.getByRole('button', { name: 'Region' }).count() === 0
    && await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /#sub=study/.test(w.webContents.getURL())).isAlwaysOnTop()));
  await setClip({ text: 'Donors add free electrons to the crystal.' });
  await waitCount(bar, 1);
  await setClip({ text: 'Donors add free electrons to the crystal.', image: clipPng });
  await waitCount(bar, 2);
  check('copied text and a copied picture are collected', true);
  await bar.evaluate(() => window.api.studyCapture('page')); // Alt+S
  await waitCount(bar, 3);
  const [snip] = await Promise.all([app.waitForEvent('window'), bar.evaluate(() => { window.api.studyCapture('region'); })]);
  await snip.waitForSelector('.snip-img[src^="data:"]');
  await snip.mouse.move(100, 100); await snip.mouse.down(); await snip.mouse.move(400, 300, { steps: 4 }); await snip.mouse.up().catch(() => {}); // the snip window closes on release
  await waitCount(bar, 4);
  check('Screen and Region (drawn on the screenshot) are collected', true);
  await bar.evaluate(() => window.api.studyNote('ask about the p-n junction')); // a spoken note
  await waitCount(bar, 5);
  await setClip({ text: '  Donors add free electrons to the  crystal. ' });
  await bar.waitForTimeout(1200);
  check('the same text again within minutes is not added twice', await count(bar) === 5);
  if (process.env.SHOT) { fs.mkdirSync(process.env.SHOT, { recursive: true }); await bar.screenshot({ path: path.join(process.env.SHOT, 'study-bar.png') }); }
  await bar.getByRole('button', { name: 'Finish' }).click();
  await win.locator('.study-review').waitFor({ timeout: 10000 });
  if (process.env.SHOT) { await win.waitForTimeout(800); await win.screenshot({ path: path.join(process.env.SHOT, 'study-review.png') }); }
  const shown = await win.locator('.study-item').count();
  check('Finish: the main window shows what was collected', shown === 5, String(shown));
  await win.waitForFunction(() => [...document.querySelectorAll('.study-item.pic img')].every((i) => i.src.startsWith('blob:')) && document.querySelectorAll('.study-item.pic img').length === 3);
  const rmCenter = await win.evaluate(() => {
    const btn = document.querySelector('.study-item.pic .study-rm');
    const svg = btn && btn.querySelector('svg');
    if (!btn || !svg) return null;
    const b = btn.getBoundingClientRect(), s = svg.getBoundingClientRect();
    return { dx: Math.abs((s.left + s.right) / 2 - (b.left + b.right) / 2), dy: Math.abs((s.top + s.bottom) / 2 - (b.top + b.bottom) / 2) };
  });
  check('remove button × is centred in its circle', !!rmCenter && rmCenter.dx < 0.5 && rmCenter.dy < 0.5, JSON.stringify(rmCenter));
  await win.locator('.study-item.note .study-rm').click();
  check('an item can be left out', await win.locator('.study-item').count() === 4);
  check('without Claude Code set up only "Lay out without AI" is offered', await win.locator('.modal').getByRole('button', { name: 'Claude writes the notes' }).count() === 0);
  await win.locator('.modal').getByRole('button', { name: 'Lay out without AI' }).click();
  await win.waitForFunction(() => window.__app.active.pages.length >= 2, null, { timeout: 10000 }).catch(async (e) => { console.log('TOASTS', await win.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent))); throw e; });
  const laid = await ed(() => { const e = window.__app.active; const ds = e.pages.slice(1).map((p) => e.pageData(p.id)); return { texts: ds.flatMap((d) => d.texts.map((t) => t.text)), pics: ds.reduce((n, d) => n + d.items.filter((i) => i.type === 'img').length, 0), page1: e.pageData(e.pages[0].id).texts.length }; });
  check('laid out on new pages after the open one: topic, the text, three pictures, not the left-out note', laid.texts[0] === 'Semiconductors' && laid.texts.some((t) => /Donors add free electrons/.test(t)) && laid.pics === 3 && !laid.texts.some((t) => /p-n junction/.test(t)) && laid.page1 === 0, JSON.stringify(laid));
  if (process.env.SHOT) { await ed(() => window.__app.active.viewer.scrollToPage(1)); await win.waitForTimeout(800); await win.screenshot({ path: path.join(process.env.SHOT, 'study-laid.png') }); }
  await ed(() => { window.__app.active.tools.clearSelection(true); window.__app.active.undo(); });
  check('one Ctrl+Z undoes it', await ed(() => window.__app.active.pages.length === 1));

  // ---- session 2: Ctrl+E starts, pauses into the chat, goes on; Claude files it ----
  await ed(() => { window.__app.settings.ai = { enabled: true, via: 'claudecode' }; });
  const bar2 = await start(true);
  await setClip({ text: 'n-type: more electrons than holes.' });
  await waitCount(bar2, 1);
  await bar2.evaluate(() => window.api.studyCapture('page'));
  await waitCount(bar2, 2);
  await win.keyboard.press('Control+E');
  await win.waitForFunction(() => /n-type: more electrons/.test(document.querySelector('.chat-input')?.value || '') && document.querySelectorAll('.chat-file').length === 1, null, { timeout: 10000 });
  const barShown = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /#sub=study/.test(w.webContents.getURL())).isVisible());
  check('Ctrl+E pauses: the bar goes, the text and the picture wait in the chat, no review yet', !(await barShown()) && await win.locator('.study-review').count() === 0);
  await win.locator('.editor-body').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await win.keyboard.press('Control+E');
  await bar2.waitForFunction(() => true);
  await win.waitForTimeout(400);
  check('Ctrl+E again goes on with the same session', await barShown() && await count(bar2) === 2);
  await bar2.getByRole('button', { name: 'Finish' }).click();
  await win.locator('.study-review').waitFor({ timeout: 10000 });
  await win.locator('.modal').getByLabel(/Wishes for the notes/).fill('focus on formulas');
  await win.locator('.modal').getByRole('button', { name: 'Claude writes the notes' }).click();
  await win.waitForFunction(() => /study: images=/.test(document.querySelector('.chat-msg.assistant')?.textContent || '') && !document.querySelector('.chat-msg.assistant .ai-wait'), null, { timeout: 30000 });
  const reply = await win.locator('.chat-msg.assistant').last().textContent();
  check('Claude gets the picture as an attachment, the material and the wishes', /study: images=1 lines=2 wishes=true textMarks=0 picMarks=0 explicit=false/.test(reply), reply);
  const filed = await ed(() => { const e = window.__app.active; return e.pages.map((p) => e.pageData(p.id).items.filter((i) => i.type === 'img').length); });
  check('Claude placed the captured picture in the notebook', filed.reduce((a, b) => a + b, 0) === 1 && filed[0] === 0, JSON.stringify(filed));

  // ---- session 3: review fed via test API – Picture vs Text roles ----
  const imgA = png(240, 160).toString('base64');
  const imgB = png(260, 180).toString('base64');
  const feedReview = () => ed(async ([a, b]) => {
    const rel = window.__app.active.rel;
    await window.__app.reviewStudy({
      topic: 'Optics', prompt: '', rel, summary: { minutes: 2 },
      items: [
        { id: 'c1', kind: 'region', at: 1000, app: 'Chrome', title: 'Optics', url: null, text: null, image: { hash: '11111111111111111111', width: 240, height: 160 }, count: 1 },
        { id: 'c2', kind: 'region', at: 2000, app: 'Chrome', title: 'Optics', url: null, text: null, image: { hash: '22222222222222222222', width: 260, height: 180 }, count: 1 },
      ],
      images: { '11111111111111111111': a, '22222222222222222222': b },
    });
    return true;
  }, [imgA, imgB]);

  // Without AI: no switch, no All-as buttons, no role hint
  await ed(() => { window.__app.settings.ai = { enabled: false }; });
  await feedReview();
  await win.locator('.study-review').waitFor({ timeout: 10000 });
  await win.waitForFunction(() => [...document.querySelectorAll('.study-item.pic img')].every((i) => i.src.startsWith('blob:')) && document.querySelectorAll('.study-item.pic img').length === 2);
  check('without AI: Picture/Text switch, header buttons and role hint are hidden',
    await win.locator('.study-role').count() === 0
    && await win.locator('.study-all-text').count() === 0
    && await win.locator('.study-all-pic').count() === 0
    && await win.locator('.study-role-hint').count() === 0);
  await win.locator('.modal').getByRole('button', { name: 'Discard' }).click();
  await win.waitForFunction(() => document.querySelectorAll('.study-review').length === 0);

  // With AI: default Picture, click toggle, keyboard T toggle, All as text / All as pictures, sent prompt marks
  await ed(() => { window.__app.settings.ai = { enabled: true, via: 'claudecode' }; });
  await feedReview();
  await win.locator('.study-review').waitFor({ timeout: 10000 });
  await win.waitForFunction(() => [...document.querySelectorAll('.study-item.pic img')].every((i) => i.src.startsWith('blob:')) && document.querySelectorAll('.study-item.pic img').length === 2);
  const tile1 = win.locator('.study-item.pic[data-id="c1"]');
  const tile2 = win.locator('.study-item.pic[data-id="c2"]');
  const roles = () => win.evaluate(() => [...document.querySelectorAll('.study-item.pic')].map((el) => ({
    id: el.dataset.id, role: el.dataset.role, isText: el.classList.contains('is-text'),
    label: el.querySelector('.study-role-label')?.textContent, pressed: el.querySelector('.study-role')?.getAttribute('aria-pressed'),
  })));
  const initRoles = await roles();
  check('with AI: switches default to Picture, header buttons and hint are shown',
    initRoles.length === 2 && initRoles.every((r) => r.role === 'picture' && !r.isText && r.label === 'Picture' && r.pressed === 'false')
    && await win.locator('.study-review').getByRole('button', { name: 'All as text' }).count() === 1
    && await win.locator('.study-review').getByRole('button', { name: 'All as pictures' }).count() === 1
    && /Text pictures are read by the AI/.test(await win.locator('.study-role-hint').textContent() || ''), JSON.stringify(initRoles));

  await tile1.locator('.study-role').click();
  const afterClick = await roles();
  check('clicking the switch toggles Picture to Text with tint',
    afterClick[0].role === 'text' && afterClick[0].isText && afterClick[0].label === 'Text' && afterClick[0].pressed === 'true'
    && afterClick[1].role === 'picture' && !afterClick[1].isText, JSON.stringify(afterClick));

  await tile2.focus();
  await win.keyboard.press('t');
  const afterKeyOn = await roles();
  await win.keyboard.press('t');
  const afterKeyOff = await roles();
  check('pressing T on a focused tile toggles it back and forth',
    afterKeyOn[1].role === 'text' && afterKeyOn[1].isText
    && afterKeyOff[1].role === 'picture' && !afterKeyOff[1].isText, JSON.stringify({ afterKeyOn, afterKeyOff }));

  await win.locator('.study-review').getByRole('button', { name: 'All as text' }).click();
  const afterAllText = await roles();
  await win.locator('.study-review').getByRole('button', { name: 'All as pictures' }).click();
  const afterAllPic = await roles();
  check('"All as text" and "All as pictures" switch every picture tile',
    afterAllText.every((r) => r.role === 'text' && r.isText)
    && afterAllPic.every((r) => r.role === 'picture' && !r.isText), JSON.stringify({ afterAllText, afterAllPic }));

  await tile1.locator('.study-role').click();
  const prevReplies = await win.locator('.chat-msg.assistant').count();
  await win.locator('.modal').getByRole('button', { name: 'Claude writes the notes' }).click();
  await win.waitForFunction((n) => {
    const msgs = document.querySelectorAll('.chat-msg.assistant');
    return msgs.length > n && /study: images=2/.test(msgs[msgs.length - 1].textContent || '') && !msgs[msgs.length - 1].querySelector('.ai-wait');
  }, prevReplies, { timeout: 30000 });
  const reply3 = await win.locator('.chat-msg.assistant').last().textContent();
  const sentPrompt = await ed(() => {
    const msgs = window.__app.active.aiPanel.chat?.messages || [];
    const users = msgs.filter((m) => m.role === 'user');
    return users[users.length - 1]?.text || '';
  });
  check('Claude receives both attachments with (text source) and (picture) marks and explicit instructions',
    /study: images=2 lines=2 wishes=false textMarks=1 picMarks=1 explicit=true/.test(reply3)
    && /picture 240x160 \(text source\)/.test(sentPrompt)
    && /picture 260x180 \(picture\)/.test(sentPrompt)
    && /read it and use its content as source text for the notes; never insert it as an image/.test(sentPrompt),
    JSON.stringify({ reply3, sentPrompt }));

  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
