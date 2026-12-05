'use strict';
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Library } = require('../../../src/main/library');
const { Library: CoreLibrary } = require('../../../src/core/library');
const { createMemoryPlatform } = require('../../../src/platform/memory');

async function desktop(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sn-library-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const lib = new Library(path.join(tmp, 'library'));
  return {
    lib,
    fs: lib.fs,
    async writeAt(rel, data, time) {
      await lib.fs.writeAtomic(rel, data);
      await fs.utimes(lib.abs(rel), time, time);
    },
    async pdfSource(name, bytes) {
      const file = path.join(tmp, name);
      await fs.writeFile(file, bytes);
      return file;
    },
    async notebookSource(files) {
      const source = new Library(path.join(tmp, 'backup'));
      for (const [rel, data] of Object.entries(files)) await source.fs.writeAtomic(rel, data);
      return source.root;
    },
    pagePath: (rel, id) => lib.rel(lib.pageFile(rel, id)),
  };
}

async function memory() {
  let time;
  const platform = createMemoryPlatform({ now: () => time ?? Date.now() });
  const { fs } = platform;
  const lib = new CoreLibrary(platform);
  return {
    lib,
    fs,
    async writeAt(rel, data, date) {
      time = date.getTime();
      try { await fs.writeAtomic(rel, data); } finally { time = undefined; }
    },
    async pdfSource(name, bytes) {
      return { name, copyTo: (target) => fs.writeAtomic(target, bytes) };
    },
    async notebookSource(files) {
      return async (target) => {
        for (const [rel, data] of Object.entries(files)) await fs.writeAtomic(target + '/' + rel, data);
      };
    },
    pagePath: (rel, id) => lib.pagePath(rel, id),
  };
}

module.exports = function testLibrary(title, run) {
  for (const [name, make] of [['node', desktop], ['memory', memory]]) {
    test(`${name} library: ${title}`, async (t) => {
      const fixture = await make(t);
      await fixture.lib.ensureRoot();
      await run(fixture);
    });
  }
};
