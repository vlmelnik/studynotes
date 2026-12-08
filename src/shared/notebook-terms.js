'use strict';
// The words a notebook stresses – headings, bold text, table header cells –
// as a spelling hint for dictation (names and course terms).

const { parseRich } = require('./richtext');

const MAX_TERMS = 40;

function paragraphs(box) {
  if (box.html) return parseRich(box.html, { b: !!box.b });
  return box.b ? [[{ t: String(box.text || ''), b: true }]] : [];
}

// headings first, then bold text, then table cells
function stressed(page) {
  const boxes = (page?.texts || []).filter((box) => !box.contents).map(paragraphs).flat();
  const text = (runs, keep) => runs.map((r) => (!r.ix && keep(r) ? r.t : ' ')).join('');
  const cells = (page?.items || []).filter((it) => it.type === 'table')
    .flatMap((it) => (it.cells || []).flatMap((row, i) => row.filter((c) => c && (c.b || (it.hdr && i === 0))).map((c) => String(c.t || ''))));
  return [
    ...boxes.map((runs) => text(runs, (r) => r.heading)),
    ...boxes.map((runs) => text(runs, (r) => r.b && !r.heading)),
    ...cells,
  ];
}

// letters (with hyphens or apostrophes inside); short words only as
// abbreviations (PWM, but not "the")
function words(text) {
  return text.replace(/\$[^$]*\$|\\[a-z]+/gi, ' ').split(/[^\p{L}\p{M}\p{N}'’-]+/u)
    .map((w) => w.replace(/^['’-]+|['’-]+$/g, ''))
    .filter((w) => /^\p{L}[\p{L}\p{M}'’-]*$/u.test(w) && (w.length >= 4 || /\p{Lu}.*\p{Lu}/u.test(w)));
}

/** pages: page data, the most relevant first (read only as far as needed) → up to 40 words */
function notebookTerms(pages) {
  const terms = new Map(); // lower case -> as written
  for (const page of pages) {
    for (const word of stressed(page).flatMap(words)) {
      const key = word.toLowerCase();
      if (!terms.has(key)) terms.set(key, word);
      if (terms.size === MAX_TERMS) return [...terms.values()];
    }
  }
  return [...terms.values()];
}

module.exports = { notebookTerms };
