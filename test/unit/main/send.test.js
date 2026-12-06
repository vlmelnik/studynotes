'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
// Block real subprocesses even if send.js stops using a test's injected fake.
for (const method of ['execFile', 'spawn']) {
  test.mock.method(childProcess, method, () => assert.fail('Unexpected real subprocess: ' + method));
}
const { sendMail, sendTelegram, thunderbirdArgs, findTelegram, telegramArgs, launchTelegram, exportTelegramPdf, pruneTelegramExports } = require('../../../src/main/send');

const unusualName = "-O’Brien ‘notes’ \"quotes\" \u0060 $ & ;.pdf";
const unusualFile = 'C:\\Temp\\' + unusualName;
const telegram = 'D:\\Portable Apps\\Telegram.exe';
const roaming = 'C:\\Example\\Roaming\\Telegram Desktop\\Telegram.exe';

test('Outlook receives literal attachments and subjects as environment data', async () => {
  const shell = {};
  const subject = 'Subject ' + unusualName;
  assert.deepStrictEqual(await sendMail(unusualFile, subject, shell, {
    platform: 'win32',
    execute: async (exe, args, { env }) => {
      assert.strictEqual(exe, 'powershell.exe');
      assert.match(args.at(-1), /\$env:SN_PATH/);
      assert.match(args.at(-1), /\$env:SN_SUBJECT/);
      assert.ok(!args.at(-1).includes(unusualName));
      assert.strictEqual(env.SN_PATH, unusualFile);
      assert.strictEqual(env.SN_SUBJECT, subject);
      return { ok: true };
    },
  }), { method: 'outlook' });
});

test('Thunderbird arguments keep the attachment path together', () => {
  const args = thunderbirdArgs('C:\\Temp\\x y.pdf', "Sub'ject");
  assert.strictEqual(args[0], '-compose');
  assert.ok(args[1].includes("attachment='file:///C:/Temp/x y.pdf'") && !args[1].includes("Sub'ject"));
});

test('sendMail uses Thunderbird when Outlook fails and handles its timeout as success', async () => {
  const tbExe = 'C:\\Program Files\\Mozilla Thunderbird\\thunderbird.exe';
  const subject = "Lecture's notes & summary";
  for (const tbResult of [
    { ok: true, stdout: '', stderr: '' },
    { ok: false, stdout: '', stderr: 'Command failed: ETIMEDOUT' },
    { ok: false, stdout: '', stderr: 'process timed out' },
    { ok: false, stdout: '', stderr: 'killed by SIGTERM' },
  ]) {
    const calls = [];
    const shell = {
      showItemInFolder: () => assert.fail('fallback should not run when Thunderbird handles the mail'),
      openExternal: async () => assert.fail('fallback should not run when Thunderbird handles the mail'),
    };
    const result = await sendMail(unusualFile, subject, shell, {
      platform: 'win32',
      findThunderbird: () => tbExe,
      execute: async (exe, args, opts) => {
        calls.push({ exe, args, opts });
        if (exe === 'powershell.exe') return { ok: false, stdout: '', stderr: 'No Outlook' };
        assert.strictEqual(exe, tbExe);
        assert.deepStrictEqual(args, thunderbirdArgs(unusualFile, subject));
        assert.deepStrictEqual(opts, { timeout: 5000 });
        return tbResult;
      },
    });
    assert.deepStrictEqual(result, { method: 'thunderbird' });
    assert.deepStrictEqual(calls.map((c) => c.exe), ['powershell.exe', tbExe]);
  }
});

test('sendMail falls back to Explorer and mailto when Outlook and Thunderbird are unavailable or fail', async () => {
  const tbExe = 'C:\\Program Files\\Mozilla Thunderbird\\thunderbird.exe';
  const subject = 'Notes & summary 100%';
  for (const scenario of [
    { platform: 'win32', findThunderbird: () => null, tbResult: null },
    { platform: 'win32', findThunderbird: () => tbExe, tbResult: { ok: false, stdout: '', stderr: 'spawn ENOENT' } },
    { platform: 'linux', findThunderbird: () => assert.fail('win32 only'), tbResult: null },
  ]) {
    const events = [];
    const shell = {
      showItemInFolder: (file) => events.push(['show', file]),
      openExternal: async (url) => events.push(['open', url]),
    };
    const result = await sendMail(unusualFile, subject, shell, {
      platform: scenario.platform,
      findThunderbird: scenario.findThunderbird,
      execute: async (exe) => {
        assert.strictEqual(scenario.platform, 'win32');
        events.push(['exec', exe]);
        return exe === 'powershell.exe' ? { ok: false, stdout: '', stderr: 'No Outlook' } : scenario.tbResult;
      },
    });
    assert.deepStrictEqual(result, { method: 'fallback' });
    const expected = [];
    if (scenario.platform === 'win32') expected.push(['exec', 'powershell.exe']);
    if (scenario.tbResult) expected.push(['exec', tbExe]);
    expected.push(['show', unusualFile], ['open', 'mailto:?subject=' + encodeURIComponent(subject)]);
    assert.deepStrictEqual(events, expected);
  }
});

test('Telegram prefers the effective protocol command and keeps a validated portable profile', async () => {
  const workdir = 'D:\\Portable Apps\\Profile data';
  const options = {
    env: { APPDATA: 'C:\\Example\\Roaming', PortableApps: 'D:\\Portable Apps' },
    execute: async (exe, args) => {
      assert.strictEqual(exe, 'powershell.exe');
      assert.match(args.at(-1), /AssocQueryStringW/);
      return { ok: true, stdout: '"%PORTABLEAPPS%\\Telegram.exe" -workdir "%PORTABLEAPPS%\\Profile data" -- "%1"' };
    },
    stat: (file) => ({ isFile: () => [telegram, roaming].includes(file), isDirectory: () => file === workdir }),
  };
  assert.deepStrictEqual(await findTelegram(options), { exe: telegram, workdir });
  // No valid association (target exe missing) falls back to probing standard Desktop paths.
  assert.deepStrictEqual(await findTelegram({
    ...options, stat: (file) => ({ isFile: () => file === roaming, isDirectory: () => false }),
  }), { exe: roaming });
  // -workdir after -- is ignored as a payload argument, not a Telegram option.
  assert.deepStrictEqual(await findTelegram({
    ...options, execute: async () => ({ ok: true, stdout: '"' + telegram + '" -- "%1" -workdir "' + workdir + '"' }),
  }), { exe: telegram });
});

test('Telegram returns null when -workdir before -- is missing, not absolute, or not an existing directory', async () => {
  const workdir = 'D:\\Portable Apps\\Profile data';
  const seen = [];
  for (const command of [
    '"' + telegram + '" -workdir',
    '"' + telegram + '" -workdir -- "%1"',
    '"' + telegram + '" -workdir "" -- "%1"',
    telegram + ' -workdir "relative profile" -- "%1"',
    '"' + telegram + '" -workdir "\\Profile data" -- "%1"',
    '"' + telegram + '" -workdir "D:\\Portable Apps\\Missing" -- "%1"',
    '"' + telegram + '" -workdir "' + telegram + '" -- "%1"',
  ]) {
    seen.length = 0;
    assert.strictEqual(await findTelegram({
      env: { APPDATA: 'C:\\Example\\Roaming' },
      execute: async () => ({ ok: true, stdout: command }),
      stat: (file) => {
        seen.push(file);
        return { isFile: () => [telegram, roaming].includes(file), isDirectory: () => file === workdir };
      },
    }), null, command);
    assert.ok(!seen.includes(roaming), 'must not probe standard Desktop path for: ' + command);
  }
});

test('Telegram returns null without probing standard paths for existing non-Desktop handlers', async () => {
  const storeExe = 'C:\\Example\\Local\\Microsoft\\WindowsApps\\Telegram.exe';
  const unigramExe = 'C:\\Apps\\Unigram\\Unigram.exe';
  const otherExe = 'C:\\Apps\\Other.exe';
  for (const [exe, command] of [
    [storeExe, `"${storeExe}" -- "%1"`],
    [unigramExe, `"${unigramExe}" "%1"`],
    [otherExe, `"${otherExe}" "C:\\Apps\\Telegram.exe" "%1"`],
  ]) {
    const seen = [];
    assert.strictEqual(await findTelegram({
      env: { APPDATA: 'C:\\Example\\Roaming' },
      execute: async () => ({ ok: true, stdout: command }),
      stat: (file) => {
        seen.push(file);
        return { isFile: () => [exe, roaming].includes(file), isDirectory: () => false };
      },
    }), null, command);
    assert.deepStrictEqual(seen, [exe]);
  }
});

test('Telegram probes standard paths only when there is no valid association', async () => {
  for (const association of [
    { ok: false, stdout: '' },
    { ok: true, stdout: '' },
    { ok: true, stdout: 'Telegram.exe "%1"' },
    { ok: true, stdout: '"D:\\Missing\\Telegram.exe" -- "%1"' },
    { ok: true, stdout: '"C:\\Apps\\MissingUnigram.exe" "%1"' },
  ]) {
    const seen = [];
    assert.deepStrictEqual(await findTelegram({
      env: { APPDATA: 'C:\\Example\\Roaming' },
      execute: async () => association,
      stat: (file) => {
        seen.push(file);
        return { isFile: () => file === roaming, isDirectory: () => false };
      },
    }), { exe: roaming });
    assert.ok(seen.includes(roaming));
    assert.ok(!seen.includes('Telegram.exe'));
  }
});

test('Telegram uses one absolute file argument and the switch the installed version supports', () => {
  const file = "C:\\Temp\\Notes & examples (A's).pdf";
  assert.deepStrictEqual(telegramArgs(file, '6.2.4.0'), ['-sendpath', file]);
  assert.deepStrictEqual(telegramArgs(file, '6.2.5.0'), ['--', file]);
  assert.deepStrictEqual(telegramArgs(file, '7.5.0.0'), ['--', file]);
  assert.deepStrictEqual(telegramArgs(file, '7.5.0.0', 'D:\\Profile data'), ['-workdir', 'D:\\Profile data', '--', file]);
  for (const invalid of ['', '7', '7.5.x', 'error 7.5.0.0', '0.0.0.0']) assert.strictEqual(telegramArgs(file, invalid), null);
  assert.throws(() => telegramArgs('relative.pdf', '7.5.0.0'), /absolute/i);
});

test('Telegram keeps paths out of PowerShell scripts and falls back for unknown versions or failed starts', async () => {
  const exe = 'D:\\O’Brien ‘apps’ \u0060 $ & ;\\Telegram.exe';
  const workdir = 'D:\\Profile data';
  for (const [found, version, started] of [
    [true, { ok: false, stdout: '7.5.0.0' }, false],
    [true, { ok: false, stdout: '', stderr: 'ETIMEDOUT' }, false],
    [true, { ok: true, stdout: '' }, false],
    [true, { ok: true, stdout: '7.5.0.0 invalid' }, false],
    [true, { ok: true, stdout: '7.5.0.0' }, false],
    [true, { ok: true, stdout: '7.5.0.0' }, true],
    [false, null, false],
  ]) {
    const calls = [];
    const shell = {
      openExternal: async (url) => calls.push(url),
      showItemInFolder: () => assert.fail('copy succeeded'),
    };
    const result = await sendTelegram(unusualFile, shell, {
      platform: 'win32',
      find: async () => found ? { exe, workdir } : null,
      execute: async (program, args, { env }) => {
        assert.strictEqual(program, 'powershell.exe');
        const script = args.at(-1);
        assert.ok(!script.includes(unusualName) && !script.includes(exe));
        if (script.includes('GetVersionInfo')) {
          assert.match(script, /\$env:SN_PATH/);
          assert.strictEqual(env.SN_PATH, exe);
          calls.push('version');
          return version;
        }
        assert.match(script, /Set-Clipboard -LiteralPath \$env:SN_PATH/);
        assert.strictEqual(env.SN_PATH, unusualFile);
        calls.push('clipboard');
        return { ok: true };
      },
      launch: async (program, args) => {
        assert.strictEqual(program, exe);
        assert.deepStrictEqual(args, ['-workdir', workdir, '--', unusualFile]);
        calls.push('launch');
        return started;
      },
    });
    const expected = found ? ['version'] : [];
    if (version?.ok && version.stdout === '7.5.0.0') expected.push('launch');
    if (!started) expected.push('clipboard', 'tg://');
    assert.deepStrictEqual(calls, expected);
    assert.deepStrictEqual(result, started ? { attached: true, copied: false, desktop: true } : { copied: true, desktop: true });
  }
});

test('Telegram removes failed exports and prunes only its old export directories', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sn-send-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await assert.rejects(exportTelegramPdf(root, 'Example.pdf', async (file) => {
    await fs.writeFile(file, 'partial');
    throw new Error('Export failed');
  }), /Export failed/);
  assert.deepStrictEqual(await fs.readdir(root), []);

  const exportPdf = (file) => fs.writeFile(file, 'PDF');
  const old = await exportTelegramPdf(root, 'Example.pdf', exportPdf);
  const recent = await exportTelegramPdf(root, 'Example.pdf', exportPdf);
  const other = path.join(root, 'mail.pdf');
  await fs.writeFile(other, 'PDF');
  const now = Date.now();
  const expired = new Date(now - 3601000);
  await fs.utimes(path.dirname(old), expired, expired);
  await fs.utimes(other, expired, expired);
  await pruneTelegramExports(root, now);
  await assert.rejects(fs.stat(old), { code: 'ENOENT' });
  assert.strictEqual(await fs.readFile(recent, 'utf8'), 'PDF');
  assert.strictEqual(await fs.readFile(other, 'utf8'), 'PDF');

  // Subsequent Telegram exports also prune expired export directories lazily.
  await fs.utimes(path.dirname(recent), expired, expired);
  const fresh = await exportTelegramPdf(root, 'Example.pdf', exportPdf, now);
  await assert.rejects(fs.stat(recent), { code: 'ENOENT' });
  assert.strictEqual(await fs.readFile(fresh, 'utf8'), 'PDF');
  assert.strictEqual(await fs.readFile(other, 'utf8'), 'PDF');
});

test('Telegram launches detached without a shell and reports spawn failure', async () => {
  const exe = 'C:\\Program Files\\Telegram Desktop\\Telegram.exe';
  const args = ['--', 'C:\\Temp\\Example & notes.pdf'];
  for (const ok of [true, false]) {
    let unref = false;
    const result = await launchTelegram(exe, args, (...call) => {
      assert.deepStrictEqual(call, [exe, args, { detached: true, stdio: 'ignore', shell: false }]);
      const child = new EventEmitter();
      child.unref = () => { unref = true; };
      queueMicrotask(() => child.emit(ok ? 'spawn' : 'error', new Error('Launch failed')));
      return child;
    });
    assert.strictEqual(result, ok);
    assert.strictEqual(unref, ok);
  }
});
