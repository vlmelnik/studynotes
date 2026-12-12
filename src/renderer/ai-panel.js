// The AI panel (1.9, docs/ROADMAP-1.9.md): ask about the notebook, a page or
// the selected text boxes, or let the AI change them. Shows before sending
// what goes out; the AI answers with an edit plan (src/shared/ai-plan.js)
// that is checked and previewed, and applied as one undo step.
import { choiceMenu, closeMenu, h, showMenu, toast } from './ui.js';
import { icon } from './icons.js';
import { t as tr } from './i18n.js';
import { buildContext, buildRequest, estimateTokens } from '../shared/ai-context.js';
import { checkPlan, applyPlan, describePlan, parsePlan } from '../shared/ai-plan.js';
import { uid } from './tools.js';
import { escHtml } from '../shared/util.js';
import { notesStyleEditor } from './notes-style.js';
import { speechSettings, transcribe, transcriptionJob } from './speech.js';
import { micButton, dictation } from './dictation.js';
import { providerIcon } from './provider-icons.js';
import pillMod from '../shared/dictation-pill.js';
import { chatSelection, effortLabel, providerOn } from '../shared/chat-models.js';

// the assistants the chat can run, and what goes where with each of them
export const ASSISTANTS = {
  claude: { key: 'cc', name: 'Claude', title: 'Claude Code', use: 'Use Claude Code',
    sends: 'Your messages, attached files and the notes Claude reads are sent to Anthropic through your Claude Code, on your Claude plan. Anthropic allows a subscription only in its own apps; whether starting Claude Code from another app is covered is not settled – you decide. Claude can only use the StudyNotes tools here.' },
  codex: { key: 'cx', name: 'ChatGPT', title: 'ChatGPT (Codex)', use: 'Use ChatGPT',
    sends: 'Your messages, attached files and the notes ChatGPT reads are sent to OpenAI through your Codex, on your ChatGPT plan. Codex runs read-only and is told to use only the StudyNotes tools, but it cannot be fully cut off from reading files on this computer.' },
  agy: { key: 'ag', name: 'Gemini', title: 'Gemini (Antigravity)', use: 'Use Gemini',
    sends: 'Your messages, attached files and the notes Gemini reads are sent to Google through your Antigravity, on your Google plan. Commands and changes to files are refused, but Antigravity lets Gemini read files on this computer and search the web without asking – it cannot be cut off from that.' },
};

const newChat = () => ({ id: 'ch' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), title: '', sessionId: null, messages: [] });

function copyPlain(text) {
  return (window.api && window.api.copyText
    ? window.api.copyText(text)
    : Promise.reject()).catch(() => navigator.clipboard?.writeText(text).catch(() => {}));
}

function messageText(m) {
  if (m.role === 'user') return String(m.text || '').trim();
  const parts = (m.parts || []).filter((p) => !p.tool && p.text).map((p) => p.text);
  if (m.error) parts.push(m.error);
  return parts.join('\n\n').trim();
}

// saved without the screen elements and the "working" state
function saveChat(chat) {
  const messages = chat.messages.map(({ el, pending, ...m }) => m);
  window.api.chatSave({ id: chat.id, title: chat.title, notebook: chat.notebook, sessionId: chat.sessionId, engine: chat.engine, messages }).catch((err) => console.warn('chat not saved', err));
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// a picture Claude cannot take as it is (too big, or not PNG/JPEG/GIF/WebP) → a JPEG of at most 2000 px
async function shrinkImage(bytes, mime) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
  const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
  const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/jpeg' };
}

// Claude's answers: a little Markdown (bold, italic, code, headings, lists) without raw HTML
export function mdHtml(text) {
  const inline = (s) => escHtml(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)/g, '$1<i>$2</i>');
  const out = [];
  let list = null;
  for (const line of String(text || '').split('\n')) {
    const li = /^\s*(?:[-*•]|(\d+)\.)\s+(.*)$/.exec(line);
    if (li) {
      const tag = li[1] ? 'ol' : 'ul';
      if (!list || list.tag !== tag) { if (list) out.push(`</${list.tag}>`); list = { tag }; out.push(`<${tag}>`); }
      out.push(`<li>${inline(li[2])}</li>`);
      continue;
    }
    if (list) { out.push(`</${list.tag}>`); list = null; }
    const hd = /^#{1,4}\s+(.*)$/.exec(line);
    if (hd) out.push(`<p class="md-h">${inline(hd[1])}</p>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push(`</${list.tag}>`);
  return out.join('');
}

// chat events from the main process, by message id (one listener for all editors)
const chatHandlers = new Map();
if (window.api && window.api.onChatEvent) window.api.onChatEvent((id, ev) => { const f = chatHandlers.get(id); if (f) f(ev); });

const ACTIONS = [
  { label: 'Summarise', mode: 'edit', prompt: 'Summarise this in short points. Put the summary on a new page right after the last page shown, titled "Summary". Keep formulas.' },
  { label: 'Explain', mode: 'ask', prompt: 'Explain this simply, step by step, as for an exam. Answer only, change nothing.' },
  { label: 'Glossary', mode: 'edit', prompt: 'List the key terms with a one-line definition each. Put them on a new page right after the last page shown, titled "Glossary".' },
  { label: 'Underline key terms', mode: 'edit', prompt: 'Underline the key terms in the text boxes (only "underline" changes, nothing else).' },
  { label: 'Exam questions', mode: 'edit', prompt: 'Write 5 to 10 exam questions with short answers about this. Put them on a new page right after the last page shown, titled "Questions".' },
];

export class AiPanel {
  constructor(editor) {
    this.editor = editor;
    this.el = null;
    this.busy = false;
  }

  get settings() { return this.editor.app.settings; }
  get cfg() { return this.settings.ai || {}; }

  toggle() { if (this.el) this.close(); else this.open(); }

  close() { if (this.dictating) dictation.stop({ discard: true }); if (this.el) { this.el.remove(); this.el = null; this.editor.el.classList.remove('ai-open'); this.editor.viewer.scheduleUpdate(); } }

  // Claude Code (the user's subscription) needs no provider or model here
  ready() {
    if (!this.editor.app.hasPro() || !this.cfg.enabled) return false;
    if (this.isChat) return providerOn(this.cfg, this.engine);
    return this.cfg.via !== 'none' && !!(this.cfg.provider && this.cfg.model);
  }

  get isChat() { return this.cfg.via === 'claudecode'; }

  /** Which program the chat runs: Claude Code (default), ChatGPT's Codex or Gemini's Antigravity. */
  get engine() { return this.cfg.engine === 'codex' || this.cfg.engine === 'agy' ? this.cfg.engine : 'claude'; }

  get engineName() { return ASSISTANTS[this.engine].name; }

  // the assistants whose data note the user has seen and accepted (setting one
  // up in Settings, where the note stands, counts as that)
  confirmed() {
    return this.cfg.chatOk || (this.cfg.enabled && this.cfg.via === 'claudecode' ? [this.engine] : []);
  }

  useAssistant(engine) {
    this.sendLatch?.cancel();
    const cfg = this.settings.ai ||= {};
    const ok = [...new Set([...this.confirmed(), engine])];
    Object.assign(cfg, { enabled: true, buttonOff: false, via: 'claudecode', engine, chatOk: ok });
    this.editor.app.saveSettings();
    for (const { editor } of this.editor.app.editors) editor.fitToolbarButtons();
  }

  open() {
    const ed = this.editor;
    this.close();
    if (!ed.app.hasPro()) { ed.app.showSettings('ai'); return; }
    const sel = ed.tools.sel && ed.tools.sel.textIds && ed.tools.sel.textIds.size ? { page: ed.tools.sel.index + 1, ids: [...ed.tools.sel.textIds] } : null;
    this.scope = sel ? 'selection' : 'page';
    this.selection = sel;
    const body = h('div', { class: 'ai-body' });
    // a panel on the right like search: the page gets narrower, nothing is covered
    this.el = h('aside', { class: 'ai-panel', role: 'complementary', 'aria-label': tr('AI assistant') },
      h('div', { class: 'ai-head' }, h('span', { class: 'ai-head-ic', html: icon('ai', 18) }), h('b', { class: 'ai-title' }, 'AI assistant'),
        h('small', { class: 'ai-model no-i18n' }, !this.ready() ? '' : this.isChat ? ASSISTANTS[this.engine].title : `${this.cfg.provider} · ${this.cfg.model}`),
        ...(this.isChat && this.ready() ? this.chatHeadButtons() : []),
        h('button', { class: 'icon-btn', title: 'Close', html: icon('close', 16), onclick: () => this.close() })),
      body);
    // drag the left edge to make the panel wider or narrower (remembered)
    const W = (v) => Math.max(280, Math.min(Math.round(v), Math.max(320, ed.body.clientWidth - 360)));
    this.el.style.width = W(this.settings.aiPanelWidth || 360) + 'px';
    const grip = h('div', { class: 'ai-resize', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': tr('Resize the AI panel'), title: tr('Drag to resize') });
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const x0 = e.clientX, w0 = this.el.offsetWidth;
      const move = (ev) => { this.el.style.width = W(w0 + x0 - ev.clientX) + 'px'; ed.viewer.scheduleUpdate(); };
      const up = () => {
        grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up);
        this.settings.aiPanelWidth = this.el.offsetWidth; ed.app.saveSettings(); ed.viewer.scheduleUpdate();
      };
      grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up);
    });
    this.el.prepend(grip);
    if (ed.el.classList.contains('searching')) ed.searchPanel.close?.();
    ed.body.append(this.el);
    ed.el.classList.add('ai-open');
    ed.viewer.scheduleUpdate();
    if (!this.ready()) {
      const claude = !!ed.app.settings.mcp && (this.cfg.via === 'claude');
      body.append(h('div', { class: 'ai-empty' },
        h('span', { class: 'ai-empty-ic', html: icon('ai', 34) }),
        h('b', {}, claude ? 'You use the Claude app' : 'Set up the AI assistant'),
        h('p', {}, claude
          ? 'Ask Claude in the Claude app – it can read this notebook and change it. For this panel, add an API key or a local model.'
          : 'Choose how to connect: the Claude app with your subscription, an API key (Anthropic, OpenAI, Gemini) or a model on this computer.'),
        h('button', { class: 'btn primary', onclick: () => { this.close(); ed.app.showSettings('ai'); } }, 'Open AI settings')));
      this.offerAssistants(body);
      return;
    }
    if (this.isChat) { this.openChat(body); return; }
    const chip = (key, label, enabled = true) => h('button', { class: `btn small ai-chip${this.scope === key ? ' active' : ''}`, disabled: !enabled, onclick: (e) => {
      this.scope = key;
      for (const b of e.currentTarget.parentNode.children) b.classList.toggle('active', b === e.currentTarget);
      this.updateInfo();
    } }, label);
    this.prompt = h('textarea', { class: 'ai-prompt', rows: 3, placeholder: tr('Ask or tell the AI what to do…'), oninput: () => this.updateInfo(),
      onkeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); this.send('edit'); } } });
    this.allowRemove = h('input', { type: 'checkbox' });
    this.info = h('small', { class: 'hint ai-info' });
    this.result = h('div', { class: 'ai-result' });
    body.append(
      h('div', { class: 'ai-scope' }, chip('selection', 'Selection', !!sel), chip('page', 'This page'), chip('notebook', 'Notebook')),
      h('div', { class: 'ai-actions' }, ...ACTIONS.map((a) => h('button', { class: 'btn small', onclick: () => this.send(a.mode, a.prompt) }, a.label))),
      this.prompt,
      h('label', { class: 'ai-check' }, this.allowRemove, h('span', {}, 'Allow removing text')),
      h('div', { class: 'ai-send' }, this.info, h('button', { class: 'btn primary', onclick: () => this.send('edit') }, 'Send')),
      this.result);
    this.updateInfo();
    this.prompt.focus();
  }

  // the assistants installed here can be used at once, without Settings
  async offerAssistants(body) {
    const found = await this.editor.app.detectAssistants();
    const engines = Object.keys(ASSISTANTS).filter((e) => found[e] && providerOn(this.cfg, e));
    if (!engines.length || !body.isConnected) return;
    body.replaceChildren(h('div', { class: 'ai-empty ai-offer' },
      h('b', {}, 'Chat with your assistant'),
      ...engines.map((e) => h('div', { class: 'ai-use' },
        h('button', { class: 'btn primary', dataset: { engine: e }, onclick: () => { this.useAssistant(e); this.open(); } },
          h('span', { class: 'ai-use-ic', html: providerIcon(e, 16) }), h('span', {}, ASSISTANTS[e].use)),
        h('small', { class: 'hint wrap' }, ASSISTANTS[e].sends))),
      h('button', { class: 'btn ghost small', onclick: () => { this.close(); this.editor.app.showSettings('ai'); } }, 'Open AI settings')));
  }

  // ---------- chat with Claude Code (the user's subscription) ----------
  openChat(body) {
    const ed = this.editor;
    this.chatBody = body;
    body.classList.add('chat-body');
    this.chat ||= newChat();
    this.files ||= [];
    // drop files anywhere on the panel
    this.el.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); this.el.classList.add('drop'); } });
    this.el.addEventListener('dragleave', (e) => { if (e.target === this.el) this.el.classList.remove('drop'); });
    this.el.addEventListener('drop', (e) => { this.el.classList.remove('drop'); if (e.dataTransfer && e.dataTransfer.files.length) { e.preventDefault(); this.addFiles(e.dataTransfer.files); } });
    if (!ed.app.settings.mcp) ed.app.mcp.setEnabled(true).catch((err) => toast(String(err.message || err), { error: true }));
    this.showChatView(this.chatView || 'chat');
  }

  // the header buttons of the chat: history, settings, new chat
  chatHeadButtons() {
    const b = (ic, title, view) => h('button', { class: `icon-btn${this.chatView === view ? ' active' : ''}`, title, 'aria-label': title, html: icon(ic, 16), onclick: () => this.showChatView(this.chatView === view ? 'chat' : view) });
    return [b('history', 'Chat history', 'history'), b('settings', 'Chat settings', 'settings'),
      h('button', { class: 'icon-btn', title: 'New chat', 'aria-label': 'New chat', html: icon('plus', 16), onclick: () => { this.stopChat(); this.chat = newChat(); this.files = []; this.chatView = 'chat'; this.open(); } })];
  }

  showChatView(view) {
    if (this.dictating) dictation.stop({ discard: true });
    this.chatView = view;
    const body = this.chatBody;
    if (!body) return;
    for (const btn of this.el.querySelectorAll('.ai-head .icon-btn[aria-label]')) {
      const v = { 'Chat history': 'history', 'Chat settings': 'settings' }[btn.getAttribute('aria-label')];
      if (v) btn.classList.toggle('active', v === view);
    }
    body.replaceChildren();
    if (view === 'history') this.historyView(body);
    else if (view === 'settings') this.settingsView(body);
    else this.chatMain(body);
  }

  chatMain(body) {
    this.msgs = h('div', { class: 'chat-msgs', role: 'log', 'aria-live': 'polite' });
    this.msgs.addEventListener('contextmenu', (e) => {
      const sel = window.getSelection && window.getSelection();
      const text = sel && !sel.isCollapsed ? sel.toString() : '';
      const nodeEl = (n) => (n && (n.nodeType === 1 ? n : n.parentElement));
      if (!text || (!this.msgs.contains(nodeEl(sel.anchorNode)) && !this.msgs.contains(nodeEl(sel.focusNode)))) return;
      e.preventDefault();
      showMenu([{
        label: 'Copy',
        icon: 'copy',
        shortcut: 'Ctrl+C',
        onClick: () => { copyPlain(text); toast(tr('Copied'), { timeout: 900 }); },
      }], e.clientX, e.clientY);
    });
    for (const m of this.chat.messages) this.msgs.append(this.bubble(m));
    if (!this.chat.messages.length) this.msgs.append(this.hello());
    this.input = h('textarea', {
      class: 'chat-input',
      rows: 2,
      placeholder: tr(`Message ${this.engineName}…`),
      'aria-label': tr('Message Claude'),
      oninput: () => { this.sendLatch.cancel(); this.syncComposer(); },
      onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.sendChat(); } },
      onpaste: (e) => {
        const f = e.clipboardData && e.clipboardData.files;
        if (f && f.length) { e.preventDefault(); this.addFiles(f); return; }
        const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
        if (!text) this.pasteClipboardFiles();
      },
    });
    const picker = h('input', { type: 'file', multiple: true, hidden: true, accept: 'image/*,audio/*,.pdf,.txt,.md,.csv,.json,.tex,.m4a,.mp3,.wav,.ogg,.webm,.opus', onchange: (e) => { this.addFiles(e.target.files); e.target.value = ''; } });
    this.fileChips = h('div', { class: 'chat-files' });
    this.sendBtn = h('button', { type: 'button', class: 'chat-send', onclick: () => (this.running ? this.stopChat() : this.sendChat()) });
    const attach = h('button', { type: 'button', class: 'icon-btn chat-attach', title: 'Attach files', 'aria-label': 'Attach files', html: icon('plus', 18), onclick: () => picker.click() });
    // the words still being spoken: a line of their own, never part of the message
    this.liveLine = h('div', { class: 'chat-live', 'aria-hidden': 'true', hidden: true });
    // while it records, the bottom row is the recording pill (and Send); Send finishes the
    // recording first, puts the text in the box and then sends, once
    this.sendLatch = pillMod.createSendLatch();
    const mic = this.micBtn = micButton(this.editor.app, { className: 'icon-btn chat-mic', shortcut: true, target: () => ({
      owner: this,
      watch: composer,
      provisional: (text) => { this.liveLine.textContent = text; this.liveLine.hidden = !text; },
      insert: (text) => {
        const v = this.input.value;
        if (this.queuedSend?.draft !== v) this.sendLatch.cancel();
        this.input.value = v + (v && !/\s$/.test(v) ? ' ' : '') + text;
        this.syncComposer();
        this.input.scrollTop = this.input.scrollHeight;
      },
      mountPill: (el) => {
        this.sendBtn.before(el);
        composer.classList.add('dictating');
        this.updateSendBtn();
        return () => { composer.classList.remove('dictating'); this.updateSendBtn(); };
      },
      onEnd: ({ discarded, text }) => {
        const queued = this.queuedSend;
        this.queuedSend = null;
        const { model, effort } = this.choice(this.engine);
        if (discarded || !queued || !composer.isConnected || this.editor.app.active !== this.editor ||
            this.chatView !== 'chat' || queued.chat !== this.chat || queued.engine !== this.engine ||
            queued.model !== model || queued.effort !== effort || (!text && queued.draft !== this.input.value)) {
          this.sendLatch.cancel();
          return;
        }
        if (this.sendLatch.settle(!!this.input.value.trim())) this.sendChat();
      },
    }) });
    this.pickerBtn = h('button', { type: 'button', class: 'chat-model', title: tr('Assistant, model and effort'), 'aria-label': tr('Assistant, model and effort'), 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      onclick: () => { if (this.menu?.isConnected) closeMenu(); else this.openPicker(); } });
    this.consentBox = h('div', { class: 'chat-consent', hidden: true });
    const row = h('div', { class: 'chat-composer-row' }, attach, mic, this.pickerBtn, this.sendBtn);
    const composer = h('div', { class: 'chat-composer' }, picker, this.consentBox, this.fileChips, this.liveLine, this.input, row);
    composer.addEventListener('click', (e) => {
      if (!e.target.closest('button, input, textarea, .chat-file')) this.input.focus();
    });
    body.append(this.msgs, composer);
    let lastW = 0;
    this.composerResize?.disconnect();
    this.composerResize = new ResizeObserver(() => {
      if (composer.clientWidth !== lastW) { lastW = composer.clientWidth; this.syncComposer(); }
    });
    this.composerResize.observe(composer);
    this.drawFiles();
    this.syncComposer();
    this.drawPicker();
    this.loadModels(this.engine);
    this.editor.app.detectAssistants();
    this.msgs.scrollTop = this.msgs.scrollHeight;
    this.input.focus();
  }

  hello() {
    const claude = this.engine === 'claude';
    return h('div', { class: 'chat-hello' }, h('span', { html: icon('ai', 28) }),
      h('p', {}, claude
        ? 'Ask Claude about this notebook or tell it what to do: "Summarise page 3 on a new page", "Make a glossary of the terms", "Underline the key terms on this page".'
        : 'Ask about this notebook or tell the AI what to do: "Summarise page 3 on a new page", "Make a glossary of the terms", "Underline the key terms on this page".'),
      h('small', { class: 'hint wrap' }, claude
        ? 'Runs your Claude Code with your Claude plan. Claude reads and changes notes only through StudyNotes; Ctrl+Z undoes every change.'
        : ASSISTANTS[this.engine].sends),
      h('small', { class: 'hint wrap' }, 'Attach pictures, PDFs, text files or recordings with +, by dragging them here or with Ctrl+V.'));
  }

  // ---------- the model picker: assistant, model, effort ----------
  /** The saved choice of an assistant ('' = what its CLI does by default). */
  choice(engine) {
    const k = ASSISTANTS[engine].key;
    return { model: this.cfg[k + 'Model'] || '', effort: this.cfg[k + 'Effort'] || '' };
  }

  save(engine, model, effort) {
    this.sendLatch.cancel();
    const k = ASSISTANTS[engine].key;
    Object.assign(this.settings.ai, { [k + 'Model']: model, [k + 'Effort']: effort });
    this.editor.app.saveSettings();
    this.drawPicker();
  }

  // the models the installed CLI reports (the main process asks it and keeps the answer)
  async loadModels(engine) {
    this.catalogs ||= {};
    const path = this.cfg[ASSISTANTS[engine].key + 'Path'] || '';
    const list = await window.api.chatModels(engine, path).catch(() => null);
    if (path !== (this.cfg[ASSISTANTS[engine].key + 'Path'] || '')) return null;
    this.catalogs[engine] = list;
    this.drawPicker();
    return list;
  }

  drawPicker() {
    const btn = this.pickerBtn;
    if (!btn) return;
    const engine = this.engine;
    const { model, effort } = this.choice(engine);
    const sel = chatSelection(this.catalogs?.[engine], model, effort);
    btn.disabled = !!this.running;
    btn.replaceChildren(
      h('span', { class: 'chat-model-ic', html: providerIcon(engine, 15) }),
      h('b', { class: 'chat-model-name no-i18n' }, sel.name === 'Default' ? this.engineName : sel.name),
      h('span', { class: 'chat-model-effort' }, effortLabel(sel.effort)),
      h('span', { class: 'chat-model-chev', html: icon('chevronDown', 13) }));
  }

  openPicker(all = false) {
    const engine = this.engine;
    const found = this.editor.app.assistants || {};
    const known = !!(this.catalogs && engine in this.catalogs);
    const cat = this.catalogs?.[engine];
    const { model, effort } = this.choice(engine);
    const sel = chatSelection(cat, model, effort);
    const standard = chatSelection(cat, model, '').effort;
    const items = [{ header: tr('Assistant') }];
    for (const e of Object.keys(ASSISTANTS)) {
      if (!providerOn(this.cfg, e) || (e !== engine && !found[e])) continue;
      items.push({ value: e, label: ASSISTANTS[e].title, literal: true, iconHtml: providerIcon(e, 16), checked: e === engine, onClick: () => this.pickAssistant(e) });
    }
    items.push('sep', { header: tr('Model') });
    if (!known) items.push({ label: tr('Loading models…'), disabled: true });
    const models = cat?.models || [];
    // "Default" only when the CLI's own default is none of the listed models
    if (known && !models.some((m) => m.id === cat?.model)) {
      items.push({ value: '', label: tr('Default'), checked: !model, onClick: () => this.save(engine, '', '') });
    }
    for (const m of models) {
      if (m.more && !all && m.id !== sel.id && m.id !== cat.model) continue;
      items.push({ value: m.id, label: m.name, literal: true, checked: m.id === sel.id, shortcut: m.id === cat.model ? tr('Default') : '',
        onClick: () => this.save(engine, m.id === cat.model ? '' : m.id, m.efforts.includes(effort) ? effort : '') });
    }
    if (!all && models.some((m) => m.more && m.id !== sel.id && m.id !== cat.model)) {
      items.push({ label: tr('More models…'), accent: true, onClick: () => setTimeout(() => this.openPicker(true)) });
    }
    if (sel.efforts.length) {
      items.push('sep', { header: tr('Effort') });
      for (const e of sel.efforts) {
        items.push({ value: e, label: effortLabel(e), checked: e === sel.effort, shortcut: e === standard ? tr('Default') : '',
          onClick: () => this.save(engine, model, e === standard ? '' : e) });
      }
    }
    this.menu = choiceMenu(this.pickerBtn, items);
    this.menu.classList.add('chat-model-menu');
    // the list may still be on its way: show it when it is here
    if (!known) this.loadModels(engine).then(() => { if (this.menu?.isConnected && this.engine === engine) { closeMenu(); this.openPicker(all); } });
  }

  // another assistant: its data note first, once, right here
  pickAssistant(engine) {
    if (engine === this.engine) return;
    const box = this.consentBox;
    const done = () => { box.hidden = true; box.replaceChildren(); };
    const go = () => {
      done();
      this.useAssistant(engine);
      this.input.placeholder = tr(`Message ${this.engineName}…`);
      const head = this.el.querySelector('.ai-model');
      if (head) head.textContent = ASSISTANTS[engine].title;
      if (this.msgs.querySelector('.chat-hello')) this.msgs.replaceChildren(this.hello());
      this.drawPicker();
      this.loadModels(engine);
      this.input.focus();
    };
    if (this.confirmed().includes(engine)) { go(); return; }
    const yes = h('button', { type: 'button', class: 'btn primary small', onclick: go }, ASSISTANTS[engine].use);
    box.replaceChildren(h('small', { class: 'wrap' }, ASSISTANTS[engine].sends),
      h('div', { class: 'chat-consent-btns' }, h('button', { type: 'button', class: 'btn ghost small', onclick: () => { done(); this.input.focus(); } }, 'Cancel'), yes));
    box.hidden = false;
    yes.focus();
  }

  syncComposer() {
    if (this.input) {
      this.input.style.height = 'auto';
      const max = 240;
      const sh = this.input.scrollHeight;
      this.input.style.height = Math.max(44, Math.min(sh, max)) + 'px';
      this.input.style.overflowY = sh > max ? 'auto' : 'hidden';
    }
    this.updateSendBtn();
  }

  updateSendBtn() {
    if (this.pickerBtn) this.pickerBtn.disabled = !!this.running;
    if (!this.sendBtn || !this.sendBtn.isConnected) return;
    if (this.running) {
      this.sendBtn.classList.add('stop');
      this.sendBtn.disabled = false;
      this.sendBtn.innerHTML = icon('stop', 14);
      this.sendBtn.title = tr('Stop');
      this.sendBtn.setAttribute('aria-label', tr('Stop'));
    } else {
      const canSend = !!(this.input && this.input.value.trim()) || !!(this.files && this.files.length) || this.dictating; // (Send ends a recording)
      this.sendBtn.classList.remove('stop');
      this.sendBtn.disabled = !canSend;
      this.sendBtn.innerHTML = icon('arrowUp', 16);
      this.sendBtn.title = tr('Send');
      this.sendBtn.setAttribute('aria-label', tr('Send'));
    }
  }

  async pasteClipboardFiles() {
    if (!window.api || !window.api.clipboardFiles) return;
    const copied = await window.api.clipboardFiles({ bytes: true }).catch(() => []);
    for (const f of copied || []) {
      if (f && f.tooLarge) toast(`"${f.name}" ${tr('is too large')}`, { error: true });
      else if (f && f.unreadable) toast(`${tr('Cannot read')} "${f.name}"`, { error: true });
      else if (f && f.skipped) toast(`"${f.name}": ${tr('at most 20 files at once')}`, { error: true });
      else if (f && f.kind === 'other') toast(`${tr('Cannot attach')} "${f.name}": ${tr('only pictures, PDFs, text files and recordings')}`, { error: true });
    }
    const files = (copied || []).filter((f) => f && f.bytes).map((f) => {
      const ext = (f.name || '').split('.').pop().toLowerCase();
      const mime = f.kind === 'pdf' ? 'application/pdf'
        : f.kind === 'text' ? (ext === 'json' ? 'application/json' : 'text/plain')
        : f.kind === 'audio' ? ''
        : ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }[ext] || 'image/png');
      return new File([f.bytes], f.name || `file.${ext || 'bin'}`, { type: mime });
    });
    if (files.length) await this.addFiles(files);
  }

  // ---------- attachments ----------
  async addFiles(list) {
    const app = this.editor.app;
    app.chatFiles ||= new Map();
    for (const f of [...list]) {
      const mime = f.type || (/\.pdf$/i.test(f.name) ? 'application/pdf' : /\.(txt|md|csv|json|tex)$/i.test(f.name) ? 'text/plain' : /\.(m4a|mp3|wav|ogg|opus|webm|flac|aac)$/i.test(f.name) ? 'audio/' + f.name.split('.').pop().toLowerCase() : '');
      const kind = mime.startsWith('image/') ? 'picture' : mime === 'application/pdf' ? 'pdf' : mime.startsWith('text/') || /json/.test(mime) ? 'text' : mime.startsWith('audio/') ? 'audio' : '';
      if (!kind) { toast(`${tr('Cannot attach')} "${f.name}": ${tr('only pictures, PDFs, text files and recordings')}`, { error: true }); continue; }
      if (kind === 'audio') { this.addAudio(f); continue; }
      if (f.size > (kind === 'pdf' ? 30e6 : kind === 'text' ? 2e6 : 40e6)) { toast(`"${f.name}" ${tr('is too large')}`, { error: true }); continue; }
      let bytes = new Uint8Array(await f.arrayBuffer());
      let type = mime;
      if (kind === 'picture' && (bytes.length > 3.5e6 || !/^image\/(png|jpeg|gif|webp)$/.test(mime))) ({ bytes, mime: type } = await shrinkImage(bytes, mime));
      const id = 'a' + (app.chatFiles.size + 1);
      const file = { id, name: f.name || `${kind}.${type.split('/')[1]}`, mime: type, kind, bytes };
      app.chatFiles.set(id, file);
      this.files.push(file);
    }
    this.drawFiles();
  }

  // audio becomes text on this computer first (add-on "Speech to text"); Claude gets the transcript
  async addAudio(f) {
    const ed = this.editor;
    const cfg = speechSettings(this.settings);
    if (!cfg.enabled) {
      toast(tr('Switch on "Speech to text" in Settings → Add-ons to attach recordings.'), { error: true });
      return;
    }
    if (f.size > 500e6) { toast(`"${f.name}" ${tr('is too large')}`, { error: true }); return; }
    const app = ed.app;
    const id = 'a' + (app.chatFiles.size + 1);
    const file = { id, name: f.name.replace(/\.[^.]+$/, '') + ' (transcript).txt', mime: 'text/plain', kind: 'text', busy: 0, from: f.name, job: transcriptionJob() };
    app.chatFiles.set(id, file);
    this.files.push(file);
    this.drawFiles();
    try {
      const res = await transcribe(new Uint8Array(await f.arrayBuffer()), this.settings, (p) => { file.busy = p; this.drawFiles(); }, file.job);
      if (res.cancelled) return; // removed from the chat
      const { text, language } = res;
      file.bytes = new TextEncoder().encode(`Transcript of the recording "${f.name}" (${language ? language + ', ' : ''}made on this computer):\n${text}`);
      file.busy = null;
    } catch (err) {
      this.files = this.files.filter((x) => x !== file);
      app.chatFiles.delete(id);
      toast(`${tr('Could not transcribe')} "${f.name}": ${err.message || err}`, { error: true });
    }
    this.drawFiles();
  }

  drawFiles() {
    if (!this.fileChips) return;
    this.fileChips.replaceChildren(...this.files.map((f) => h('span', { class: 'chat-file no-i18n', title: f.name },
      h('span', { html: icon(f.from ? 'mic' : f.kind === 'picture' ? 'image' : 'page', 13) }), h('span', { class: 'chat-file-name' }, f.name),
      f.busy != null ? h('span', { class: 'chat-file-busy' }, h('span', { class: 'spinner small' }), f.busy > 0 && f.busy < 1 ? `${Math.round(f.busy * 100)}%` : tr('Transcribing…')) : null,
      h('button', { class: 'icon-btn', title: tr('Remove'), 'aria-label': `${tr('Remove')} ${f.name}`, html: icon('close', 11), onclick: () => {
        if (f.busy != null && f.job) window.api.speechTranscribeCancel(f.job).catch(() => {}); // a transcription still under way stops
        this.files = this.files.filter((x) => x !== f); this.drawFiles();
      } }))));
    this.fileChips.hidden = !this.files.length;
    this.updateSendBtn();
  }

  bubble(m) {
    const el = h('div', { class: `chat-msg ${m.role}` });
    if (m.role === 'user') {
      if (m.files && m.files.length) el.append(h('div', { class: 'chat-files in-msg no-i18n' }, ...m.files.map((f) => h('span', { class: 'chat-file' }, h('span', { html: icon(f.kind === 'picture' ? 'image' : 'page', 13) }), h('span', { class: 'chat-file-name' }, f.name)))));
      el.append(h('div', { class: 'chat-text' }, m.text));
    } else {
      for (const part of m.parts) {
        if (part.tool) el.append(h('div', { class: 'chat-tool no-i18n' }, h('span', { html: icon(/^(read|search|list)/.test(part.tool) ? 'search' : 'pen', 12) }), part.tool.replace(/_/g, ' ')));
        else el.append(h('div', { class: 'chat-text md no-i18n', html: mdHtml(part.text) }));
      }
      if (m.error) el.append(h('div', { class: 'ai-error' }, m.error));
      if (m.pending) el.append(h('div', { class: 'ai-wait' }, h('div', { class: 'spinner small' }), h('span', {}, `${this.engineName} is working…`)));
    }
    const text = messageText(m);
    let copyBtn = null;
    if (text) {
      let timer = null;
      copyBtn = h('button', {
        type: 'button',
        class: 'icon-btn chat-copy',
        title: 'Copy',
        'aria-label': 'Copy message',
        html: icon('copy', 15),
        onclick: () => {
          copyPlain(text);
          copyBtn.innerHTML = icon('check', 15);
          copyBtn.classList.add('copied');
          toast(tr('Copied'), { timeout: 900 });
          clearTimeout(timer);
          timer = setTimeout(() => {
            copyBtn.innerHTML = icon('copy', 15);
            copyBtn.classList.remove('copied');
          }, 1200);
        },
      });
    }
    const row = h('div', { class: `chat-row ${m.role}` },
      m.role === 'user' ? [copyBtn, el] : [el, copyBtn]);
    m.el = row;
    return row;
  }

  redraw(m) { const old = m.el; const nu = this.bubble(m); if (old && old.parentNode) old.replaceWith(nu); if (this.msgs) this.msgs.scrollTop = this.msgs.scrollHeight; }

  // what Claude needs to know about where the user is
  chatContext(files) {
    const ed = this.editor;
    const sel = ed.tools.sel && ed.tools.sel.textIds && ed.tools.sel.textIds.size ? [...ed.tools.sel.textIds] : [];
    const mine = String(this.cfg.ccInstructions || '').trim();
    return `[StudyNotes: the user has the notebook "${ed.doc.nb.title}" (path: ${ed.rel}) open at page ${ed.viewer.currentIndex + 1} of ${ed.pages.length}`
      + (sel.length ? `; selected text boxes on that page: ${sel.join(', ')}` : '')
      + (files.length ? `; attached to this message: ${files.map((f) => `${f.id} = "${f.name}" (${f.kind})`).join(', ')}`
        + (files.some((f) => f.kind === 'picture') ? ' – to put a picture into the notes use a write_notes image block with its id as "ref"' : '') : '')
      + '. Read and change notes only with the StudyNotes tools; the user sees changes at once and can undo them with Ctrl+Z. Answer in the language of the message.]'
      + (mine ? `\n[The user's standing instructions: ${mine}]` : '');
  }

  // a dictation into this chat is running
  get dictating() { return dictation.ownedBy(this); }

  async sendChat() {
    if (!this.isChat || !this.ready()) return;
    const engine = this.engine;
    // still recording: finish it first; the text goes into the box and the message is sent from there
    if (this.dictating) {
      if (!this.running && this.sendLatch.ask()) {
        this.queuedSend = { draft: this.input.value, chat: this.chat, engine, ...this.choice(engine) };
        if (dictation.on) dictation.stop();
      }
      return;
    }
    const text = this.input.value.trim();
    if (this.files.some((f) => f.busy != null)) { toast(tr('Wait until the recording is transcribed.')); return; }
    const files = this.files.slice();
    if ((!text && !files.length) || this.running) return;
    this.input.value = '';
    this.files = [];
    this.drawFiles();
    this.syncComposer();
    if (this.msgs.querySelector('.chat-hello')) this.msgs.replaceChildren();
    const chat = this.chat;
    if (!chat.title) chat.title = (text || files[0].name).replace(/\s+/g, ' ').slice(0, 80);
    chat.notebook = { path: this.editor.rel, title: this.editor.doc.nb.title };
    const user = { role: 'user', text, files: files.map(({ id, name, kind }) => ({ id, name, kind })) };
    const reply = { role: 'assistant', parts: [], pending: true };
    chat.messages.push(user, reply);
    this.msgs.append(this.bubble(user), this.bubble(reply));
    this.msgs.scrollTop = this.msgs.scrollHeight;
    const id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    this.running = id;
    this.unsent = id; // not handed to the main process yet
    this.updateSendBtn();
    chatHandlers.set(id, (ev) => {
      if (ev.kind === 'session') chat.sessionId = ev.sessionId;
      else if (ev.kind === 'text') reply.parts.push({ text: ev.text });
      else if (ev.kind === 'tool') reply.parts.push({ tool: ev.name });
      else if (ev.kind === 'done') {
        chatHandlers.delete(id);
        if (ev.sessionId) chat.sessionId = ev.sessionId;
        reply.pending = false;
        if (ev.error) reply.error = ev.error;
        else if (!reply.parts.some((x) => x.text)) reply.parts.push({ text: tr('(done)') });
        this.running = null;
        this.updateSendBtn();
        saveChat(chat);
      }
      if (this.el && this.chat === chat && this.chatView === 'chat') this.redraw(reply);
    });
    if (!this.editor.app.settings.mcp) await this.editor.app.mcp.setEnabled(true).catch(() => {});
    await this.editor.flush?.();
    // text files go into the message, pictures and PDFs as attachments Claude sees
    let prompt = `${this.chatContext(files)}\n\n${text}`;
    for (const f of files.filter((x) => x.kind === 'text')) prompt += `\n\n--- ${f.name} ---\n${new TextDecoder().decode(f.bytes).slice(0, 200000)}`;
    const attachments = files.filter((x) => x.kind !== 'text').map((f) => ({ name: f.name, mime: f.mime, data: toBase64(f.bytes) }));
    // a chat started with the other engine cannot be resumed by this one: it goes on as a new session
    // (also older chats without an engine: their session belongs to Claude Code)
    if (chat.sessionId && (chat.engine || 'claude') !== engine) chat.sessionId = null;
    chat.engine = engine;
    // a chosen model or effort goes out as the picker shows it (checked against the CLI's list)
    let { model, effort } = this.choice(engine);
    if (model || effort) ({ model, effort } = chatSelection(this.catalogs?.[engine] || await this.loadModels(engine), model, effort).send);
    if (!chatHandlers.has(id)) return; // stopped meanwhile
    if (!this.isChat || !this.ready() || engine !== this.engine) {
      chatHandlers.get(id)({ kind: 'done', error: tr('The provider changed. Send the message again.') });
      return;
    }
    this.unsent = null;
    window.api.chatSend(id, { engine, prompt, attachments, sessionId: chat.sessionId, model, effort, bin: this.cfg[ASSISTANTS[engine].key + 'Path'] || '' });
  }

  stopChat() {
    const id = this.running;
    if (!id) return;
    // still preparing (files, the model list): the main process knows nothing to stop
    if (this.unsent === id) chatHandlers.get(id)?.({ kind: 'done' });
    else window.api.chatStop(id);
  }

  // ---------- history (all chats, on this computer) ----------
  async historyView(body) {
    const list = h('div', { class: 'chat-history' }, h('div', { class: 'hint' }, 'Loading…'));
    body.append(h('div', { class: 'chat-sub' }, h('b', {}, 'Chat history'), h('small', { class: 'hint' }, 'All chats, saved on this computer.')), list);
    const chats = await window.api.chatList().catch(() => []);
    if (!chats.length) { list.replaceChildren(h('div', { class: 'hint' }, 'No chats yet.')); return; }
    list.replaceChildren(...chats.map((c) => h('div', { class: `chat-hist-row${this.chat && this.chat.id === c.id ? ' current' : ''}` },
      h('button', { class: 'chat-hist-open', onclick: async () => {
        const full = await window.api.chatGet(c.id);
        if (!full) return;
        this.stopChat();
        this.chat = { ...newChat(), ...full, messages: (full.messages || []).map((m) => ({ ...m, pending: false })) };
        this.showChatView('chat');
      } }, h('b', { class: 'no-i18n' }, c.title || tr('Untitled chat')),
        h('small', { class: 'hint no-i18n' }, `${c.notebook && c.notebook.title ? c.notebook.title + ' · ' : ''}${new Date(c.updated).toLocaleString()}`)),
      h('button', { class: 'icon-btn', title: tr('Delete chat'), 'aria-label': `${tr('Delete chat')} ${c.title || ''}`, html: icon('trash', 14), onclick: async (e) => {
        e.stopPropagation();
        await window.api.chatDelete(c.id);
        if (this.chat && this.chat.id === c.id) this.chat = newChat();
        this.showChatView('history');
      } }))));
  }

  // ---------- chat settings ----------
  settingsView(body) {
    const ed = this.editor;
    const cfg = this.settings.ai;
    const save = () => ed.app.saveSettings();
    const mine = h('textarea', { class: 'ai-prompt', rows: 4, 'aria-label': 'Your instructions for the chat', placeholder: tr('For example: answer in German; keep summaries short; always add exam questions at the end.'),
      onchange: (e) => { cfg.ccInstructions = e.target.value.trim(); save(); } });
    mine.value = cfg.ccInstructions || '';
    body.append(h('div', { class: 'chat-settings' },
      h('div', { class: 'chat-sub' }, h('b', {}, 'Chat settings')),
      h('div', { class: 'settings-h3' }, `Your instructions for ${this.engineName}`),
      h('small', { class: 'hint wrap' }, 'Sent with every message.'), mine,
      h('div', { class: 'settings-h3' }, 'Notes style of this notebook'),
      h('small', { class: 'hint wrap' }, 'Changes here apply to this notebook only. The style for all notebooks is in Settings → AI assistant.'),
      notesStyleEditor(ed.doc.nb.notesStyle, (v) => { ed.doc.nb.notesStyle = Object.keys(v).length ? v : undefined; ed.markDirty(); },
        { base: this.settings.notesStyle, resetLabel: 'Use the app style', text: ed.notebookSampleText ? ed.notebookSampleText() : '' })));
  }

  context() {
    const ed = this.editor;
    const pages = ed.pages;
    const pageData = Object.fromEntries(pages.map((p) => [p.id, ed.pageData(p.id)]));
    const budget = Number(this.cfg.budget) || 60000;
    return buildContext({ title: ed.doc.nb.title, pages }, pageData, ed.doc.textIndexes || {}, {
      current: ed.viewer.currentIndex + 1, selection: this.selection, scope: this.scope, budget,
    });
  }

  // what goes out, before it goes out
  updateInfo() {
    if (!this.info) return;
    const c = this.context();
    const pagesText = c.pagesSent.length === 0 ? 'no pages' : c.pagesSent.length === 1 ? `page ${c.pagesSent[0]}` : `${c.pagesSent.length} pages`;
    this.info.textContent = `${tr('Sends')} ${pagesText}, ~${c.used.toLocaleString()} ${tr('characters')} (~${estimateTokens(c.text).toLocaleString()} tokens) ${tr('to')} ${this.cfg.provider}${c.dropped.length ? ` · ${c.dropped.length} ${tr('pages left out (size limit)')}` : ''}`;
  }

  async send(mode, preset) {
    if (this.busy) return;
    const prompt = preset || this.prompt.value.trim();
    if (!prompt) { this.prompt.focus(); return; }
    const ed = this.editor;
    const ctx = this.context();
    const req = buildRequest({ prompt, context: ctx.text, mode, custom: this.cfg.custom || '' });
    this.busy = true;
    this.result.replaceChildren(h('div', { class: 'ai-wait' }, h('div', { class: 'spinner small' }), h('span', {}, 'The AI is working…')));
    let answer;
    try {
      answer = await window.api.aiRequest({ provider: this.cfg.provider, model: this.cfg.model, baseUrl: this.cfg.baseUrl, monthlyLimit: this.cfg.monthlyLimit ?? 200 }, req);
    } catch (err) {
      this.busy = false;
      this.result.replaceChildren(h('p', { class: 'ai-error' }, String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')));
      return;
    }
    this.busy = false;
    if (!this.el) return;
    const plan = parsePlan(answer.text);
    if (!plan) { this.showAnswer(answer.text, null); return; }
    const notebook = { pages: ed.pages, data: (id) => ed.pageData(id) };
    const checked = checkPlan(mode === 'ask' ? { ...plan, ops: [] } : plan, notebook, { allowRemove: this.allowRemove.checked });
    this.showAnswer(plan.answer || plan.summary || '', checked);
  }

  showAnswer(text, checked) {
    const ed = this.editor;
    const out = [];
    if (text && text.trim()) out.push(h('div', { class: 'ai-answer' }, text.trim()));
    if (checked && (checked.ops.length || checked.problems.length)) {
      const lines = describePlan(checked.ops, ed.pages);
      const boxes = lines.map(() => h('input', { type: 'checkbox', checked: true }));
      out.push(h('div', { class: 'ai-plan' },
        h('b', {}, 'Proposed changes'),
        ...lines.map((l, i) => h('label', { class: 'ai-op' }, boxes[i], h('span', { class: 'no-i18n' }, l))),
        ...checked.problems.map((p) => h('div', { class: 'ai-problem' }, `${tr('Left out')}: ${p.reason}`)),
        checked.ops.length ? h('div', { class: 'ai-plan-btns' },
          h('button', { class: 'btn primary', onclick: () => {
            // a page left out also drops the changes on that page
            const keep = checked.ops.filter((_, i) => boxes[i].checked);
            const dropped = new Set(checked.ops.filter((op, i) => op.op === 'addPage' && !boxes[i].checked).map((op) => op.pageId));
            const ops = keep.filter((op) => !dropped.has(op.pageId) && !dropped.has(op.toId));
            if (!ops.length) return;
            this.apply(ops);
          } }, 'Apply'),
          h('button', { class: 'btn', onclick: () => this.result.replaceChildren() }, 'Discard')) : null));
    }
    if (!out.length) out.push(h('p', { class: 'hint' }, 'The AI had nothing to add.'));
    this.result.replaceChildren(...out);
  }

  apply(ops) {
    const ed = this.editor;
    const r = applyPlan({ pages: ed.pages, data: (id) => ed.pageData(id) }, ops, {
      newId: uid, fontSize: ed.toolState.text.size || 14, color: ed.toolState.pen.color || '#1c1c1e', font: ed.toolState.text.ff,
    });
    ed.commitPlan(r);
    const first = r.added[0] || (r.changes[0] && r.changes[0].pageId);
    const idx = ed.pages.findIndex((p) => p.id === first);
    if (idx >= 0) ed.viewer.scrollToPage(idx);
    this.result.replaceChildren(h('p', { class: 'hint' }, `${tr('Applied')}: ${ops.length} ${tr('changes')}. Ctrl+Z ${tr('undoes them')}.`));
    toast('AI changes applied – Ctrl+Z undoes them');
    this.updateInfo();
  }
}
