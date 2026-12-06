'use strict';

const path = require('path');
const fsp = require('fs').promises;
const { Library: CoreLibrary, sanitizeName, PAGE_SIZES } = require('../core/library');
const { createNodePlatform, atomicWrite, randomHex } = require('../platform/node');

class Library extends CoreLibrary {
  constructor(root) {
    const rootDir = path.resolve(root);
    super(createNodePlatform(rootDir));
    this.root = rootDir;
  }

  abs(rel) {
    const p = path.resolve(this.root, String(rel || '').replace(/\\/g, '/'));
    const prefix = this.root.endsWith(path.sep) ? this.root : this.root + path.sep;
    if (p !== this.root && !p.startsWith(prefix)) throw new Error('Path outside library: ' + rel);
    return p;
  }

  rel(abs) {
    return path.relative(this.root, abs).split(path.sep).join('/');
  }

  pageFile(rel, id) { return this.abs(this.pagePath(rel, id)); }
  textFile(rel, src) { return this.abs(this.textPath(rel, src)); }
  ocrFile(rel, src) { return this.abs(this.ocrPath(rel, src)); }

  cleanupPages(rel, remove) {
    return super.cleanupPages(rel, remove && ((file) => remove(this.abs(file))));
  }

  _pdfSource(file) {
    return { name: path.basename(file), copyTo: (target) => fsp.copyFile(file, this.abs(target)) };
  }

  async importPdf(parent, file, title) {
    return super.importPdf(parent, this._pdfSource(file), title);
  }

  async addSource(rel, file) {
    return super.addSource(rel, this._pdfSource(file));
  }

  importNotebookCopy(dir, parent, title) {
    const copyInto = typeof dir === 'function' ? dir : (target) => fsp.cp(dir, this.abs(target), { recursive: true });
    return super.importNotebookCopy(copyInto, parent, title);
  }

  async readAsset(rel, name) {
    const bytes = await super.readAsset(rel, name);
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
}

const newId = () => randomHex(8);

module.exports = { Library, atomicWrite, sanitizeName, newId, PAGE_SIZES };
