'use strict';
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { hash } = require('./licence');

async function deviceId(settingsDir) {
  // Keep using an established fallback even if the registry is readable later.
  const file = path.join(settingsDir, 'licence-device');
  const readFallback = () => fs.readFile(file, 'utf8');
  let id;
  try { id = await readFallback(); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  if (!id && process.platform === 'win32') {
    try {
      const { stdout } = await promisify(execFile)('reg.exe', [
        'query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64',
      ], { windowsHide: true, timeout: 3000 });
      id = stdout.match(/MachineGuid\s+REG_SZ\s+([a-f0-9-]+)\s*$/im)?.[1]?.toLowerCase();
    } catch { /* Use the persisted per-install fallback. */ }
  }
  if (!id) {
    id = randomUUID();
    await fs.mkdir(settingsDir, { recursive: true });
    try { await fs.writeFile(file, id, { flag: 'wx', mode: 0o600 }); }
    catch (err) { if (err.code !== 'EEXIST') throw err; id = await readFallback(); }
  }
  if (!id) throw new Error('Empty StudyNotes device identifier');
  return hash('StudyNotes licence device v1:' + id);
}

module.exports = { deviceId };
