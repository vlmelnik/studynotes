'use strict';
// "Send" a PDF: e-mail with attachment or Telegram Desktop's chat picker.
// Windows-only helpers; every step has a fallback that still gets the file
// to the user (Explorer with the file selected).

const { execFile, spawn } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 20000, ...opts }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || err?.message || '') });
    });
  });
}

function powershell(script, variables, execute) {
  return execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { env: { ...process.env, ...variables } });
}

const OUTLOOK_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  '$o = New-Object -ComObject Outlook.Application',
  '$m = $o.CreateItem(0)',
  '$m.Subject = $env:SN_SUBJECT',
  '[void]$m.Attachments.Add($env:SN_PATH)',
  '$m.Display()',
].join('; ');
const VERSION_SCRIPT = '[System.Diagnostics.FileVersionInfo]::GetVersionInfo($env:SN_PATH).ProductVersion';
const CLIPBOARD_SCRIPT = 'Set-Clipboard -LiteralPath $env:SN_PATH -ErrorAction Stop';
const TELEGRAM_ASSOCIATION_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  "Add-Type -Namespace StudyNotes -Name ShellAssociation -MemberDefinition @'",
  '[System.Runtime.InteropServices.DllImport("shlwapi.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, ExactSpelling = true)]',
  'public static extern int AssocQueryStringW(uint flags, uint str, string assoc, string extra, System.Text.StringBuilder output, ref uint length);',
  'public static string TelegramCommand() {',
  '  const uint IsProtocol = 0x1000, Command = 1;',
  '  uint length = 0;',
  '  if (AssocQueryStringW(IsProtocol, Command, "tg", "open", null, ref length) != 1 || length == 0) return null;',
  '  var output = new System.Text.StringBuilder((int)length);',
  '  return AssocQueryStringW(IsProtocol, Command, "tg", "open", output, ref length) == 0 ? output.ToString() : null;',
  '}',
  "'@",
  '[StudyNotes.ShellAssociation]::TelegramCommand()',
].join('\n');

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
async function sendMail(file, subject, shell, { platform = process.platform, execute = run, findThunderbird: locateThunderbird = findThunderbird } = {}) {
  if (platform === 'win32') {
    const r = await powershell(OUTLOOK_SCRIPT, { SN_PATH: file, SN_SUBJECT: subject }, execute);
    if (r.ok) return { method: 'outlook' };
    const tb = locateThunderbird();
    if (tb) {
      const t = await execute(tb, thunderbirdArgs(file, subject), { timeout: 5000 });
      if (t.ok || /timed out|ETIMEDOUT|SIGTERM/i.test(t.stderr)) return { method: 'thunderbird' };
    }
  }
  // No mail program we can attach to: open a new mail and show the file.
  shell.showItemInFolder(file);
  await shell.openExternal('mailto:?subject=' + encodeURIComponent(subject));
  return { method: 'fallback' };
}

function statPath(file) {
  try { return fs.statSync(file); } catch { return null; }
}

function absoluteWindowsPath(file) {
  return path.win32.isAbsolute(file) && path.win32.parse(file).root.length > 1;
}

async function findTelegram({ execute = run, env = process.env, stat = statPath } = {}) {
  const vars = Object.fromEntries(Object.entries(env).map(([name, value]) => [name.toUpperCase(), value]));
  const isDesktopName = (exe) => /^telegram\.exe$/i.test(path.win32.basename(exe)) && !/[\\/]WindowsApps[\\/]/i.test(exe);
  const isDesktop = (exe) => absoluteWindowsPath(exe) && isDesktopName(exe) && stat(exe)?.isFile();
  const association = await powershell(TELEGRAM_ASSOCIATION_SCRIPT, {}, execute);
  if (association.ok) {
    const expanded = association.stdout.trim().replace(/%([\w()]+)%/g, (original, name) => vars[name.toUpperCase()] ?? original);
    const match = /^(?:"([^"]+)"|([^"\r\n]+?\.exe))(?:\s|$)/i.exec(expanded);
    const exe = match && (match[1] || match[2]);
    if (exe && absoluteWindowsPath(exe) && stat(exe)?.isFile()) {
      // An existing non-Desktop handler (Store/WindowsApps, Unigram, etc.) uses the clipboard fallback via tg://.
      if (!isDesktopName(exe)) return null;
      const args = [...expanded.slice(match[0].length).matchAll(/"([^"]*)"|([^\s"]+)/g)].map((arg) => arg[1] ?? arg[2]);
      let hasWorkdir = false;
      let workdir;
      for (let i = 0; i < args.length && args[i] !== '--'; i++) {
        if (args[i] === '-workdir') {
          hasWorkdir = true;
          if (i + 1 >= args.length || args[i + 1] === '--') return null;
          workdir = args[++i];
        }
      }
      if (hasWorkdir) {
        if (!workdir || !absoluteWindowsPath(workdir) || !stat(workdir)?.isDirectory()) return null;
        return { exe, workdir };
      }
      return { exe };
    }
  }
  // Probe standard Desktop paths only when there is no valid tg: association.
  for (const root of [vars.APPDATA, vars.PROGRAMFILES, vars['PROGRAMFILES(X86)']].filter(Boolean)) {
    const exe = path.win32.join(root, 'Telegram Desktop', 'Telegram.exe');
    if (isDesktop(exe)) return { exe };
  }
  return null;
}

function telegramArgs(file, version, workdir) {
  if (!absoluteWindowsPath(file)) throw new Error('Telegram requires an absolute file path');
  const parts = /^[1-9]\d{0,4}\.\d{1,5}\.\d{1,5}(?:\.\d{1,5})?$/.exec(version.trim());
  if (!parts) return null;
  const [major, minor, patch] = parts[0].split('.').map(Number);
  // Telegram Desktop 6.2.5 replaced its Send To switch with -- <file>.
  const modern = major > 6 || (major === 6 && (minor > 2 || (minor === 2 && patch >= 5)));
  return [...(workdir ? ['-workdir', workdir] : []), modern ? '--' : '-sendpath', file];
}

function launchTelegram(exe, args, start = spawn) {
  return new Promise((resolve) => {
    const child = start(exe, args, { detached: true, stdio: 'ignore', shell: false });
    child.once('error', () => resolve(false));
    child.once('spawn', () => { child.unref(); resolve(true); });
  });
}

/** Open Telegram's chat picker, or copy the PDF as a file and open Telegram. */
async function sendTelegram(file, shell, { platform = process.platform, execute = run, find = findTelegram, launch = launchTelegram } = {}) {
  let copied = false;
  if (platform === 'win32') {
    const desktop = await find({ execute });
    if (desktop) {
      const version = await powershell(VERSION_SCRIPT, { SN_PATH: desktop.exe }, execute);
      const args = version.ok && telegramArgs(file, version.stdout, desktop.workdir);
      if (args && await launch(desktop.exe, args).catch(() => false)) {
        return { attached: true, copied: false, desktop: true };
      }
    }
    const r = await powershell(CLIPBOARD_SCRIPT, { SN_PATH: file }, execute);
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

async function exportTelegramPdf(root, name, exportPdf, now = Date.now()) {
  await pruneTelegramExports(root, now).catch(() => {});
  const dir = await fsp.mkdtemp(path.join(root, 'telegram-'));
  const file = path.join(dir, name);
  try {
    await exportPdf(file);
    return file;
  } catch (error) {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function pruneTelegramExports(root, now = Date.now()) {
  const entries = await fsp.readdir(root, { withFileTypes: true });
  const cutoff = now - 60 * 60 * 1000;
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^telegram-[a-zA-Z0-9]{6}$/.test(entry.name)) continue;
    const dir = path.join(root, entry.name);
    const info = await fsp.lstat(dir).catch(() => null);
    if (info?.isDirectory() && info.mtimeMs < cutoff) await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { sendMail, sendTelegram, thunderbirdArgs, findTelegram, telegramArgs, launchTelegram, exportTelegramPdf, pruneTelegramExports };
