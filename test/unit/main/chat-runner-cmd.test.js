'use strict';
// npm installs the CLIs as .cmd shims (codex.cmd, claude.cmd) that run
// `node <cli>.js %*`. They must start also from a folder with spaces, and
// quoted arguments (Codex's -c values with paths) must reach the CLI whole.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launch, runSync } = require('../../../src/main/chat-runner');

const win = process.platform === 'win32';
test('an npm-style .cmd shim in a folder with spaces gets every argument whole', { skip: !win && 'needs Windows' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn cmd (x) '));
  fs.writeFileSync(path.join(dir, 'print.js'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
  const bin = path.join(dir, 'cli.cmd');
  // the same shape as npm's shims
  fs.writeFileSync(bin, `@ECHO off\r\n"${process.execPath}" "%~dp0\\print.js" %*\r\n`);
  const args = ['exec', '--json', '-c', 'approval_policy="never"', '-c', 'mcp_servers.studynotes.command="C:\\Program Files\\SN\\StudyNotes.exe"',
    '-c', 'mcp_servers.studynotes.args=["C:\\\\SN\\\\mcp-bridge.js"]', 'a & b | c > d', '100%', 'end\\', '', '-'];
  const out = await new Promise((resolve, reject) => {
    const p = launch(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let s = '', e = '';
    p.stdout.on('data', (d) => { s += d; });
    p.stderr.on('data', (d) => { e += d; });
    p.on('error', reject);
    p.on('close', () => resolve(s || e));
  });
  assert.deepStrictEqual(JSON.parse(out), args);
  assert.deepStrictEqual(JSON.parse(runSync(bin, ['--version'])), ['--version']);
  fs.rmSync(dir, { recursive: true, force: true });
});
