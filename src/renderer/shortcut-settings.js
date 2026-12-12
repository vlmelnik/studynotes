// Settings → Keyboard shortcuts: a search field and rows in sections, the key
// combination of each on the right. A click on it records a new one in place.
// Without `editable` it is a plain reference (⋯ menu → Keyboard shortcuts).
import { h, shortcutBinding, sameKey } from './ui.js';
import { icon } from './icons.js';
import { commands, commandGroups, binding, shortcutOwner, bindingError } from '../shared/shortcuts.js';
import { t as tr } from './i18n.js';

// Keys and gestures that cannot be changed.
const reference = [
  ['Space + drag', 'Pan (any tool)'], ['Shift + wheel', 'Scroll fast'], ['Shift + drag (highlighter)', 'Straight line'],
  ['Middle mouse drag', 'Pan'], ['Ctrl + wheel', 'Zoom'], ['Ctrl + 0', 'Fit width'], ['Ctrl + Z / Ctrl + Y', 'Undo / Redo'],
  ['Ctrl + C / X', 'Copy / Cut selection'], ['Ctrl + Shift + D', 'Duplicate selection'],
  ['Ctrl + drag / Alt + click / Alt + S', 'In a study session: a region / a window / the screen'],
  ['Ctrl + V', 'Paste pictures, text, tables, files'], ['Ctrl + A', 'Select everything on the page'],
  ['Del', 'Delete selection'], ['Ctrl + B / I / U', 'Bold / italic / underline'], ['Ctrl + F', 'Search in notebook'],
  ['Ctrl + Shift + B', 'Show / hide pages'], ['PgUp / PgDn', 'Previous / next page'], ['Ctrl + W', 'Close tab'], ['Ctrl + Tab', 'Next tab'],
  ['Pen eraser end / barrel button', 'Erase'], ['Hold the pen button', 'Erase, then back to the pen'], ['Alt + wheel', 'Resize selection or tool size'],
];

const CAPABILITIES = { liveInk: 'inkToText', pdf: 'reader', study: 'study' };
const keycaps = (key) => key.split('+').map((part) => h('kbd', {}, part));
const squash = (text) => text.toLowerCase().replace(/[\s+]/g, '');

export function shortcutTable(app, editable = false) {
  const panel = h('fieldset', { class: 'shortcut-settings' });
  const painters = [];
  const groups = [];

  const addGroup = (title, rows) => {
    if (!rows.length) return;
    const el = h('section', { class: 'shortcut-group' }, h('h3', { class: 'shortcut-group-title' }, title),
      h('table', { class: 'shortcuts' }, h('tbody', {}, rows.map((row) => row.el))));
    groups.push({ el, rows });
  };

  const commandRow = (command) => {
    const [def, label] = commands[command];
    const current = () => binding(app.settings.keys, command);
    const row = { label, key: current };
    if (!editable) {
      row.el = h('tr', {}, h('td', { class: 'shortcut-name' }, label),
        h('td', { class: 'shortcut-keys' }, h('span', { class: 'shortcut-combo no-i18n' }, keycaps(current()))));
      return row;
    }
    const nameId = `shortcut-name-${command}`;
    const note = h('div', { class: 'shortcut-conflict', role: 'status' });
    const button = h('button', { type: 'button', class: 'shortcut-key no-i18n', 'aria-describedby': nameId });
    const reset = h('button', { type: 'button', class: 'shortcut-reset', title: 'Reset to default', 'aria-label': 'Reset to default',
      html: icon('undo', 15), onclick: () => save(def) });
    const paint = () => {
      button.classList.remove('recording');
      button.replaceChildren(...keycaps(current()));
      button.setAttribute('aria-label', current());
      reset.hidden = reset.disabled = current() === def;
    };
    painters.push(paint);

    const save = async (key) => {
      app.shortcutCapture?.stop();
      const keys = app.settings.keys;
      const problem = bindingError(keys, command, key);
      if (problem) { note.textContent = problem; return; }
      const next = { ...keys };
      if (key === def) delete next[command];
      else next[command] = key;
      note.textContent = '';
      panel.disabled = true;
      try {
        app.settings.keys = (await window.api.setSettings({ keys: next })).keys;
        app.refreshShortcutLabels();
      } catch (err) {
        note.textContent = err.message.includes('study shortcut is unavailable') ? 'The study shortcut is unavailable.' : 'Could not save the shortcut.';
      } finally {
        panel.disabled = false;
        painters.forEach((p) => p());
        button.focus({ preventScroll: true });
      }
    };

    button.addEventListener('click', () => {
      app.shortcutCapture?.stop();
      note.textContent = '';
      button.classList.add('recording');
      // (the key button is not auto-translated: keys stay as they are)
      button.replaceChildren(h('span', {}, tr('Press shortcut')));
      button.setAttribute('aria-label', tr('Press shortcut'));
      const stop = () => {
        window.removeEventListener('keydown', onKey, true);
        button.removeEventListener('blur', stop);
        app.shortcutCapture = null;
        note.textContent = '';
        paint();
      };
      // A taken or unsupported combination is explained and the button keeps listening.
      const record = (key) => {
        if (key === current()) { stop(); return; }
        const owner = shortcutOwner(app.settings.keys, command, key);
        const problem = bindingError(app.settings.keys, command, key);
        if (owner) note.replaceChildren(h('span', {}, 'Already used by'), ' ', h('b', {}, commands[owner][1]));
        else if (problem) note.textContent = problem;
        else save(key);
      };
      const onKey = (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.key === 'Escape') { stop(); return; }
        if (e.repeat || e.isComposing || e.getModifierState('AltGraph') || ['Alt', 'AltGraph', 'Control', 'Meta', 'Shift'].includes(e.key)) return;
        const tablet = app.settings.tabletKeys || {};
        if (sameKey(e, tablet.undo) || sameKey(e, tablet.redo)) {
          note.textContent = 'That shortcut is already in use.';
          return;
        }
        record(shortcutBinding(e));
      };
      app.shortcutCapture = { stop, record };
      button.addEventListener('blur', stop, { once: true });
      window.addEventListener('keydown', onKey, true);
    });
    paint();
    row.el = h('tr', { dataset: { command } },
      h('td', { class: 'shortcut-name' }, h('span', { id: nameId }, label), note),
      h('td', { class: 'shortcut-keys' }, reset, button));
    return row;
  };

  for (const [title, ids] of commandGroups) {
    addGroup(title, ids.filter((command) => !CAPABILITIES[command] || app.hasCap(CAPABILITIES[command])).map(commandRow));
  }
  addGroup('Fixed shortcuts and gestures', reference
    .filter(([, label]) => app.hasCap('study') || !label.startsWith('In a study session'))
    .map(([key, label]) => ({ label, key: () => key,
      el: h('tr', {}, h('td', { class: 'shortcut-name' }, label), h('td', { class: 'shortcut-keys' }, h('kbd', { class: 'shortcut-fixed' }, key))) })));

  if (editable) {
    const none = h('p', { class: 'hint shortcut-none', role: 'status', hidden: true }, 'No matching shortcuts');
    const search = h('input', { type: 'search', placeholder: 'Search shortcuts', 'aria-label': 'Search shortcuts', spellcheck: 'false', tabindex: '0' }); // (tabindex: Enter here does not press Done)
    // The name or the keys, in English or as shown; "ctrl e" finds Ctrl+E.
    search.addEventListener('input', () => {
      const query = search.value.trim().toLowerCase();
      const keys = squash(query);
      let found = 0;
      for (const group of groups) {
        let shown = 0;
        for (const row of group.rows) {
          const hit = !query || [row.label, tr(row.label)].some((text) => text.toLowerCase().includes(query)) ||
            (!!keys && [row.key(), tr(row.key())].some((text) => squash(text).includes(keys)));
          row.el.hidden = !hit;
          if (hit) shown++;
        }
        group.el.hidden = !shown;
        found += shown;
      }
      none.hidden = !!found;
    });
    panel.append(h('div', { class: 'shortcut-search' }, h('span', { class: 'shortcut-search-ic', html: icon('search', 16) }), search),
      h('p', { class: 'hint shortcut-intro' }, 'Click a key to change it. Esc cancels.'));
    panel.append(...groups.map((group) => group.el), none);
  } else panel.append(...groups.map((group) => group.el));
  return panel;
}
