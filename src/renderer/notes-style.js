// The notes style editor (font, size, colours for white and dark paper) used
// for the app-wide style (Settings → AI assistant) and a notebook's own style
// (chat settings). `value` is a partial style; onChange gets the new partial.
import { dropdown, h } from './ui.js';
import { FONTS, fontCss, hasCyrillic, orderFontsForText } from '../shared/fonts.js';
import { DEFAULT_STYLE, notesStyle } from '../shared/notes-layout.js';

const COLORS = [['text', 'Text'], ['h1', 'Heading 1'], ['h1Bg', 'Marker heading 1'], ['h2', 'Heading 2'], ['h2Bg', 'Marker heading 2'], ['h3', 'Heading 3'], ['accent', 'Key terms'],
  ['formula', 'Formulas'], ['note', 'Side notes'], ['warn', 'Warnings'], ['boxBg', 'Box fill'], ['boxBorder', 'Box border']];
const PRESET_NAMES = [['classic', 'Classic'], ['pastel', 'Pastel markers'], ['night', 'Night pastel']];

export function notesStyleEditor(value, onChange, { base = null, resetLabel = 'Reset to default', text = '' } = {}) {
  let cur = JSON.parse(JSON.stringify(value || {}));
  const root = h('div', { class: 'notes-style' });
  const emit = () => { onChange(cur); draw(); };
  const draw = () => {
    const eff = notesStyle(base, cur);
    const ordered = orderFontsForText(text);
    const fontOpts = hasCyrillic(text)
      ? [...ordered.filter((k) => FONTS[k].cyr !== false).map((k) => [k, FONTS[k].label]),
        'sep', { header: 'No Cyrillic' },
        ...ordered.filter((k) => FONTS[k].cyr === false).map((k) => [k, FONTS[k].label])]
      : ordered.map((k) => [k, FONTS[k].label]);
    const font = dropdown('Notes font', fontOpts, eff.ff, (v) => {
      cur.ff = v;
      emit();
      root.querySelector('.app-dropdown').focus({ preventScroll: true });
    }, { search: 'Search fonts', literal: () => true });
    const size = h('input', { type: 'number', min: 9, max: 32, step: 0.5, value: eff.fs, class: 'ai-num', 'aria-label': 'Notes text size',
      onchange: (e) => { const v = Number(e.target.value); if (v >= 9 && v <= 32) { cur.fs = v; emit(); } } });
    const grid = h('div', { class: 'ns-grid' }, h('span', {}), h('b', {}, 'White paper'), h('b', {}, 'Dark paper'));
    for (const [k, label] of COLORS) {
      grid.append(h('span', {}, label));
      for (const mode of ['light', 'dark']) {
        grid.append(h('input', { type: 'color', value: eff[mode][k], 'aria-label': `${label} (${mode === 'light' ? 'white' : 'dark'} paper)`,
          onchange: (e) => { cur[mode] = { ...(cur[mode] || {}), [k]: e.target.value }; emit(); } }));
      }
    }
    const preview = (mode) => {
      const c = eff[mode];
      return h('div', { class: `ns-preview ${mode}`, style: { fontFamily: fontCss(eff.ff || DEFAULT_STYLE.ff), fontSize: eff.fs + 'px' } },
        h('div', { style: { color: c.h1, fontSize: eff.fs * 1.5 + 'px', fontWeight: 700, ...(eff.marker ? { background: c.h1Bg, borderRadius: '10px', padding: '0 8px', display: 'inline-block' } : {}) } }, 'Heading'),
        h('div', { style: { color: c.text } }, 'Text with a ', h('b', { style: { color: c.accent } }, 'key term'), '.'),
        h('div', { style: { color: c.formula } }, 'U₂ > U₁ ', h('span', { style: { color: c.note } }, '← side note'), ' ', h('span', { style: { color: c.warn } }, 'warning')),
        h('div', { style: { color: c.text, background: c.boxBg, border: `1.5px solid ${c.boxBorder}`, borderRadius: '6px', padding: '2px 6px', marginTop: '4px' } }, h('b', { style: { color: c.accent } }, 'Remember'), ': a framed statement'));
    };
    const presets = h('div', { class: 'row wrap ns-presets', role: 'radiogroup', 'aria-label': 'Notes style preset' },
      ...PRESET_NAMES.map(([k, label]) => h('button', { class: `chip${eff.preset === k ? ' active' : ''}`, role: 'radio', 'aria-checked': String(eff.preset === k), onclick: () => { cur = { preset: k }; emit(); } }, label)));
    const marker = h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!eff.marker, onchange: (e) => { cur.marker = e.target.checked; emit(); } }), h('span', {}, 'Marker behind headings'));
    root.replaceChildren(presets,
      h('div', { class: 'ns-fields' }, h('span', {}, 'Font'), font, h('span', {}, 'Size'),
        h('div', { class: 'row' }, size, h('button', { class: 'btn ghost small', onclick: () => { cur = {}; emit(); } }, resetLabel))),
      marker,
      h('div', { class: 'ns-previews' }, preview('light'), preview('dark')),
      grid);
  };
  draw();
  return root;
}
