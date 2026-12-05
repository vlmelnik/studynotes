'use strict';
// The study session's Windows hook (C# compiled by PowerShell): it compiles (CI on Windows).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startHook } = require('../../../src/main/study');

test('study hook script compiles on Windows', { skip: process.platform !== 'win32' && 'needs Windows', timeout: 120000 }, async () => {
  const lines = [];
  const ps = startHook((l) => lines.push(l), { STUDY_HOOK_CHECK: '1' });
  await new Promise((r) => ps.on('close', r));
  assert.deepStrictEqual(lines, ['compiled']);
});

test('recorded UIA shapes and right-button ordering without desktop input', { skip: process.platform !== 'win32' && 'needs Windows', timeout: 15000 }, async () => {
  const hook = fs.readFileSync(path.join(__dirname, '../../../src/main/scripts/study-hook.ps1'), 'utf8');
  const source = /\$code = @'\r?\n([\s\S]*?)\r?\n'@/.exec(hook)[1];
  const fixture = fs.readFileSync(path.join(__dirname, 'fixtures/study-hook-cases.cs'), 'utf8');
  // Compile the actual hook types and call only the pure fixture entry point.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$code = @'",
    source,
    fixture,
    "'@",
    'Add-Type -TypeDefinition $code -ReferencedAssemblies System.Windows.Forms, UIAutomationClient, UIAutomationTypes, WindowsBase',
    '[StudyHookCases]::Run()',
    "Write-Output 'passed'",
    '',
  ].join('\r\n');
  const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Invoke-Expression ([Console]::In.ReadToEnd())'], { windowsHide: true });
  let out = '', err = '';
  ps.stdout.on('data', (data) => { out += data; });
  ps.stderr.on('data', (data) => { err += data; });
  ps.stdin.end(script);
  const code = await new Promise((resolve, reject) => { ps.on('error', reject); ps.on('close', resolve); });
  assert.strictEqual(err, '');
  assert.strictEqual(code, 0);
  assert.strictEqual(out.trim(), 'passed');
});
