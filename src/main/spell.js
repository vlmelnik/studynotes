'use strict';
const fs = require('fs');
const path = require('path');
const { correctLines, variants, loadDictionaries } = require('../core/spell');

const DIR = path.join(__dirname, '..', '..', 'assets', 'dict');
let dicts = null, idle = null;

function load() {
  clearTimeout(idle);
  idle = setTimeout(() => { dicts = null; }, 120000);
  idle.unref();
  return dicts ||= loadDictionaries((file) => fs.readFileSync(path.join(DIR, file)));
}

module.exports = { correctLines: (lines) => correctLines(lines, load), variants };
