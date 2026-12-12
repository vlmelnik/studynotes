// The dictation key (Settings → Keyboard shortcuts, Ctrl+Shift+D as it comes):
// a tap starts and finishes a dictation, holding it records while it is held.
// Where it goes: the chat composer or the text box the caret is in; with
// nothing in the way and the chat open, the chat. By default the key also
// duplicates the selection, and that stays so when objects are selected.
import { shortcutBinding, shortcutKey } from './ui.js';
import { binding } from '../shared/shortcuts.js';
import pillMod from '../shared/dictation-pill.js';
import { dictation } from './dictation.js';

const { dictateAction, createHoldTracker } = pillMod;
const DUPLICATE_KEY = 'Ctrl+Shift+D';
const MODIFIERS = ['control', 'shift', 'alt', 'meta'];

export function installDictationKeys(app) {
  const hold = createHoldTracker();
  let pressed = null; // the key of the press in progress
  let starting = false;
  let stopWhenStarted = false;

  // where a press goes: { action, button } – button is the mic that starts it
  const decide = (e) => {
    const ed = app.active;
    if (!ed || ed.isBoard || ed.readOnly) return { action: 'none' };
    const panel = ed.aiPanel;
    const t = e.target;
    const chatVisible = !!(panel.el && panel.isChat && panel.chatView === 'chat' && panel.micBtn && panel.input?.isConnected);
    const inChat = chatVisible && t === panel.input;
    const inBox = !!t?.closest?.('.textbox[contenteditable="true"]');
    const typing = t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
    if (typing && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) return;
    if (typing && !inChat && !inBox) return { action: 'none' }; // some other field: not ours
    const action = dictateAction({
      target: inChat ? 'chat' : inBox ? 'note' : null,
      chatVisible, selected: !!ed.tools.sel,
      duplicateKey: binding(app.settings.keys, 'dictate') === DUPLICATE_KEY,
    });
    const button = action === 'chat' ? panel.micBtn : action === 'note' ? ed.micBtn : null;
    return button && !button.disabled ? { action, button } : { action: 'none' };
  };

  const finish = () => { if (starting) stopWhenStarted = true; else dictation.stop(); };
  const run = async (button) => {
    starting = true;
    stopWhenStarted = false;
    try { await button.toggle(); } finally { starting = false; }
    if (stopWhenStarted) { stopWhenStarted = false; dictation.stop(); }
  };

  window.addEventListener('keydown', (e) => {
    if (document.querySelector('.modal-backdrop') || shortcutBinding(e) !== binding(app.settings.keys, 'dictate')) return;
    if (e.isComposing || app.shortcutCapture) return;
    if (e.repeat) {
      if (hold.down) { e.preventDefault(); e.stopPropagation(); }
      return;
    }
    let { action, button } = decide(e);
    if (dictation.session && action !== 'none') action = 'toggle'; // a running dictation is ended from wherever the key is pressed
    if (action === 'none' || action === 'duplicate') return;
    e.preventDefault();
    e.stopPropagation();
    pressed = shortcutKey(e);
    const what = hold.press(performance.now(), starting || dictation.on);
    if (what === 'stop') finish();
    else if (what === 'start' && button) run(button);
    else if (what === 'start') hold.blur(); // (nothing to start: forget the press)
  }, true);

  window.addEventListener('keyup', (e) => {
    if (!hold.down) return;
    const k = shortcutKey(e);
    if (k !== pressed && !MODIFIERS.includes(k)) return;
    e.preventDefault();
    if (hold.release(performance.now()) === 'stop') finish();
  }, true);

  // the window lost the focus while the key was down: the key-up will never arrive
  window.addEventListener('blur', () => { if (hold.blur() === 'stop') finish(); });
}
