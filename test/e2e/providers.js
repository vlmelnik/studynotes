// Fake CLIs only. The test process stands in for the browser by creating a
// marker file. The application's test mode never opens an external URL.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { check, errors, finish } = require('./harness/report');
const { launch, root } = require('./harness/app');
const { chooseDropdown } = require('./harness/page');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-providers-'));
  const fake = (name) => {
    const script = path.join(root, 'test', 'e2e', 'fixtures', 'fake-' + name + '.js');
    if (process.platform !== 'win32') return script;
    const bin = path.join(tmp, name + '.cmd');
    fs.writeFileSync(bin, '@"' + process.execPath + '" "' + script + '" %*\r\n');
    return bin;
  };
  const signedIn = path.join(tmp, 'signed-in');
  const agyBin = path.join(tmp, process.platform === 'win32' ? 'agy.cmd' : 'agy');
  const agyMarker = path.join(tmp, 'signed-in-agy');
  const env = {
    STUDYNOTES_CLAUDE_BIN: fake('claude'), STUDYNOTES_CODEX_BIN: fake('codex'), STUDYNOTES_AGY_BIN: agyBin, FAKE_AGY_SIGNED_IN: agyMarker,
    FAKE_CODEX_SIGNED_IN: signedIn,
  };
  const { app, win, ed } = await launch({ tmp, env, viewport: { width: 1440, height: 1060 } });
  try {
    win.setDefaultTimeout(12000);
    const shot = async (name) => {
      if (!process.env.SHOT) return;
      fs.mkdirSync(process.env.SHOT, { recursive: true });
      await win.locator('.settings-pane').evaluate((p) => { p.scrollTop = 0; });
      await win.screenshot({ path: path.join(process.env.SHOT, name + '.png'), animations: 'disabled',
        style: '.provider-path { display: none !important }' });
    };
    const settings = () => ed(() => window.__app.showSettings('ai'));
    const done = () => win.getByRole('button', { name: 'Done', exact: true }).click();
    const card = (id) => win.locator('[data-provider=' + id + ']');
    const state = (id, value) => win.locator('[data-provider=' + id + '][data-state=' + value + ']').waitFor();
    const codex = card('codex'), claude = card('claude');
    const button = (c, name) => c.getByRole('button', { name });
    const signIn = () => button(codex, /Sign in/).click();
    const width = () => win.locator('.settings-pane').evaluate((p) => p.scrollWidth - p.clientWidth);
    await ed(() => {
      window.__testApi.stub('clip:text', (s) => { window.__copied = s; });
      window.__testApi.stub('ai:models', () => ['mini', '<img src=x>']);
    });
    await settings();
    await state('claude', 'ready');
    await state('codex', 'signedOut');
    await state('agy', 'missing');
    check('four providers, no automatic request to a local server', await win.locator('.provider-card').count() === 4 &&
      !await ed(() => window.__testApi.calls().includes('ai:models')));
    const info = await claude.innerText();
    check('version, account, plan and installed models', /2.5.0/.test(info) && /demo@example.invalid/.test(info) &&
      /Pro/.test(info) && /Sonnet T/.test(info) && !/Paid T/.test(info));
    check('missing program offers a path, no login', /enter its path/.test(await card('agy').innerText()) &&
      !await button(card('agy'), /Sign in/).count());
    check('invalid auth provider rejected', await ed(() => window.api.chatAuth('constructor', 'login').then(() => false, () => true)));
    await shot('light');
    await ed(() => window.__app.setTheme('dark'));
    await shot('dark');
    await ed(() => window.__app.setTheme('light'));
    await claude.locator('summary').press('Enter');
    await shot('expanded');
    await chooseDropdown(win, claude.getByLabel('Claude Code model'), 'opus');
    check('model choice shared with notebook settings', await ed(() => window.__app.settings.ai.ccModel === 'opus'));
    await claude.locator('summary').click();

    await signIn();
    await codex.getByText('ABCD-12345').waitFor();
    check('only the device code and trusted host are shown', await button(codex, 'auth.openai.com').isVisible() &&
      !(await codex.innerText()).includes('untrusted'));
    check('the keyboard moves to Cancel while the sign-in runs', await button(codex, 'Cancel').evaluate((b) => b === document.activeElement));
    await shot('sign-in');
    await win.setViewportSize({ width: 390, height: 844 });
    check('narrow sign-in fits', await width() <= 0);
    await shot('narrow');
    await button(codex, 'Cancel').click();
    await button(codex, /Sign in/).waitFor();
    check('after Cancel the keyboard is back on Sign in', await button(codex, /Sign in/).evaluate((b) => b === document.activeElement));
    check('cancel clears the code', !await codex.getByText('ABCD-12345').count() && !fs.existsSync(signedIn));
    await win.setViewportSize({ width: 1440, height: 1060 });
    await signIn();
    await codex.getByText('ABCD-12345').waitFor();
    fs.writeFileSync(signedIn, '');
    await state('codex', 'ready');
    check('sign-in rechecks account and models', /Plus/.test(await codex.innerText()) && /GPT-T Sol/.test(await codex.innerText()));
    await shot('not-installed');
    const confirm = win.getByRole('dialog', { name: 'Sign out?' });
    await button(codex, /Sign out/).click();
    await button(confirm, 'Cancel').click();
    check('cancelled sign-out preserves session', fs.existsSync(signedIn));
    await button(codex, /Sign out/).click();
    await button(confirm, 'Sign out').click();
    await state('codex', 'signedOut');
    check('confirmed sign-out clears the account and models', !fs.existsSync(signedIn) && !/GPT-T Sol|Plus/.test(await codex.innerText()));

    fs.copyFileSync(fake('agy'), agyBin);
    const agy = card('agy');
    await button(agy, 'Refresh').click();
    await state('agy', 'signedOut');
    await button(agy, /Sign in/).click();
    await button(agy, 'accounts.google.com').waitFor();
    fs.writeFileSync(agyMarker, '');
    await state('agy', 'ready');
    check('refresh finds a newly installed Antigravity and reads only its Gemini models',
      /Gemini T/.test(await agy.innerText()) && !/Other/.test(await agy.innerText()));
    await button(agy, /Sign out/).click();
    await button(confirm, 'Sign out').click();
    await state('agy', 'signedOut');
    check('Antigravity sign-out invalidates the chat catalogue',
      !fs.existsSync(agyMarker) && await ed(() => window.api.chatModels('agy', '')) === null);

    await card('local').getByRole('switch').press('Space');
    await button(card('local'), 'Refresh').click();
    await state('local', 'ready');
    check('server models are plain text', /<img src=x>/.test(await card('local').innerText()) && !await card('local').locator('img').count());
    await chooseDropdown(win, win.getByLabel('Chat with', { exact: true }), 'api');
    check('no key entry until an API provider is selected', await win.getByLabel('API key', { exact: true }).isHidden());
    await chooseDropdown(win, win.getByLabel('AI provider', { exact: true }), 'openai');
    await win.getByLabel('API key', { exact: true }).waitFor();
    check('API keys and instructions remain available', await button(win, 'Save key').isVisible() &&
      await button(win, 'Remove key').isVisible() && await win.getByLabel('Standing instructions').isVisible());
    await chooseDropdown(win, win.getByLabel('Chat with', { exact: true }), 'claude');
    await codex.getByRole('switch').press('Space');
    await state('codex', 'off');
    await done();
    await ed(async () => {
      const a = window.__app;
      const r = await window.api.createNotebook('', { title: 'Notebook example', paper: 'lined', pageCount: 1 });
      await a.openNotebook(r);
    });
    await win.locator('.ai-btn').click();
    await win.locator('.chat-model').getByText('Opus T').waitFor();
    await win.locator('.chat-model').click();
    check('chat picker uses the selected model and omits the disabled CLI',
      !await win.locator('.chat-model-menu').getByText('ChatGPT (Codex)').count());
    await win.keyboard.press('Escape');
    await settings();
    await state('codex', 'off');
    await state('claude', 'ready');
    await ed(() => {
      window.__testApi.stub('chat:models', () => ({ models: [{ id: 'opus', name: 'Updated model', efforts: [] }], model: 'opus' }));
    });
    await button(claude, 'Refresh').click();
    await claude.locator('.provider-models').getByText('Updated model').waitFor();
    check('refresh updates an already open picker', await win.locator('.chat-model-name').textContent() === 'Updated model');
    await ed(() => window.__testApi.unstub('chat:models'));
    await button(claude, /Sign out/).click();
    await button(confirm, 'Sign out').click();
    await button(claude, 'Copy command').click();
    check('CLI failure offers a copyable command with a fake clipboard', await ed(() => window.__copied === 'claude auth logout'));
    await win.locator('.settings-tab[data-key=general]').click();
    await win.locator('[data-lang=ru]').click();
    await win.locator('.settings-tab[data-key=ai]').click();
    await win.setViewportSize({ width: 390, height: 844 });
    await claude.locator('summary').click();
    check('Russian status and details fit at 390 px', /Готово/.test(await claude.innerText()) &&
      /Подробнее/.test(await claude.innerText()) && await width() <= 0);

    await ed(() => {
      const a = window.__app, ai = a.settings.ai;
      Object.assign(ai, { enabled: true, via: 'claude', provider: 'openai', model: 'mini' });
    });
    check('an API key set up before "Claude app" was chosen still works in the notebook', await ed(() => window.__app.editors[0].editor.aiPanel.ready()));

    fs.rmSync(signedIn, { force: true });
    await codex.getByRole('switch').press('Space');
    await state('codex', 'signedOut');
    await button(codex, /Войти/).click();
    await codex.getByText('ABCD-12345').waitFor();
    const pid = Number(fs.readFileSync(signedIn + '.pid', 'utf8'));
    await app.close();
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    check('quitting during a sign-in ends the CLI', !alive());
    if (alive()) process.kill(pid);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors);
})().catch((err) => { console.error(err); process.exit(2); });
