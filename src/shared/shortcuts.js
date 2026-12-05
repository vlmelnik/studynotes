'use strict';

const toolBindings = {
  select: ['V', 'Select & move'],
  pen: ['P', 'Pen'],
  hl: ['H', 'Highlighter'],
  eraser: ['E', 'Eraser'],
  lasso: ['L', 'Lasso'],
  shape: ['S', 'Shapes'],
  text: ['T', 'Text'],
  laser: ['K', 'Laser pointer'],
};

const commands = {
  liveInk: ['Ctrl+Space', 'Handwriting becomes text (live)', true],
  study: ['Ctrl+E', 'Study session: start, pause, go on (also in other apps)', true],
  pdf: ['Ctrl+D', 'PDF window (read a PDF next to the notes)', true],
  ai: ['Ctrl+J', 'AI assistant'],
  ...toolBindings,
};

const fixed = new Set([
  'Space', 'Shift+Space', 'Escape', 'Enter', 'Tab', 'Shift+Tab', 'Delete', 'Backspace', 'I', 'Shift+I',
  'PageUp', 'PageDown', 'Home', 'End', 'Left', 'Right', 'Up', 'Down',
  'Ctrl+B', 'Ctrl+Alt+B', 'Ctrl+Shift+B', 'Ctrl+Alt+Shift+B', 'Ctrl+Shift+D', 'Ctrl+Alt+Shift+D',
  'Alt+S', 'Alt+F4', 'Alt+Tab', 'F10',
]);
// These editor and tab handlers also accept extra Shift/Alt modifiers.
const fixedControlKeys = new Set(['A', 'C', 'F', 'G', 'I', 'S', 'U', 'V', 'W', 'X', 'Y', 'Z', '0', 'Plus', '=', '-', 'Tab']);

function binding(keys, command) {
  return keys?.[command] || commands[command][0];
}

function bindingError(keys, command, key) {
  const valid = /^(Ctrl\+)?(Alt\+)?(Shift\+)?([A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|Space|Plus|[-=])$/;
  if (!Object.hasOwn(commands, command) || typeof key !== 'string') return 'Unsupported shortcut.';
  if (fixed.has(key) || (key.startsWith('Ctrl+') && fixedControlKeys.has(key.split('+').at(-1))) ||
      Object.keys(commands).some((other) => command !== other && binding(keys, other) === key)) return 'That shortcut is already in use.';
  if (!valid.test(key)) return 'Unsupported shortcut.';
  if (command === 'study' && !/^(Ctrl|Alt)\+/.test(key)) return 'The global shortcut needs Ctrl or Alt.';
  return null;
}

module.exports = { commands, toolBindings, binding, bindingError };
