// Optional Beta controls. No terminal, callback input or URL from the renderer.
import { h, confirmDialog, toast } from './ui.js';

const login = { claude: 'claude auth login', codex: 'codex login', agy: 'agy login' };
const install = { claude: 'npm install -g @anthropic-ai/claude-code', codex: 'npm install -g @openai/codex' };
const logout = { claude: 'claude auth logout', codex: 'codex logout', agy: 'agy logout' };

function terminal(command) {
  return h('div', { class: 'provider-line' }, h('small', {}, 'Run in a terminal'), h('code', {}, command),
    h('button', { class: 'btn small', onclick: async () => {
      try { await window.api.copyText(command); toast('Copied'); } catch { toast('Copy failed', { error: true }); }
    } }, 'Copy command'));
}

export function authControls(app, engine, onBusy, refresh) {
  const box = h('div', { class: 'provider-auth' });
  const progress = h('div', { class: 'provider-progress', role: 'status' });
  const call = (action) => window.api.chatAuth(engine, action);
  let disposed = false, running = false, refocus = false, pending, timer;

  const start = async (action) => {
    if (action === 'logout' && !await confirmDialog('Sign out?',
      'This signs you out of the command-line app on this computer too. Running chats may stop.',
      { danger: true, okLabel: 'Sign out' })) return;
    if (disposed || running) return;
    running = true;
    onBusy(true);
    box.replaceChildren();
    const message = h('small', {}, action === 'login' ? 'Finish signing in in your browser.' : 'Signing out…');
    let cancelled = false;
    const cancel = h('button', { class: 'btn small', onclick: () => {
      cancelled = true;
      call('cancel').catch(() => {});
    } }, 'Cancel');
    const link = h('button', { class: 'btn small', hidden: true, onclick: async () => {
      if (!await call('open')) toast('Could not open the sign-in page.', { error: true });
    } });
    const code = h('code', { hidden: true });
    progress.replaceChildren(h('div', { class: 'spinner small' }), message, link, code, cancel);
    cancel.focus();
    const update = async (request) => {
      const result = await call(request).catch(() => ({ state: 'error' }));
      if (disposed) return;
      if (result.state === 'running') {
        if (result.host && link.hidden) { link.textContent = result.host; link.hidden = false; }
        if (result.code && code.hidden) { code.textContent = result.code; code.hidden = false; }
        timer = setTimeout(() => update('read'), 400);
        return;
      }
      running = false;
      onBusy(false);
      pending = result.state === 'done' ? action : null;
      refocus = progress.contains(document.activeElement);
      progress.replaceChildren();
      if (!['done', 'cancelled'].includes(result.state)) {
        progress.append(h('small', {}, result.state === 'timeout' ? 'Time ran out.' : 'The command failed.'),
          terminal(action === 'login' ? login[engine] : logout[engine]));
      }
      refresh(true);
    };
    try { await app.saveSettings.flush(); } catch { /* do not start a different program */
      running = false;
      onBusy(false);
      progress.replaceChildren('Could not save settings.');
      refresh(false);
      return;
    }
    if (!disposed) update(cancelled ? 'cancel' : action);
  };

  function show(state) {
    box.replaceChildren();
    if (pending && state !== (pending === 'login' ? 'ready' : 'signedOut')) {
      progress.replaceChildren(terminal(pending === 'login' ? login[engine] : logout[engine]));
    }
    pending = null;
    if (state === 'ready' || state === 'signedOut') {
      const out = state === 'ready';
      box.append(h('button', { class: 'btn small' + (out ? ' ghost' : ''), onclick: () => start(out ? 'logout' : 'login') },
        h('span', {}, out ? 'Sign out' : 'Sign in'), h('span', { class: 'provider-beta' }, 'Beta')));
    } else if (state === 'missing' && install[engine]) box.append(terminal(install[engine]));
    else if (state === 'error' && !progress.childNodes.length) box.append(terminal(login[engine]));
    // keep the keyboard where it was when its button went away
    if (refocus && document.activeElement === document.body) (box.querySelector('button') || progress.querySelector('button'))?.focus();
    refocus = false;
  }

  return { box, progress, show, dispose() {
    disposed = true;
    clearTimeout(timer);
    if (running) call('cancel').catch(() => {});
  } };
}
