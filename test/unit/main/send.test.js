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
  assert.deepStrictEqual(await findTelegram({
    ...options, stat: (file) => ({ isFile: () => file === roaming, isDirectory: () => false }),
  }), { exe: roaming });
  for (const command of [
    telegram + ' -workdir "relative profile" -- "%1"',
    '"' + telegram + '" -- "%1" -workdir "' + workdir + '"',
    '"' + telegram + '" -workdir "\\Profile data" -- "%1"',
  ]) {
    assert.deepStrictEqual(await findTelegram({
      ...options, execute: async () => ({ ok: true, stdout: command }),
    }), { exe: telegram });
  }
});

test('Telegram skips missing, unrelated and Store protocol handlers', async () => {
  const seen = [];
  for (const command of [
    '"C:\\Apps\\Other.exe" "C:\\Apps\\Telegram.exe" "%1"',
    'Telegram.exe "%1"',
    '"C:\\Example\\Local\\Microsoft\\WindowsApps\\Telegram.exe" -- "%1"',
    '"D:\\Missing\\Telegram.exe" -- "%1"',
  ]) {
    assert.strictEqual(await findTelegram({
      env: {}, execute: async () => ({ ok: true, stdout: command }),
      stat: (file) => { seen.push(file); },
    }), null);
  }
  assert.deepStrictEqual(seen, ['D:\\Missing\\Telegram.exe']);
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
