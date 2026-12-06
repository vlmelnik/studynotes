'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { outlookScript, thunderbirdArgs, psQuote, findTelegram, telegramArgs, launchTelegram } = require('../../../src/main/send');

test('send: PowerShell / Thunderbird arguments are quoted safely', () => {
  assert.strictEqual(psQuote("it's"), "'it''s'");
  const script = outlookScript("C:\\Temp\\a'b.pdf", "Notes ' ; Remove-Item");
  assert.ok(script.includes("'C:\\Temp\\a''b.pdf'"));
  assert.ok(script.includes("'Notes '' ; Remove-Item'"));
  const args = thunderbirdArgs('C:\\Temp\\x y.pdf', "Sub'ject");
  assert.strictEqual(args[0], '-compose');
  assert.ok(args[1].includes("attachment='file:///C:/Temp/x y.pdf'") && !args[1].includes("Sub'ject"));
});

test('Telegram prefers the user protocol handler over machine and default installs', async () => {
  const user = 'D:\\Portable Apps\\Telegram.exe';
  const machine = 'C:\\Program Files\\Telegram Desktop\\Telegram.exe';
  const roaming = 'C:\\Example\\Roaming\\Telegram Desktop\\Telegram.exe';
  const options = {
    env: { APPDATA: 'C:\\Example\\Roaming', ProgramFiles: 'C:\\Program Files', PortableApps: 'D:\\Portable Apps' },
    readProtocolCommands: async () => ['"%PORTABLEAPPS%\\Telegram.exe" -- "%1"', machine + ' -- "%1"'],
    exists: (file) => [user, machine, roaming].includes(file),
  };
  assert.strictEqual(await findTelegram(options), user);
  assert.strictEqual(await findTelegram({ ...options, exists: (file) => file !== user }), machine);
  assert.strictEqual(await findTelegram({ ...options, readProtocolCommands: async () => [] }), roaming);
});

test('Telegram skips missing, unrelated and Store protocol handlers', async () => {
  const seen = [];
  const result = await findTelegram({
    env: {},
    readProtocolCommands: async () => [
      '"C:\\Apps\\Other.exe" "C:\\Apps\\Telegram.exe" "%1"',
      'Telegram.exe "%1"',
      '"C:\\Example\\Local\\Microsoft\\WindowsApps\\Telegram.exe" -- "%1"',
      '"D:\\Missing\\Telegram.exe" -- "%1"',
    ],
    exists: (file) => { seen.push(file); return false; },
  });
  assert.strictEqual(result, null);
  assert.deepStrictEqual(seen, ['D:\\Missing\\Telegram.exe']);
});

test('Telegram uses one absolute file argument and the switch the installed version supports', () => {
  const file = "C:\\Temp\\Notes & examples (A's).pdf";
  assert.deepStrictEqual(telegramArgs(file, '6.2.4.0'), ['-sendpath', file]);
  assert.deepStrictEqual(telegramArgs(file, '6.2.5.0'), ['--', file]);
  assert.deepStrictEqual(telegramArgs(file, '7.5.0.0'), ['--', file]);
  assert.deepStrictEqual(telegramArgs(file, ''), ['-sendpath', file]);
  assert.throws(() => telegramArgs('relative.pdf', '7.5.0.0'), /absolute/i);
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
