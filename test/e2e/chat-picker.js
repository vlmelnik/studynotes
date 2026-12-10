// The chat's model picker (assistant, model, effort): the installed assistants
// are found and start from the AI panel without a trip to Settings, the picker
// offers what the CLIs report (fixtures/fake-claude.js, fake-codex.js), the
// choice goes to the CLI and is remembered.
// usage: xvfb-run -a -s "-screen 0 1600x1000x24" node test/e2e/chat-picker.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const { check, errors, finish } = require('./harness/report');
const { launch, root } = require('./harness/app');
const { worksheetPdf } = require('../fixtures/worksheet');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-picker-'));
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\sn-picker-test-${process.pid}` : path.join(tmp, 'mcp.sock');
  const fake = (name) => {
    const script = path.join(root, 'test', 'e2e', 'fixtures', name + '.js');
    if (process.platform !== 'win32') return script;
    const bin = path.join(tmp, name + '.cmd');
    fs.writeFileSync(bin, '@"' + process.execPath + '" "' + script + '" %*\r\n');
    return bin;
  };
  const env = { STUDYNOTES_MCP_PIPE: pipe, STUDYNOTES_CLAUDE_BIN: fake('fake-claude'), STUDYNOTES_CODEX_BIN: fake('fake-codex') };
  const pdf = path.join(tmp, 'Practice worksheet.pdf');
  fs.writeFileSync(pdf, await worksheetPdf());

  let app, win, ed;
  const start = async () => { ({ app, win, ed } = await launch({ tmp, env })); await win.waitForFunction(() => document.querySelector('.library')); };
  const openNotebook = async (rel) => {
    await ed((r) => window.__app.openNotebook(r), rel);
    await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
  };
  await start();
  const rel = await ed(async (f) => (await window.api.importFiles('', [f]))[0], pdf);
  await openNotebook(rel);

  // (made again after a restart: they belong to a window)
  let button, menu;
  const locate = () => { button = win.locator('.chat-model'); menu = win.locator('.chat-model-menu'); };
  locate();
  const buttonText = () => button.evaluate((b) => [b.querySelector('.chat-model-name').textContent, b.querySelector('.chat-model-effort').textContent].filter(Boolean).join(' '));
  const shows = (text) => win.waitForFunction((t) => {
    const b = document.querySelector('.chat-model');
    return b && [b.querySelector('.chat-model-name').textContent, b.querySelector('.chat-model-effort').textContent].filter(Boolean).join(' ') === t;
  }, text, { timeout: 15000 }).then(() => true, () => false);
  const choose = async (name) => {
    await button.click();
    await menu.getByRole('menuitemradio', { name }).click();
  };
  const say = async (text) => {
    const n = await win.locator('.chat-msg.assistant').count();
    await win.locator('.chat-input').fill(text);
    await win.locator('.chat-input').press('Enter');
    await win.waitForFunction((count) => document.querySelectorAll('.chat-msg.assistant').length === count + 1 && !document.querySelector('.chat-msg.assistant .ai-wait'), n, { timeout: 20000 });
    return win.locator('.chat-msg.assistant').last().textContent();
  };
  const ai = () => ed(() => window.__app.settings.ai || {});

  // ---- found without Settings ----
  const aiButton = win.locator('.ai-btn');
  await aiButton.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  check('an installed assistant shows the AI button, nothing set up yet', await aiButton.isVisible() && !(await ai()).enabled);
  await aiButton.click();
  const useClaude = win.locator('.ai-offer').getByRole('button', { name: 'Use Claude Code' });
  await useClaude.waitFor({ timeout: 10000 });
  const offer = await win.locator('.ai-offer').textContent();
  check('the panel offers Claude Code and ChatGPT, each with where the data goes',
    /Use ChatGPT/.test(offer) && /sent to Anthropic/.test(offer) && /sent to OpenAI/.test(offer) && !/Use Gemini/.test(offer), offer.slice(0, 200));
  await useClaude.click();
  await win.locator('.chat-input').waitFor();
  const cfg = await ai();
  check('one click sets the chat up', cfg.enabled && cfg.via === 'claudecode' && cfg.engine === 'claude' && JSON.stringify(cfg.chatOk) === '["claude"]', JSON.stringify(cfg));

  // ---- what the CLI reports ----
  check('the picker shows the model and effort a plain run uses', await shows('Sonnet T High'), await buttonText());
  check('with nothing chosen, no model or effort is sent', /claude: model=none effort=none/.test(await say('flags test')));
  await button.click();
  const labels = async () => (await menu.locator('.menu-item .mi-label').allTextContents()).join('|');
  check('menu: assistants, the reported models, the effort levels',
    await labels() === 'Claude Code|ChatGPT (Codex)|Opus T|Sonnet T|Haiku T|More models…|Low|Medium|High|Max', await labels());
  check('menu: each assistant has its mark', await menu.locator('.provider-ic:visible').count() === 2);
  check('menu: the current model and effort are checked',
    (await menu.locator('.menu-item.checked .mi-label').allTextContents()).join('|') === 'Claude Code|Sonnet T|High');
  await menu.getByRole('menuitemradio', { name: 'More models…' }).click();
  await menu.getByRole('menuitemradio', { name: 'Opus T0' }).waitFor();
  check('"More models" adds the older ones', true);
  await win.keyboard.press('Escape');
  check('Escape closes the menu', await menu.count() === 0 && await button.getAttribute('aria-expanded') === 'false');

  // ---- choosing ----
  await choose(/^Opus T$/);
  check('another model: its own default effort', await shows('Opus T Medium'), await buttonText());
  check('model and the shown effort are sent', /claude: model=opus effort=medium/.test(await say('flags test')));
  await choose('Max');
  check('another effort', await shows('Opus T Max'), await buttonText());
  check('the chosen effort is sent', /claude: model=opus effort=max/.test(await say('flags test')));
  await choose(/^Haiku T/);
  check('a model without effort levels shows none', await shows('Haiku T'), await buttonText());
  await button.click();
  check('and the menu has no effort list', !/Medium|Max/.test(await labels()), await labels());
  await win.keyboard.press('Escape');
  check('and none is sent', /claude: model=haiku effort=none/.test(await say('flags test')));
  await choose(/^Sonnet T/);
  check('back to the default model: nothing is sent again', await shows('Sonnet T High') && (await ai()).ccModel === '' && /claude: model=none effort=none/.test(await say('flags test')), JSON.stringify(await ai()));

  // ---- keyboard ----
  await button.focus();
  await win.keyboard.press('Enter');
  await menu.waitFor();
  await win.keyboard.press('End');
  await win.keyboard.press('Enter');
  check('keyboard: the last effort level with End and Enter', await shows('Sonnet T Max'), await buttonText());
  await choose('High');

  // ---- the other assistant: asked once, in place ----
  await win.locator('.chat-input').fill('a draft');
  await choose('ChatGPT (Codex)');
  const consent = win.locator('.chat-consent');
  check('another assistant asks first, in the composer', await consent.isVisible() && /sent to OpenAI/.test(await consent.textContent()) && (await ai()).engine === 'claude');
  await consent.getByRole('button', { name: 'Cancel' }).click();
  check('Cancel keeps the assistant', await consent.isHidden() && (await ai()).engine === 'claude');
  await choose('ChatGPT (Codex)');
  await consent.getByRole('button', { name: 'Use ChatGPT' }).click();
  check('ChatGPT: its default model and the effort from its settings', await shows('GPT-T Sol Medium'), await buttonText());
  check('the draft stays, the placeholder names the assistant', await win.locator('.chat-input').inputValue() === 'a draft' && /ChatGPT/.test(await win.locator('.chat-input').getAttribute('placeholder')) && await win.locator('.ai-model').textContent() === 'ChatGPT (Codex)');
  check('codex with nothing chosen: no model, no effort', /model=none effort=none/.test(await say('hello')));
  await choose(/^GPT-T Luna/);
  await choose('Low');
  check('codex model and effort', await shows('GPT-T Luna Low'), await buttonText());
  check('they are sent to codex', /model=gpt-t-luna effort=low/.test(await say('hello again')));
  await choose('Claude Code');
  check('back to an accepted assistant: no question, its own choice', await consent.isHidden() && await shows('Sonnet T High'), await buttonText());
  await choose('ChatGPT (Codex)');
  check('and ChatGPT keeps its choice', await consent.isHidden() && await shows('GPT-T Luna Low'), await buttonText());

  // ---- Stop while the model list is still being read ----
  await ed(() => {
    const p = window.__app.active.aiPanel;
    window.__list = { loadModels: p.loadModels, catalogs: p.catalogs };
    p.catalogs = {};
    p.loadModels = () => new Promise((r) => setTimeout(() => r(window.__list.catalogs.codex), 1500));
  });
  await win.locator('.chat-input').fill('stop me early');
  await win.locator('.chat-input').press('Enter');
  await win.locator('.chat-send').click();
  await win.waitForTimeout(3000);
  const stopped = await win.locator('.chat-msg.assistant').last().textContent();
  check('Stop before the run starts: nothing is sent', !/model=/.test(stopped) && !(await ed(() => window.__app.active.aiPanel.running)), stopped);
  await ed(() => Object.assign(window.__app.active.aiPanel, window.__list));
  check('and the next message goes out', /model=gpt-t-luna effort=low/.test(await say('after stop')));

  // ---- narrow panel ----
  await ed(() => { window.__app.settings.aiPanelWidth = 280; window.__app.active.aiPanel.close(); window.__app.active.aiPanel.open(); });
  await shows('GPT-T Luna Low');
  const fit = await win.evaluate(() => {
    const p = document.querySelector('.ai-panel').getBoundingClientRect(), s = document.querySelector('.chat-send').getBoundingClientRect(), m = document.querySelector('.chat-model').getBoundingClientRect();
    return { panel: [p.left, p.right], send: s.right, model: [m.left, m.right], sendLeft: s.left };
  });
  check('narrowest panel: picker and Send stay inside', fit.send <= fit.panel[1] && fit.model[0] >= fit.panel[0] && fit.model[1] <= fit.sendLeft, JSON.stringify(fit));

  // ---- remembered ----
  await win.waitForTimeout(800);
  await app.close();
  await start();
  locate();
  await openNotebook(rel);
  await win.locator('.ai-btn').click();
  await win.locator('.chat-input').waitFor();
  check('after a restart: the same assistant, model and effort', await shows('GPT-T Luna Low'), await buttonText());

  if (process.env.SHOT) {
    fs.mkdirSync(process.env.SHOT, { recursive: true });
    await ed(() => { window.__app.settings.aiPanelWidth = 380; window.__app.active.aiPanel.close(); window.__app.active.aiPanel.open(); });
    await choose('Claude Code');
    await choose(/^Sonnet T/);
    await shows('Sonnet T High');
    await win.locator('.chat-input').fill('Summarise this page on a new page');
    await button.click();
    await menu.waitFor();
    await win.screenshot({ path: path.join(process.env.SHOT, 'chat-picker.png') });
    await win.keyboard.press('Escape');
  }

  // ---- switched off stays off ----
  await ed(() => window.__app.showSettings('ai'));
  const sw = win.locator('.ai-settings').getByRole('switch', { name: 'AI button in notebooks' });
  check('Settings shows the button as on', await sw.isChecked());
  await sw.press('Space');
  await win.getByRole('button', { name: 'Done', exact: true }).click();
  await win.waitForTimeout(800);
  await app.close();
  await start();
  locate();
  await openNotebook(rel);
  await win.waitForTimeout(500);
  check('switched off in Settings, the AI button stays hidden', await win.locator('.ai-btn').isHidden());

  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
