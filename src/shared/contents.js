'use strict';

const { parseRich } = require('./richtext');
const { mapPdfOutline } = require('./outline');
const { escHtml, LINE_H } = require('./util');

const CONTENTS_ATTR = /^<span data-contents="([^"]+)">/;
const TARGET = /^([\w-]{1,100})(?::([\w-]{1,100}):(\d{1,8}))?$/;

function contentsTarget(value) {
  const match = TARGET.exec(value || '');
  if (!match || value === 'title') return null;
  return { pageId: match[1], textId: match[2], paragraph: Number(match[3]) };
}

const contentsMarker = (box) => CONTENTS_ATTR.exec(box.html || '')?.[1];

function pdfGroups(pages) {
  const groups = new Map();
  pages.forEach((page, index) => {
    if (page.kind !== 'pdf') return;
    const src = page.src || 'main';
    if (!groups.has(src)) groups.set(src, []);
    groups.get(src).push({ pageId: page.id, number: index + 1 });
  });
  return groups;
}

function pageRanges(pages) {
  const ranges = [];
  for (const { number } of pages) {
    if (ranges.at(-1)?.[1] === number - 1) ranges.at(-1)[1] = number;
    else ranges.push([number, number]);
  }
  return ranges.map(([a, b]) => a === b ? a : `${a}–${b}`).join(', ');
}

function buildContents(pages, dataOf, sources, outlines, pdfLabel) {
  const numbers = new Map(pages.map((page, index) => [page.id, index + 1]));
  const roots = [], stack = [];
  for (const page of pages) {
    const texts = [...(dataOf(page.id).texts || [])].sort((a, b) => a.y - b.y || a.x - b.x);
    for (const box of texts) {
      if (!box.html?.includes('data-heading') || contentsMarker(box)) continue;
      parseRich(box.html).forEach((runs, paragraph) => {
        const level = runs.find((r) => r.heading && r.t.trim())?.heading;
        const title = runs.map((r) => r.t).join('').trim().replace(/\s+/g, ' ');
        if (!level || !title) return;
        const entry = { title, level, pageId: page.id, textId: box.id, paragraph, number: numbers.get(page.id), items: [] };
        while (stack.length && stack.at(-1).level >= level) stack.pop();
        (stack.at(-1)?.items || roots).push(entry);
        stack.push(entry);
      });
    }
  }
  const numberItems = (items) => items.map((item) => ({
    ...item, number: numbers.get(item.pageId), items: numberItems(item.items),
  }));
  for (const [src, pagesInGroup] of pdfGroups(pages)) {
    const { pageId, number } = pagesInGroup[0];
    roots.push({ title: sources?.[src]?.name || pdfLabel, pageId, number, src, pages: pagesInGroup,
      items: numberItems(mapPdfOutline(outlines.get(src) || [], src, pages)) });
  }
  return roots.sort((a, b) => a.number - b.number);
}

/** Rows in tree order, with missing heading levels still visibly indented. */
function flattenContents(entries, depth = 0) {
  return entries.flatMap((entry) => {
    const indent = Math.max(depth, (entry.textId ? entry.level : 1) - 1);
    return [{ ...entry, indent }, ...flattenContents(entry.items, indent + 1)];
  });
}

function layoutContents(entries, page, title, { measure, newId, ff }) {
  const margin = 44, fs = 14, gap = 25;
  const makeBox = (text, marker, x, y, size, b = false) => ({
    id: newId(), x, y, w: page.w - margin - x, h: Math.ceil(size * LINE_H), lines: 1,
    fs: size, ff, c: '#1c1c1e', b, text, html: `<span data-contents="${marker}">${escHtml(text)}</span>`,
  });
  const texts = [makeBox(title, 'title', margin, 48, 25, true)];
  let y = 94;
  for (const entry of flattenContents(entries)) {
    if (!entry.number) continue;
    const marker = entry.textId ? `${entry.pageId}:${entry.textId}:${entry.paragraph}` : entry.pageId;
    const x = margin + Math.min(entry.indent, 8) * 16;
    const width = page.w - margin - x;
    const suffix = ` ${entry.number}`;
    const dotWidth = measure('.', fs);
    const budget = width - measure(` ....${suffix}`, fs) - 2;
    let label = entry.title;
    if (measure(label, fs) > budget) {
      const chars = [...label];
      let lo = 0, hi = chars.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (measure(chars.slice(0, mid).join('') + '…', fs) <= budget) lo = mid;
        else hi = mid - 1;
      }
      label = chars.slice(0, lo).join('').trimEnd() + '…';
    }
    const dots = Math.max(4, Math.floor((width - 2 - measure(label + ' ' + suffix, fs)) / dotWidth));
    texts.push(makeBox(`${label} ${'.'.repeat(dots)}${suffix}`, marker, x, y, fs));
    y += gap;
  }
  return { texts, height: Math.max(page.h, y + margin) };
}

module.exports = { buildContents, contentsMarker, contentsTarget, flattenContents, layoutContents, pageRanges, pdfGroups };
