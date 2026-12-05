'use strict';

const fs = require('fs');
const crypto = require('crypto');

const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');

// ------------------------------------------------------------ fake remote

class FakeRemote {
  constructor() {
    this.files = new Map(); // id -> { id, path, bytes, modifiedTime }
    this.calls = { upload: 0, update: 0, download: 0, remove: 0 };
    this.order = [];        // ['upload:<path>', 'download:<path>', ...]
    this.n = 0;
    this.rootId = 'root1';
  }
  _bytes(src) { return src instanceof Uint8Array ? Buffer.from(src) : fs.readFileSync(src); }
  _stamp() { return new Date(Date.UTC(2026, 0, 1) + ++this.n * 1000).toISOString(); }
  async list() {
    return [...this.files.values()].map((f) => ({ id: f.id, path: f.path, md5: md5(f.bytes), size: f.bytes.length, modifiedTime: f.modifiedTime }));
  }
  async upload(p, src) {
    this.calls.upload++; this.order.push('upload:' + p);
    const id = 'f' + ++this.n;
    this.files.set(id, { id, path: p, bytes: this._bytes(src), modifiedTime: this._stamp() });
    return { id, md5: md5(this.files.get(id).bytes) };
  }
  async update(id, p, src) {
    this.calls.update++; this.order.push('update:' + p);
    const f = this.files.get(id);
    f.bytes = this._bytes(src); f.modifiedTime = this._stamp();
    return { id, md5: md5(f.bytes) };
  }
  async download(id) {
    this.calls.download++; this.order.push('download:' + this.files.get(id).path);
    return Buffer.from(this.files.get(id).bytes);
  }
  async remove(id) { this.calls.remove++; this.files.delete(id); }
  // test helpers ("another device")
  put(p, content) { const id = 'x' + ++this.n; this.files.set(id, { id, path: p, bytes: Buffer.from(content), modifiedTime: this._stamp() }); return id; }
  byPath(p) { return [...this.files.values()].find((f) => f.path === p); }
  transfers() { return this.calls.upload + this.calls.update + this.calls.download + this.calls.remove; }
}

module.exports = { FakeRemote };
