'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isBuiltin } = require('node:module');
const esbuild = require('esbuild');

const core = path.resolve(__dirname, '../../../src/core');
const shared = path.resolve(core, '../shared');
const purePackages = new Set(['nspell', 'pdf-lib', '@pdf-lib/fontkit']); // Review dependencies before allowing them here.
const under = (dir, file) => file.startsWith(dir + path.sep);
// Moved verbatim from src/main; the next commit ports them to the platform adapter.
const pendingPort = new Set(['backup.js', 'localbackup.js']);
const coreFiles = fs.readdirSync(core, { recursive: true }).filter((f) => /\.(?:[cm]?js)$/.test(f) && !pendingPort.has(f));

test('src/core only depends on core, shared and approved pure-JS packages', () => {
  assert.ok(coreFiles.includes('library.js'));
  const bad = [];
  for (const f of coreFiles) {
    const file = path.join(core, f);
    const src = fs.readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
    for (const [, specifier] of src.matchAll(/(?:\b(?:require|import)\s*\(\s*|\b(?:from|import)\s*)['"]([^'"]+)['"]/g)) {
      const target = path.resolve(path.dirname(file), specifier);
      if (specifier.startsWith('./') && under(core, target)) continue;
      if (specifier.startsWith('../shared/') && under(shared, target)) continue;
      if (!purePackages.has(specifier)) bad.push(`${f}: ${specifier}`);
    }
    const code = src.replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, "''");
    for (const global of code.match(/\b(?:Buffer|process|__dirname|__filename|document|window)\b/g) || []) {
      bad.push(`${f}: ${global}`);
    }
  }
  assert.deepStrictEqual(bad, []);
});

test('every src/core module bundles for browsers with all dependencies resolved', async () => {
  const { metafile } = await esbuild.build({
    entryPoints: coreFiles.map((file) => path.join(core, file)),
    outdir: 'core-browser-check',
    bundle: true,
    platform: 'browser',
    metafile: true,
    write: false,
    logLevel: 'silent',
  });
  // esbuild can leave a require in try/catch unresolved without failing the build.
  const builtins = Object.entries(metafile.inputs).flatMap(([file, { imports }]) =>
    imports.filter((imp) => imp.external && isBuiltin(imp.path)).map((imp) => `${file}: ${imp.path}`));
  assert.deepEqual(builtins, []);
});
