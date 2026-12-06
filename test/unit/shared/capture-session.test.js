'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../../../src/shared/capture-session');

const T = 1_700_000_000_000;
const min = 60000;

test('parseTitle: the three browsers, an address as title, a normal app', () => {
  assert.deepStrictEqual(C.parseTitle('Semiconductors – Wikipedia - Google Chrome'), { app: 'Chrome', title: 'Semiconductors – Wikipedia', url: null });
  assert.deepStrictEqual(C.parseTitle('example.org/lecture/3 — Mozilla Firefox'), { app: 'Firefox', title: 'example.org/lecture/3', url: 'https://example.org/lecture/3' });
  assert.strictEqual(C.parseTitle('https://example.org - Microsoft​ Edge').url, 'https://example.org');
  assert.deepStrictEqual(C.parseTitle('Lecture 3.pdf - Viewer', 'Viewer'), { app: 'Viewer', title: 'Lecture 3.pdf - Viewer', url: null });
});

test('addItem: every kind; the same picture or the same text within 10 min is counted, not added; input untouched', () => {
  let s = C.newSession({ id: 's1', topic: 'Doping', startedAt: T });
  const s0 = s;
  s = C.addItem(s, { id: 'c1', kind: 'region', at: T + min, title: 'Doping - Google Chrome', image: { hash: 'h1', width: 400, height: 200 } });
  s = C.addItem(s, { id: 'c2', kind: 'window', at: T + 2 * min, title: 'Lecture.pdf - Viewer', app: 'Viewer', image: { hash: 'h2', width: 1200, height: 800 } });
  s = C.addItem(s, { id: 'c3', kind: 'page', at: T + 3 * min, image: { hash: 'h3', width: 1920, height: 1080 } });
  s = C.addItem(s, { id: 'c4', kind: 'text', at: T + 4 * min, text: 'Donors add free electrons.', title: 'Doping - Google Chrome' });
  s = C.addItem(s, { id: 'c5', kind: 'note', at: T + 5 * min, text: 'ask about p-n junction' });
  s = C.addItem(s, { id: 'c6', kind: 'region', at: T + 6 * min, image: { hash: 'h1', width: 400, height: 200 } });
  s = C.addItem(s, { id: 'c7', kind: 'text', at: T + 9 * min, text: '  Donors add   free electrons. ' });
  s = C.addItem(s, { id: 'c8', kind: 'text', at: T + 30 * min, text: 'Donors add free electrons.' });
  assert.strictEqual(s0.items.length, 0);
  assert.deepStrictEqual(s.items.map((x) => [x.id, x.count]), [['c1', 2], ['c2', 1], ['c3', 1], ['c4', 2], ['c5', 1], ['c8', 1]]);
  assert.throws(() => C.addItem(s, { id: 'x', kind: 'video' }), /Unknown kind/);
  assert.deepStrictEqual(C.summary(s), { counts: { region: 1, window: 1, page: 1, text: 2, note: 1 }, total: 6, minutes: 30 });
  assert.strictEqual(C.removeItem(s, 'c5').items.length, 5);
});

test('groups: by source in time order, also when apps take turns', () => {
  let s = C.newSession({ id: 's', startedAt: T });
  s = C.addItem(s, { id: 'a', kind: 'text', at: T + 1, text: 'one', title: 'A - Google Chrome' });
  s = C.addItem(s, { id: 'b', kind: 'text', at: T + 2, text: 'two', title: 'Lecture.pdf - Viewer', app: 'Viewer' });
  s = C.addItem(s, { id: 'c', kind: 'text', at: T + 3, text: 'three', title: 'A - Google Chrome' });
  s = C.addItem(s, { id: 'd', kind: 'note', at: T + 4, text: 'mine' });
  const g = C.groups(s);
  assert.deepStrictEqual(g.map((x) => [x.label, x.items.map((i) => i.id).join('')]), [['Chrome: A', 'ac'], ['Viewer: Lecture.pdf - Viewer', 'b'], ['Own notes', 'd']]);
});

test('forPrompt: one line per item with its id, pictures as refs, cut at the budget', () => {
  let s = C.newSession({ id: 's', topic: 'Doping', startedAt: T });
  s = C.addItem(s, { id: 'c1', kind: 'region', at: T + 1, title: 'Doping - Google Chrome', image: { hash: 'h1', width: 400, height: 200 } });
  s = C.addItem(s, { id: 'c2', kind: 'text', at: T + 2, text: 'Donors add free electrons.', title: 'Doping - Google Chrome' });
  for (let i = 0; i < 50; i++) s = C.addItem(s, { id: 'n' + i, kind: 'note', at: T + 10 + i, text: 'note number ' + i + ' '.repeat(i) + 'x'.repeat(40) });
  const all = C.forPrompt(s);
  assert.ok(all.text.startsWith('[c1] (region, Chrome: Doping) picture 400x200\n[c2] (text, Chrome: Doping) Donors add free electrons.'), all.text.slice(0, 200));
  assert.deepStrictEqual(all.refs, { c1: 'h1' });
  const cut = C.forPrompt(s, { budget: 400 });
  assert.ok(cut.text.length < 520 && /more items left out/.test(cut.text), cut.text);
});

test('setRole and setAllRoles: default picture, immutable updates, pictures only, validation', () => {
  let s = C.newSession({ id: 's', topic: 'Optics', startedAt: T });
  s = C.addItem(s, { id: 'c1', kind: 'region', at: T + 1, title: 'Optics - Google Chrome', image: { hash: 'h1', width: 400, height: 200 } });
  s = C.addItem(s, { id: 'c2', kind: 'page', at: T + 2, image: { hash: 'h2', width: 800, height: 600 } });
  s = C.addItem(s, { id: 'c3', kind: 'text', at: T + 3, text: 'Snell law' });
  s = C.addItem(s, { id: 'c4', kind: 'note', at: T + 4, text: 'check angle' });

  // absent role defaults to picture
  assert.strictEqual(s.items[0].role, undefined);
  assert.strictEqual(C.itemRole(s.items[0]), 'picture');

  // setRole updates only the target picture and leaves input untouched
  const s1 = C.setRole(s, 'c1', 'text');
  assert.strictEqual(s.items[0].role, undefined);
  assert.strictEqual(s1.items[0].role, 'text');
  assert.strictEqual(C.itemRole(s1.items[0]), 'text');
  assert.strictEqual(C.itemRole(s1.items[1]), 'picture');

  // setRole ignores text/note items and unknown ids
  const sIgnored = C.setRole(s1, 'c3', 'text');
  assert.strictEqual(sIgnored.items[2].role, undefined);
  const sMissing = C.setRole(s1, 'nope', 'text');
  assert.deepStrictEqual(sMissing.items, s1.items);

  // setRole can toggle back to picture
  const sBack = C.setRole(s1, 'c1', 'picture');
  assert.strictEqual(sBack.items[0].role, 'picture');
  assert.strictEqual(C.itemRole(sBack.items[0]), 'picture');

  // setAllRoles updates every picture, ignores text/note, leaves input untouched
  const allText = C.setAllRoles(s, 'text');
  assert.strictEqual(s.items[0].role, undefined);
  assert.deepStrictEqual(allText.items.map((x) => x.role), ['text', 'text', undefined, undefined]);
  const allPic = C.setAllRoles(allText, 'picture');
  assert.deepStrictEqual(allPic.items.map((x) => x.role), ['picture', 'picture', undefined, undefined]);

  // invalid roles throw
  assert.throws(() => C.setRole(s, 'c1', 'diagram'), /Unknown role/);
  assert.throws(() => C.setAllRoles(s, 'other'), /Unknown role/);
  assert.throws(() => C.addItem(s, { id: 'c5', kind: 'region', at: T + 5, image: { hash: 'h5', width: 10, height: 10 }, role: 'bad' }), /Unknown role/);
});

test('forPrompt and studyPrompt: role marks and prompt text with and without text sources', () => {
  let s = C.newSession({ id: 's', topic: 'Optics', startedAt: T });
  s = C.addItem(s, { id: 'c1', kind: 'region', at: T + 1, title: 'Optics - Google Chrome', image: { hash: 'h1', width: 400, height: 200 } });
  s = C.addItem(s, { id: 'c2', kind: 'region', at: T + 2, title: 'Optics - Google Chrome', image: { hash: 'h2', width: 500, height: 300 }, text: 'slide 2' });
  s = C.addItem(s, { id: 'c3', kind: 'text', at: T + 3, title: 'Optics - Google Chrome', text: 'n1 sin(a1) = n2 sin(a2)' });

  // Without any text-marked picture: no role marks, today's prompt unchanged
  const plainFp = C.forPrompt(s);
  assert.strictEqual(plainFp.hasText, false);
  assert.ok(!/\(text source\)|\(picture\)/.test(plainFp.text), plainFp.text);
  const plainPrompt = C.studyPrompt(s, { topic: 'Optics', prompt: 'add formulas', ids: new Map([['c1', 'a1'], ['c2', 'a2']]) });
  assert.match(plainPrompt, /a screenshot that is mostly text becomes text in the notes \(transcribe it, no image\)/);
  assert.ok(!/never insert it as an image/.test(plainPrompt));
  assert.match(plainPrompt, /\[a1\] \(region, Chrome: Optics\) picture 400x200\n\[a2\] \(region, Chrome: Optics\) picture 500x300 – slide 2/);
  assert.match(plainPrompt, /The user's wishes: add formulas/);

  // Mark the second picture as text source: EVERY picture gets marked, even the earlier picture item
  const mixed = C.setRole(s, 'c2', 'text');
  const mixedFp = C.forPrompt(mixed);
  assert.strictEqual(mixedFp.hasText, true);
  assert.strictEqual(mixedFp.text, [
    '[c1] (region, Chrome: Optics) picture 400x200 (picture)',
    '[c2] (region, Chrome: Optics) picture 500x300 (text source) – slide 2',
    '[c3] (text, Chrome: Optics) n1 sin(a1) = n2 sin(a2)',
  ].join('\n'));
  const mixedPrompt = C.studyPrompt(mixed, { topic: 'Optics', ids: new Map([['c1', 'a1'], ['c2', 'a2']]) });
  assert.ok(!/a screenshot that is mostly text becomes text in the notes/.test(mixedPrompt));
  assert.match(mixedPrompt, /read it and use its content as source text for the notes; never insert it as an image/);
  assert.match(mixedPrompt, /insert it as an image block with its id and a short, relevant caption \(remove_background: true when it sits on a plain page background\)/);
  assert.match(mixedPrompt, /\[a1\] \(region, Chrome: Optics\) picture 400x200 \(picture\)/);
  assert.match(mixedPrompt, /\[a2\] \(region, Chrome: Optics\) picture 500x300 \(text source\) – slide 2/);

  // All pictures marked text
  const allText = C.setAllRoles(s, 'text');
  const allFp = C.forPrompt(allText);
  assert.strictEqual(allFp.hasText, true);
  assert.match(allFp.text, /\[c1\].*\(text source\)/);
  assert.match(allFp.text, /\[c2\].*\(text source\)/);
  assert.ok(!/\(picture\)/.test(allFp.text));
});
