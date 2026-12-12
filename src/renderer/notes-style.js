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
    const size = h('input', { type: 'number', min: 9, max: 32, step: 0.5, value: eff.fs, class: 'input sm ai-num', 'aria-label': 'Notes text size',
      onchange: (e) => { const v = Number(e.target.value); if (v >= 9 && v <= 32) { cur.fs = v; emit(); } } });
    const well = (k, label, mode) => {
      const paper = mode === 'light' ? 'White paper' : 'Dark paper';
      return h('span', { class: `ns-well ${mode}`, title: paper },
        h('input', { type: 'color', value: eff[mode][k], 'aria-label': `${label} (${paper.toLowerCase()})`,
          onchange: (e) => { cur[mode] = { ...(cur[mode] || {}), [k]: e.target.value }; emit(); } }));
    };
    const colors = h('div', { class: 'ns-card ns-colors' },
      h('div', { class: 'ns-colors-head' }, h('b', {}, 'Colours'),
        ...['light', 'dark'].map((mode) => h('span', { class: 'ns-legend' }, h('i', { class: mode }), h('span', {}, mode === 'light' ? 'White paper' : 'Dark paper')))),
      h('div', { class: 'ns-grid' }, ...COLORS.map(([k, label]) => h('div', { class: 'ns-color' },
        h('span', {}, label), h('span', { class: 'ns-pair' }, well(k, label, 'light'), well(k, label, 'dark'))))));
    const preview = (mode) => {
      const c = eff[mode];
      return h('figure', { class: 'ns-sheet' }, h('figcaption', {}, mode === 'light' ? 'White paper' : 'Dark paper'),
        h('div', { class: `ns-preview ${mode}`, style: { fontFamily: fontCss(eff.ff || DEFAULT_STYLE.ff), fontSize: eff.fs + 'px' } },
          h('div', { style: { color: c.h1, fontSize: eff.fs * 1.5 + 'px', fontWeight: 700, ...(eff.marker ? { background: c.h1Bg, borderRadius: '10px', padding: '0 8px', display: 'inline-block' } : {}) } }, 'Heading'),
          h('div', { style: { color: c.text } }, 'Text with a ', h('b', { style: { color: c.accent } }, 'key term'), '.'),
          h('div', { style: { color: c.formula } }, 'U₂ > U₁ ', h('span', { style: { color: c.note } }, '← side note'), ' ', h('span', { style: { color: c.warn } }, 'warning')),
          h('div', { style: { color: c.text, background: c.boxBg, border: `1.5px solid ${c.boxBorder}`, borderRadius: '6px', padding: '2px 6px', marginTop: '4px' } }, h('b', { style: { color: c.accent } }, 'Remember'), ': a framed statement')));
    };
    // Each preset shows itself on the paper it was made for.
    const presets = h('div', { class: 'ns-presets', role: 'radiogroup', 'aria-label': 'Notes style preset' },
      ...PRESET_NAMES.map(([k, label]) => {
        const style = notesStyle({ preset: k });
        const paper = k === 'night' ? 'dark' : 'light';
        const c = style[paper];
        return h('button', { class: `ns-preset${eff.preset === k ? ' active' : ''}`, role: 'radio', 'aria-checked': String(eff.preset === k), onclick: () => { cur = { preset: k }; emit(); } },
          h('span', { class: `ns-preset-paper ${paper}`, 'aria-hidden': 'true' },
            h('span', { class: 'ns-preset-aa', style: { fontFamily: fontCss(style.ff), color: c.h1, background: style.marker ? c.h1Bg : 'transparent' } }, 'Aa'),
            h('span', { class: 'ns-preset-dots' }, ...[c.accent, c.formula, c.warn].map((color) => h('i', { style: { background: color } })))),
          h('span', { class: 'ns-preset-name' }, label));
      }));
    const marker = h('label', { class: 'ns-field' }, h('span', {}, 'Marker behind headings'),
      h('span', { class: 'switch' }, h('input', { type: 'checkbox', role: 'switch', checked: !!eff.marker, onchange: (e) => { cur.marker = e.target.checked; emit(); } }), h('span', { class: 'switch-track' })));
    root.replaceChildren(presets,
      h('div', { class: 'ns-card ns-fields' },
        h('div', { class: 'ns-field' }, h('span', {}, 'Font'), font),
        h('div', { class: 'ns-field' }, h('span', {}, 'Size'),
          h('div', { class: 'row' }, h('button', { class: 'btn ghost small', onclick: () => { cur = {}; emit(); } }, resetLabel), size)),
        marker),
      h('div', { class: 'ns-previews' }, preview('light'), preview('dark')),
      colors);
  };
  draw();
  return root;
}
