'use strict';
// Fonts available for text boxes and tables. The same TTF files are used on
// screen (@font-face) and in the PDF export, so both look identical.
// Variable fonts (single file) get bold/italic synthesised in the export.

const four = (n) => ({ r: `${n}-Regular.ttf`, b: `${n}-Bold.ttf`, i: `${n}-Italic.ttf`, bi: `${n}-BoldItalic.ttf` });

// Ordered by how often they appear in documents. kind: sans / serif / mono
// (used by "Make text editable" to keep one kind of typeface); cyr: false =
// no Cyrillic letters (not offered for Russian text) and carries a bundled
// Cyrillic-capable `fallback` of the same kind matched by x-height & width:
//   cambria (Caladea, xH 0.467, latW 18.27) → serif (Liberation Serif, xH 0.459, latW 18.27)
//   georgia (Gelasio, xH 0.481, latW 19.68) → ptserif (PT Serif, xH 0.500, latW 19.84)
//   lato    (Lato,    xH 0.506, latW 19.24) → ptsans (PT Sans,  xH 0.500, latW 19.24)
const FONTS = {
  // noSubset: pdf-lib's subsetter drops glyphs of these fonts → embed whole
  // (checked for every font by test/export.test.js).
  carlito: { label: 'Calibri style', css: 'SN Carlito', kind: 'sans', noSubset: true, files: { r: 'Carlito-Regular.ttf', b: 'Carlito-Bold.ttf', i: 'Carlito-Italic.ttf', bi: 'Carlito-BoldItalic.ttf' } },
  sans: { label: 'Arial style', css: 'SN Sans', kind: 'sans', files: { r: 'LiberationSans-Regular.ttf', b: 'LiberationSans-Bold.ttf', i: 'LiberationSans-Italic.ttf', bi: 'LiberationSans-BoldItalic.ttf' } },
  serif: { label: 'Times style', css: 'SN Serif', kind: 'serif', files: { r: 'LiberationSerif-Regular.ttf', b: 'LiberationSerif-Bold.ttf', i: 'LiberationSerif-Italic.ttf', bi: 'LiberationSerif-BoldItalic.ttf' } },
  cambria: { label: 'Cambria style', css: 'SN Caladea', kind: 'serif', cyr: false, fallback: 'serif', files: four('Caladea') },
  georgia: { label: 'Georgia style', css: 'SN Gelasio', kind: 'serif', cyr: false, fallback: 'ptserif', files: four('Gelasio') },
  opensans: { label: 'Open Sans', css: 'SN Open Sans', kind: 'sans', files: four('OpenSans') },
  roboto: { label: 'Roboto', css: 'SN Roboto', kind: 'sans', files: four('Roboto') },
  inter: { label: 'Inter (Helvetica Neue style)', css: 'SN Inter', kind: 'sans', noSubset: true, files: four('Inter') },
  lato: { label: 'Lato', css: 'SN Lato', kind: 'sans', cyr: false, fallback: 'ptsans', files: four('Lato') },
  sourcesans: { label: 'Source Sans', css: 'SN Source Sans', kind: 'sans', noSubset: true, files: four('SourceSans3') },
  fira: { label: 'Fira Sans', css: 'SN Fira Sans', kind: 'sans', noSubset: true, files: four('FiraSans') },
  montserrat: { label: 'Montserrat', css: 'SN Montserrat', kind: 'sans', files: four('Montserrat') },
  notosans: { label: 'Noto Sans', css: 'SN Noto Sans', kind: 'sans', noSubset: true, files: four('NotoSans') },
  notoserif: { label: 'Noto Serif', css: 'SN Noto Serif', kind: 'serif', noSubset: true, files: four('NotoSerif') },
  garamond: { label: 'Garamond style', css: 'SN Garamond', kind: 'serif', noSubset: true, files: four('EBGaramond') },
  ptsans: { label: 'PT Sans', css: 'SN PT Sans', kind: 'sans', noSubset: true, files: four('PTSans') },
  ptserif: { label: 'PT Serif', css: 'SN PT Serif', kind: 'serif', noSubset: true, files: four('PTSerif') },
  mono: { label: 'Courier style', css: 'SN Mono', kind: 'mono', files: { r: 'LiberationMono-Regular.ttf', b: 'LiberationMono-Bold.ttf', i: 'LiberationMono-Italic.ttf', bi: 'LiberationMono-BoldItalic.ttf' } },
  // handwriting (kind 'hand': recognised handwriting gets the closest one)
  hand: { label: 'Handwriting', css: 'SN Hand', kind: 'hand', files: { r: 'Neucha-Regular.ttf' } },
  caveat: { label: 'Caveat (handwriting)', css: 'SN Caveat', kind: 'hand', noSubset: true, files: { r: 'Caveat-Regular.ttf', b: 'Caveat-Bold.ttf' } },
  pangolin: { label: 'Pangolin (neat handwriting)', css: 'SN Pangolin', kind: 'hand', noSubset: true, files: { r: 'Pangolin-Regular.ttf' } },
  marck: { label: 'Marck Script (cursive)', css: 'SN Marck', kind: 'hand', files: { r: 'MarckScript-Regular.ttf' } },
  badscript: { label: 'Bad Script (cursive)', css: 'SN Bad Script', kind: 'hand', files: { r: 'BadScript-Regular.ttf' } },
  round: { label: 'Rounded', css: 'SN Round', files: { r: 'Comfortaa-Variable.ttf' }, variable: true },
};

const DEFAULT_FONT = 'carlito';
// Bundled last-resort fallback for symbols and scripts missing from the primary
// and kind-matched fallback fonts – identical on screen (@font-face) and in PDF export.
const FALLBACK_CSS = 'SN DejaVu';
const FALLBACK_FILE = 'DejaVuSans.ttf';

function fontFile(id, b, i) {
  const f = FONTS[id] || FONTS[DEFAULT_FONT];
  const key = b && i ? 'bi' : b ? 'b' : i ? 'i' : 'r';
  const file = f.files[key];
  return { file: file || f.files.r, synthBold: !f.files[key] && b, synthItalic: !f.files[key] && i, subset: !f.noSubset };
}

// Ordered bundled font ids to try before the last-resort DejaVuSans.
function fontChain(id) {
  const chain = [];
  const seen = new Set();
  let cur = FONTS[id] ? id : DEFAULT_FONT;
  while (cur && FONTS[cur] && !seen.has(cur)) {
    seen.add(cur);
    chain.push(cur);
    cur = FONTS[cur].fallback;
  }
  return chain;
}

// Ordered font file specs for PDF export: primary → fallback(s) → DejaVuSans.
function fontFiles(id, b, i) {
  const out = fontChain(id).map((fid) => fontFile(fid, b, i));
  out.push({ file: FALLBACK_FILE, synthBold: !!b, synthItalic: !!i, subset: true });
  return out;
}

// CSS font-family chain used everywhere on screen so per-glyph fallback matches PDF export.
function fontCss(id) {
  return [...fontChain(id).map((fid) => `"${FONTS[fid].css}"`), `"${FALLBACK_CSS}"`, 'sans-serif'].join(', ');
}

const CYRILLIC = /[\u0400-\u04FF]/;
function hasCyrillic(text) {
  return CYRILLIC.test(String(text || ''));
}

// Order font ids for the font picker: when `text` contains Cyrillic, keep fonts
// with Cyrillic in their usual order first, then move `cyr: false` fonts to the
// end (still selectable). Latin-only or empty text keeps the usual order.
function orderFontsForText(text, ids = Object.keys(FONTS)) {
  const list = [...ids];
  if (!hasCyrillic(text)) return list;
  const withCyr = [], withoutCyr = [];
  for (const id of list) {
    if (FONTS[id] && FONTS[id].cyr === false) withoutCyr.push(id);
    else withCyr.push(id);
  }
  return [...withCyr, ...withoutCyr];
}

function fontFaceCss(baseUrl) {
  const out = [];
  for (const f of Object.values(FONTS)) {
    for (const [key, file] of Object.entries(f.files)) {
      const weight = f.variable ? '300 700' : key.includes('b') ? '700' : '400';
      const style = key.includes('i') ? 'italic' : 'normal';
      out.push(`@font-face{font-family:"${f.css}";src:url("${baseUrl}${file}") format("truetype");font-weight:${weight};font-style:${style};font-display:block;}`);
    }
  }
  // Not for the blocks with colour emoji (Misc Technical, Misc Symbols, Dingbats,
  // Misc Symbols and Arrows, U+1F000–1FAFF): there the system emoji font wins as before.
  const range = 'U+0000-22FF,U+2400-25FF,U+27C0-2AFF,U+2C00-1EFFF,U+1FB00-10FFFF';
  out.push(`@font-face{font-family:"${FALLBACK_CSS}";src:url("${baseUrl}${FALLBACK_FILE}") format("truetype");font-weight:400;font-style:normal;font-display:block;unicode-range:${range};}`);
  return out.join('\n');
}

// The user's own fonts (.ttf / .otf in the library's .fonts folder): added at runtime
// on screen and in the export. id "u-…" – a notebook that uses one shows the
// default font where the file is missing (another PC); the text itself stays.
const USER_FILE = /^[\w .()+-]{1,120}\.(ttf|otf)$/i;
function userFontId(file) {
  let h = 2166136261; // FNV-1a: a short stable id from the file name
  for (const ch of String(file).toLowerCase()) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return 'u-' + h.toString(36);
}
function addUserFonts(files) {
  for (const id of Object.keys(FONTS)) if (FONTS[id].kind === 'user') delete FONTS[id];
  const added = [];
  for (const file of files || []) {
    if (!USER_FILE.test(file)) continue;
    const id = userFontId(file);
    FONTS[id] = { label: file.replace(/\.(ttf|otf)$/i, ''), css: `SN User ${id}`, kind: 'user', noSubset: true, files: { r: 'user:' + file } };
    added.push(id);
  }
  return added;
}

module.exports = { FONTS, DEFAULT_FONT, FALLBACK_CSS, FALLBACK_FILE, fontFile, fontChain, fontFiles, fontCss, hasCyrillic, orderFontsForText, fontFaceCss, addUserFonts, userFontId, USER_FILE };
