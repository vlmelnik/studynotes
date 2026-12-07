'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { fontFile, fontFiles, fontChain, fontCss, fontFaceCss, orderFontsForText, hasCyrillic, FONTS, FALLBACK_CSS, FALLBACK_FILE } = require('../../../src/shared/fonts');

const ROOT = path.join(__dirname, '..', '..', '..');

test('fonts: every font file exists, variants resolve', () => {
  for (const f of Object.values(FONTS)) for (const file of Object.values(f.files)) assert.ok(fs.existsSync(path.join(ROOT, 'assets', 'fonts', file)), file);
  assert.ok(fs.existsSync(path.join(ROOT, 'assets', FALLBACK_FILE)), FALLBACK_FILE);
  assert.deepStrictEqual(fontFile('hand', true, true), { file: 'Neucha-Regular.ttf', synthBold: true, synthItalic: true, subset: true });
  assert.strictEqual(fontFile('serif', true, false).file, 'LiberationSerif-Bold.ttf');
});

test('fonts: every non-Cyrillic font has a Cyrillic fallback of the same kind and unified CSS chain', () => {
  for (const [id, f] of Object.entries(FONTS)) {
    if (f.cyr === false) {
      assert.ok(f.fallback && FONTS[f.fallback], `${id} must declare a bundled fallback`);
      assert.strictEqual(FONTS[f.fallback].kind, f.kind, `${id} fallback must match kind`);
      assert.notStrictEqual(FONTS[f.fallback].cyr, false, `${id} fallback must support Cyrillic`);
    }
  }
  assert.deepStrictEqual(fontChain('georgia'), ['georgia', 'ptserif']);
  assert.deepStrictEqual(fontChain('cambria'), ['cambria', 'serif']);
  assert.deepStrictEqual(fontChain('lato'), ['lato', 'ptsans']);
  assert.deepStrictEqual(fontChain('ptserif'), ['ptserif']);

  assert.strictEqual(fontCss('georgia'), `"SN Gelasio", "SN PT Serif", "${FALLBACK_CSS}", sans-serif`);
  assert.strictEqual(fontCss('cambria'), `"SN Caladea", "SN Serif", "${FALLBACK_CSS}", sans-serif`);
  assert.strictEqual(fontCss('lato'), `"SN Lato", "SN PT Sans", "${FALLBACK_CSS}", sans-serif`);
  assert.strictEqual(fontCss('carlito'), `"SN Carlito", "${FALLBACK_CSS}", sans-serif`);

  // Export file chain preserves noSubset on fallbacks and synthetic bold/italic on last-resort DejaVu.
  assert.deepStrictEqual(fontFiles('georgia', true, false), [
    { file: 'Gelasio-Bold.ttf', synthBold: false, synthItalic: false, subset: true },
    { file: 'PTSerif-Bold.ttf', synthBold: false, synthItalic: false, subset: false },
    { file: 'DejaVuSans.ttf', synthBold: true, synthItalic: false, subset: true },
  ]);
  assert.deepStrictEqual(fontFiles('hand', true, true), [
    { file: 'Neucha-Regular.ttf', synthBold: true, synthItalic: true, subset: true },
    { file: 'DejaVuSans.ttf', synthBold: true, synthItalic: true, subset: true },
  ]);

  const css = fontFaceCss('fonts/');
  assert.ok(css.includes(`font-family:"${FALLBACK_CSS}"`) && css.includes(`url("fonts/${FALLBACK_FILE}")`), 'fontFaceCss includes SN DejaVu');
});

test('fonts: orderFontsForText keeps order for Latin/empty text and moves cyr:false fonts to the end for Cyrillic text', () => {
  const all = Object.keys(FONTS);
  assert.strictEqual(hasCyrillic('Hello world 123'), false);
  assert.strictEqual(hasCyrillic(''), false);
  assert.strictEqual(hasCyrillic('Привет world'), true);
  assert.strictEqual(hasCyrillic('Ёжик'), true);

  // Latin-only and empty: exact usual order unchanged.
  assert.deepStrictEqual(orderFontsForText('Hello world'), all);
  assert.deepStrictEqual(orderFontsForText(''), all);
  assert.deepStrictEqual(orderFontsForText(null), all);

  // Cyrillic text: all Cyrillic-capable fonts first (usual order), then cyr:false fonts (usual order).
  const ordered = orderFontsForText('Привет, мир!');
  assert.strictEqual(ordered.length, all.length);
  const cyrIds = all.filter((id) => FONTS[id].cyr !== false);
  const nonCyrIds = all.filter((id) => FONTS[id].cyr === false);
  assert.deepStrictEqual(ordered, [...cyrIds, ...nonCyrIds]);
  assert.deepStrictEqual(ordered.slice(-nonCyrIds.length), ['cambria', 'georgia', 'lato']);

  // Mixed Cyrillic + Latin also triggers Cyrillic-first ordering.
  assert.deepStrictEqual(orderFontsForText('Formula №1: энергия'), [...cyrIds, ...nonCyrIds]);
});
