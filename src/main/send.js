'use strict';
// "Send" a PDF: e-mail with attachment or Telegram Desktop's chat picker.
// Windows-only helpers; every step has a fallback that still gets the file
// to the user (Explorer with the file selected).

const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 20000, ...opts }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || err?.message || '') });
    });
  });
}

// PowerShell single-quoted string literal.
function psQuote(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

function powershell(script) {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script]);
}

function outlookScript(file, subject) {
  return [
    '$ErrorActionPreference = "Stop"',
    '$o = New-Object -ComObject Outlook.Application',
    '$m = $o.CreateItem(0)',
    `$m.Subject = ${psQuote(subject)}`,
    `[void]$m.Attachments.Add(${psQuote(file)})`,
    '$m.Display()',
  ].join('; ');
}

function findThunderbird() {
  const candidates = [
    path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'Mozilla Thunderbird', 'thunderbird.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Mozilla Thunderbird', 'thunderbird.exe'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function thunderbirdArgs(file, subject) {
  const url = 'file:///' + file.replace(/\\/g, '/');
  // Thunderbird's -compose syntax: comma-separated key='value' pairs.
  return ['-compose', `subject='${subject.replace(/'/g, '')}',attachment='${url}'`];
}

/** Returns { method: 'outlook'|'thunderbird'|'fallback' }. */
async function sendMail(file, subject, shell) {
  if (process.platform === 'win32') {
    const r = await powershell(outlookScript(file, subject));
    if (r.ok) return { method: 'outlook' };
    const tb = findThunderbird();
    if (tb) {
      const t = await run(tb, thunderbirdArgs(file, subject), { timeout: 5000 });
      if (t.ok || /timed out|ETIMEDOUT|SIGTERM/i.test(t.stderr)) return { method: 'thunderbird' };
    }
  }
  // No mail program we can attach to: open a new mail and show the file.
  shell.showItemInFolder(file);
  await shell.openExternal('mailto:?subject=' + encodeURIComponent(subject));
  return { method: 'fallback' };
}

async function telegramProtocolCommands() {
  const r = await powershell([
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    "foreach ($hive in 'HKCU:', 'HKLM:') {",
    "  $key = Get-Item -LiteralPath ($hive + '\\Software\\Classes\\tg\\shell\\open\\command') -ErrorAction SilentlyContinue",
    "  if ($key) { $key.GetValue('') }",
    '}',
  ].join('\n'));
  return r.ok ? r.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : [];
}

async function findTelegram({ readProtocolCommands = telegramProtocolCommands, env = process.env, exists = fs.existsSync } = {}) {
  const vars = Object.fromEntries(Object.entries(env).map(([name, value]) => [name.toUpperCase(), value]));
  const isDesktop = (exe) => path.win32.isAbsolute(exe) && /^telegram\.exe$/i.test(path.win32.basename(exe)) &&
    !/[\\/]WindowsApps[\\/]/i.test(exe) && exists(exe);
  for (const command of await readProtocolCommands()) {
    const expanded = command.replace(/%([^%]+)%/g, (original, name) => vars[name.toUpperCase()] ?? original);
    const match = /^(?:"([^"]+)"|([^"\r\n]+?\.exe))(?:\s|$)/i.exec(expanded);
    const exe = match && (match[1] || match[2]);
    if (exe && isDesktop(exe)) return exe;
  }
  // Telegram's Store manifest declares tg:, but no app execution alias.
  for (const root of [vars.APPDATA, vars.PROGRAMFILES, vars['PROGRAMFILES(X86)']].filter(Boolean)) {
    const exe = path.win32.join(root, 'Telegram Desktop', 'Telegram.exe');
    if (isDesktop(exe)) return exe;
  }
  return null;
}

function telegramArgs(file, version) {
  if (!path.win32.isAbsolute(file)) throw new Error('Telegram requires an absolute file path');
  const [major, minor, patch] = version.trim().split('.').map(Number);
  // Telegram Desktop 6.2.5 replaced its Send To switch with -- <file>.
  const modern = major > 6 || (major === 6 && (minor > 2 || (minor === 2 && patch >= 5)));
  return [modern ? '--' : '-sendpath', file];
}

function launchTelegram(exe, args, start = spawn) {
  return new Promise((resolve) => {
    const child = start(exe, args, { detached: true, stdio: 'ignore', shell: false });
    child.once('error', () => resolve(false));
    child.once('spawn', () => { child.unref(); resolve(true); });
  });
}

/** Open Telegram's chat picker, or copy the PDF as a file and open Telegram. */
async function sendTelegram(file, shell) {
  let copied = false;
  if (process.platform === 'win32') {
    const exe = await findTelegram();
    if (exe) {
      const version = await powershell(`[System.Diagnostics.FileVersionInfo]::GetVersionInfo(${psQuote(exe)}).ProductVersion`);
      if (await launchTelegram(exe, telegramArgs(file, version.stdout)).catch(() => false)) {
        return { attached: true, copied: false, desktop: true };
      }
    }
    const r = await powershell(`Set-Clipboard -LiteralPath ${psQuote(file)}`);
    copied = r.ok;
  }
  let opened = false;
  try {
    await shell.openExternal('tg://');
    opened = true;
  } catch { /* Telegram Desktop not installed */ }
  if (!opened) await shell.openExternal('https://web.telegram.org/');
  if (!copied) shell.showItemInFolder(file);
  return { copied, desktop: opened };
}

module.exports = { sendMail, sendTelegram, outlookScript, thunderbirdArgs, psQuote, findTelegram, telegramArgs, launchTelegram };
