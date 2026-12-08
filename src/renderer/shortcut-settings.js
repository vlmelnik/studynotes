import { h, shortcutBinding, sameKey } from './ui.js';
import { commands, binding, bindingError } from '../shared/shortcuts.js';
import { t as tr } from './i18n.js';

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

export function shortcutTable(app, editable = false) {
  const status = h('div', { class: 'hint shortcut-status', role: 'status' });
  const table = h('table', { class: 'shortcuts' });
  const panel = h('fieldset', { class: 'shortcut-settings' }, editable ? status : null, table);
  const save = async (command, key) => {
    const keys = app.settings.keys;
    const problem = bindingError(keys, command, key);
    if (problem) { status.textContent = problem; return; }
    const next = { ...keys };
    if (key === commands[command][0]) delete next[command];
    else next[command] = key;
    app.shortcutCapture?.stop();
    panel.disabled = true;
    try {
      app.settings.keys = (await window.api.setSettings({ keys: next })).keys;
      app.refreshShortcutLabels();
      refresh();
    } catch (err) {
      status.textContent = err.message.includes('study shortcut is unavailable') ? 'The study shortcut is unavailable.' : 'Could not save the shortcut.';
    } finally { panel.disabled = false; }
  };
  const refresh = () => {
    table.replaceChildren(...Object.entries(commands)
      .filter(([command]) => { const cap = { liveInk: 'inkToText', pdf: 'reader', study: 'study' }[command]; return !cap || app.hasCap(cap); })
      .map(([command, [def, label, special]]) => {
      const current = binding(app.settings.keys, command);
      const name = h('td', {}, label, special ? h('span', { class: 'shortcut-badge' }, 'StudyNotes') : null);
      if (!editable) return h('tr', {}, name, h('td', {}, h('kbd', { class: 'no-i18n' }, current)));
      const button = h('button', { type: 'button', class: 'btn small shortcut-key no-i18n' }, current);
      button.addEventListener('click', () => {
        app.shortcutCapture?.stop();
        status.textContent = '';
        button.textContent = tr('Press a key combination…'); // (the key button is not auto-translated: keys stay as they are)
        const stop = () => {
          window.removeEventListener('keydown', onKey, true);
          button.removeEventListener('blur', stop);
          app.shortcutCapture = null;
          button.textContent = current;
          status.textContent = '';
        };
        const record = (key) => {
          if (key === current) { stop(); return; }
          save(command, key);
        };
        const onKey = (e) => {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (e.key === 'Escape') { stop(); return; }
          if (e.repeat || e.isComposing || e.getModifierState('AltGraph') || ['Alt', 'AltGraph', 'Control', 'Meta', 'Shift'].includes(e.key)) return;
          const tablet = app.settings.tabletKeys || {};
          if (sameKey(e, tablet.undo) || sameKey(e, tablet.redo)) {
            status.textContent = 'That shortcut is already in use.';
            return;
          }
          record(shortcutBinding(e));
        };
        app.shortcutCapture = { stop, record };
        button.addEventListener('blur', stop, { once: true });
        window.addEventListener('keydown', onKey, true);
      });
      return h('tr', {}, name, h('td', {}, button),
        h('td', {}, h('button', { type: 'button', class: 'btn small', disabled: current === def, onclick: () => save(command, def) }, 'Reset to default')));
    }), ...reference.filter(([, label]) => app.hasCap('study') || !label.startsWith('In a study session')).map(([key, label]) => h('tr', {}, h('td', {}, label), h('td', {}, h('kbd', { class: 'no-i18n' }, key)), editable ? h('td') : null)));
  };
  refresh();
  return panel;
}
