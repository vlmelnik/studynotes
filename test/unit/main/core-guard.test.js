'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const core = path.resolve(__dirname, '../../../src/core');
const shared = path.resolve(core, '../shared');
const purePackages = new Set(['nspell', 'pdf-lib', '@pdf-lib/fontkit']); // Review dependencies before allowing them here.
const under = (dir, file) => file.startsWith(dir + path.sep);

test('src/core only depends on core, shared and approved pure-JS packages', () => {
  const files = fs.readdirSync(core, { recursive: true }).filter((f) => /\.(?:[cm]?js)$/.test(f));
  assert.ok(files.includes('library.js'));
  const bad = [];
  for (const f of files) {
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
