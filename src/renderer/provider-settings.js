import { h, dropdown } from './ui.js';
import { icon } from './icons.js';
import { providerIcon } from './provider-icons.js';
import { authControls } from './provider-auth.js';
import { ASSISTANTS } from './ai-panel.js';
import { providerOn } from '../shared/chat-models.js';

const states = {
  ready: 'Ready', missing: 'Not installed', signedOut: 'Not signed in', error: 'Error',
  off: 'Off', checking: 'Checking…', idle: 'Not checked',
};
const labels = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', local: 'Local model' };
const literal = (text) => h('span', { class: 'no-i18n' }, text);

function card(engine, sw, on, change, refresh) {
  const local = engine === 'local';
  const label = labels[engine];
  const toggle = sw(on, change, label);
  const check = h('button', { class: 'icon-btn', title: 'Refresh', 'aria-label': 'Refresh ' + label,
    html: icon('rotateR', 17), onclick: () => refresh(true) });
  const state = h('small', { class: 'provider-state', role: 'status' });
  const info = h('small', { class: 'provider-info no-i18n' });
  const models = h('div', { class: 'provider-models' });
  const details = h('details', {}, h('summary', { tabindex: 0 }, 'Details'));
  const actions = h('div', { class: 'provider-line provider-actions' }, details);
  const el = h('section', { class: 'provider-card', dataset: { provider: engine }, 'aria-label': label },
    h('div', { class: 'provider-line provider-head' },
      h('span', { class: 'provider-logo', html: local ? icon('plug', 19) : providerIcon(engine, 20) }),
      h('b', {}, local ? label : literal(label)), state, check, toggle),
    info, models, actions);
  let refocus = false;
  function display(status, hint, meta = [], list = []) {
    refocus ||= document.activeElement === check;
    state.textContent = states[status];
    el.dataset.state = status;
    info.textContent = meta.filter(Boolean).join(' · ');
    models.replaceChildren(...list.map((name) => literal(name)));
    if (hint) models.append(h('small', { class: 'provider-hint' }, hint));
    check.disabled = status === 'checking' || status === 'off';
    if (check.disabled) return;
    if (refocus && document.activeElement === document.body) check.focus();
    refocus = false;
  }
  return { el, details, check, toggle: toggle.querySelector('input'), actions, display };
}

function cliCard(app, engine, sw, changed) {
  const ai = app.settings.ai;
  const { key } = ASSISTANTS[engine];
  const label = labels[engine];
  const modelKey = key + 'Model', pathKey = key + 'Path';
  const on = () => providerOn(ai, engine);
  let generation = 0;
  const c = card(engine, sw, on(), (enabled) => {
    ai.providerOff = { ...ai.providerOff, [engine]: !enabled };
    changed(engine);
    refresh(true);
  }, () => { auth.progress.replaceChildren(); refresh(true); });
  const path = h('input', { class: 'input ai-base', type: 'text', value: ai[pathKey] || '',
    placeholder: 'found automatically', 'aria-label': label + ' path', onchange: () => {
      auth.progress.replaceChildren();
      ai[pathKey] = path.value.trim();
      changed(engine);
      refresh(true);
    } });
  const saveModel = (model) => {
    ai[modelKey] = model;
    if (custom) custom.value = model;
    ai[key + 'Effort'] = '';
    app.saveSettings();
    for (const { editor } of app.editors) editor.aiPanel.drawPicker();
  };
  const chooser = dropdown(label + ' model', [], '', saveModel, { literal: Boolean });
  const custom = engine === 'codex' ? h('input', { type: 'text', class: 'input ai-base', 'aria-label': 'Custom model ID',
    placeholder: 'Codex default', value: ai[modelKey] || '', onchange: () => {
      saveModel(custom.value.trim());
      setModels();
    } }) : null;
  let models = [];
  function setModels() {
    const saved = ai[modelKey] || '';
    const options = models.map((m) => [m.id, m.name]);
    if (saved && !models.some((m) => m.id === saved)) options.push([saved, saved]);
    chooser.setOptions([['', 'Default'], ...options], saved);
    if (custom) custom.value = saved;
  }
  const location = h('small', { class: 'provider-path no-i18n' });
  c.details.append(h('div', { class: 'ai-way-body' },
    h('div', { class: 'provider-line' }, h('span', {}, 'Path (optional)'), path), location,
    h('div', { class: 'provider-line' }, h('span', {}, 'Model'), chooser),
    custom && h('div', { class: 'provider-line' }, h('span', {}, 'Custom model ID'), custom),
    h('small', { class: 'hint wrap ai-note' }, ASSISTANTS[engine].sends)));
  const auth = authControls(app, engine, (busy) => {
    path.disabled = c.toggle.disabled = c.check.disabled = busy;
  }, refresh);
  c.actions.prepend(auth.box);
  c.el.append(auth.progress);

  async function refresh(force) {
    const id = ++generation;
    if (force) {
      app.detectAssistants().then(() => { if (id === generation) changed(); });
      for (const { editor } of app.editors) if (editor.aiPanel.catalogs) delete editor.aiPanel.catalogs[engine];
    }
    auth.box.replaceChildren();
    location.textContent = '';
    if (!on()) {
      c.details.open = false;
      c.details.hidden = true;
      c.display('off');
      auth.progress.replaceChildren();
      return;
    }
    c.details.hidden = false;
    c.display('checking');
    const bin = ai[pathKey] || '';
    const r = await window.api.chatInfo(bin, engine).catch(() => ({ state: 'error' }));
    if (id !== generation) return;
    const state = r.state || (r.found ? 'ready' : 'missing');
    const catalog = state === 'ready' ? await window.api.chatModels(engine, bin, force).catch(() => null) : null;
    if (id !== generation) return;
    models = catalog?.models || [];
    setModels();
    location.textContent = r.path || '';
    for (const { editor } of app.editors) {
      const panel = editor.aiPanel;
      (panel.catalogs ||= {})[engine] = catalog;
      if (panel.engine === engine) panel.drawPicker();
    }
    const hint = state === 'missing' ? 'Install the CLI or enter its path in Details.'
      : state === 'error' ? 'Check the program path and refresh.'
        : state === 'ready' && !models.length ? 'No models found. Refresh to try again.' : '';
    c.display(state, hint, [r.version && 'v' + r.version, r.account, r.plan], models.map((m) => m.name));
    auth.show(state);
  }
  setModels();
  refresh(false);
  return { el: c.el, dispose() { generation++; auth.dispose(); } };
}

export function providerCards(app, sw, changed, local) {
  const cards = Object.keys(ASSISTANTS).map((id) => cliCard(app, id, sw, changed));
  const server = card('local', sw, local.active(), (on) => local.select(on), local.refresh);
  server.details.append(local.body);
  return {
    elements: [...cards.map((c) => c.el), server.el],
    server,
    dispose: () => cards.forEach((c) => c.dispose()),
  };
}
