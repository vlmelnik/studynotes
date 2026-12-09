// Dictation: the microphone, cut into phrases at the pauses, each phrase
// turned into text on this computer (Whisper, src/main/speech.js) while you
// keep talking – text comes phrase by phrase, about a second after each pause.
// Meanwhile the phrase being spoken can show as provisional words
// (src/shared/live-dictation.js).
// The popover under a mic button picks the language and the model and
// downloads the model the first time.
import { dropdown, h, toast } from './ui.js';
import { icon } from './icons.js';
import { t as tr } from './i18n.js';
import { speechSettings, withProgress } from './speech.js';
import { formatApproxSize, isNoise, languageChoice, dictationLanguages, LANGUAGE_NAMES } from '../shared/speech-models.js';
import { createDictationCutter, createVadClient } from './vad-client.js';
import liveMod from '../shared/live-dictation.js';

const { livePasses } = liveMod;

const sharedVad = createVadClient();

class Dictation {
  constructor() {
    window.api?.onProChanged?.(({ pro }) => {
      this.pro = pro;
      if (!pro) this.stop({ discard: true });
    });
  }

  get on() { return !!this.session?.on; }
  get vadMode() { return this.session?.cut?.mode || null; }

  // onLive(text): where the words of the phrase being spoken are shown; '' removes them.
  async start({ settings, pro, terms, onText, onLive, onState = () => {} }) {
    if (this.session) return false;
    if (!pro || this.pro === false) throw new Error(tr('Dictation – part of StudyNotes Pro'));
    const cfg = speechSettings(settings);
    const session = this.session = { cfg, languages: dictationLanguages(settings), terms, onText, onState, queue: Promise.resolve() };
    if (onLive && cfg.live !== false) {
      session.live = livePasses({
        show: onLive,
        recognise: (samples, language) => window.api.speechTranscribe(samples, {
          model: cfg.model, languages: language ? [language] : session.languages, previous: session.language, terms: session.terms, detail: true, live: true,
        }),
      });
    }
    // Start loading/resetting Silero VAD in parallel with microphone startup so
    // it is usually ready before the first audio frame arrives; falls back to
    // the energy cutter until ready or if loading fails.
    const cut = session.cut = createDictationCutter({
      rate: 16000,
      vadClient: sharedVad,
      onDone: (seg) => { if (!session.discard) this.transcribe(session, seg, session.live?.phraseEnd()); },
      onState: (st) => { if (!session.discard) onState(st); },
    });
    try {
      session.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (session.discard) {
        cut.discard();
        for (const track of session.stream.getTracks()) track.stop();
        this.session = null;
        return false;
      }
      session.ctx = new AudioContext({ sampleRate: 16000 });
      const src = session.ctx.createMediaStreamSource(session.stream);
      // (ScriptProcessor: no worklet file to load under the app's content policy)
      const proc = session.proc = session.ctx.createScriptProcessor(4096, 1, 1);
      proc.onaudioprocess = (e) => {
        const frame = new Float32Array(e.inputBuffer.getChannelData(0));
        cut.push(frame);
        session.live?.next(cut.partial());
      };
      src.connect(proc);
      proc.connect(session.ctx.destination);
    } catch (err) {
      cut.discard();
      for (const track of session.stream?.getTracks() || []) track.stop();
      await session.ctx?.close().catch(() => {});
      this.session = null;
      throw err;
    }
    session.on = true;
    onState({ on: true });
    return true;
  }

  // settle(): removes the provisional words once the final ones are in
  transcribe(session, samples, settle) {
    const { cfg, onText, onState } = session;
    session.queue = session.queue.then(async () => {
      if (session.discard) return;
      onState({ busy: true });
      try {
        const r = await window.api.speechTranscribe(samples, { model: cfg.model, languages: session.languages, previous: session.language, terms: session.terms, detail: true });
        const text = r.text.trim();
        if (session.discard) return;
        if (isNoise(text)) session.cut.notSpeech(samples); // no words: learn the room's level
        else {
          session.language = r.language;
          onText(text);
        }
      } catch (err) {
        if (!session.discard) toast(`${tr('Dictation')}: ${err.message || err}`, { error: true });
      } finally {
        settle?.();
        if (!session.discard) onState({ busy: false });
      }
    });
  }

  async stop({ discard = false } = {}) {
    const session = this.session;
    if (!session) return;
    if (discard) {
      session.discard = true;
      session.cut?.discard();
      session.live?.cancel();
    }
    if (!session.on) return;
    session.on = false;
    session.proc.onaudioprocess = null;
    try { session.proc.disconnect(); } catch { /* gone */ }
    for (const track of session.stream.getTracks()) track.stop();
    if (!session.discard) {
      await session.cut.flush();
    }
    await session.ctx.close().catch(() => {});
    try {
      if (!session.discard) await session.queue;
    } finally {
      session.live?.cancel();
      this.session = null;
      session.onState({ on: false, busy: false });
    }
  }
}

export const dictation = new Dictation();

/**
 * A mic button: a click starts dictation (after the setup popover the first
 * time); a click while dictating stops it. target() gives { insert(text) } and,
 * where words can be shown while speaking, provisional(text); begin() / end()
 * if it wants to know when the dictation runs.
 */
export function micButton(app, { target, className = 'icon-btn', size = 18 } = {}) {
  const btn = h('button', { class: `${className} mic-btn`, title: tr('Dictate (speech to text)'), 'aria-label': tr('Dictate'), 'aria-pressed': 'false', html: icon('mic', size) });
  btn.addEventListener('mousedown', (e) => e.preventDefault()); // keeps the caret where it is
  btn.addEventListener('click', async () => {
    if (dictation.on) { await dictation.stop(); return; }
    if (!app.needPro('dictation')) return;
    const ok = await setup(app, btn);
    if (!ok) return;
    const t = target();
    if (!t) return;
    try {
      const started = await dictation.start({
        settings: app.settings, pro: app.hasPro(), terms: app.active?.dictationTerms(),
        onText: (text) => t.insert(text),
        onLive: t.provisional,
        onState: (st) => {
          if ('on' in st) { btn.classList.toggle('on', st.on); btn.setAttribute('aria-pressed', String(st.on)); document.body.classList.toggle('dictating', st.on); if (!st.on) t.end?.(); }
          if ('level' in st) btn.style.setProperty('--level', String(Math.min(1, st.level * 12)));
          if ('busy' in st) btn.classList.toggle('busy', st.busy);
        },
      });
      if (started) {
        t.begin?.();
        toast(tr('Listening… click the microphone again to stop.'), { timeout: 2500 });
      }
    } catch (err) {
      toast(`${tr('The microphone could not be used')}: ${err.message || err}`, { error: true });
    }
  });
  return btn;
}

// language, model, download – shown when the model is missing or on right-click
async function setup(app, anchor, force = false) {
  const s = app.settings;
  const sp = s.speech = speechSettings(s);
  const info = await window.api.speechInfo();
  if (!info.models[sp.model]) sp.model = 'base';
  const st = await window.api.speechStatus(sp.model).catch(() => ({ downloaded: false }));
  if (sp.enabled && st.downloaded && !force) return true;
  return new Promise((resolve) => {
    const r = anchor.getBoundingClientRect();
    const line = h('small', { class: 'hint wrap' }, '');
    let selectedModel = sp.model, selectedLang = languageChoice(s);
    let seq = 0;
    const model = dropdown('Speech model', Object.entries(info.models), selectedModel, async (v) => {
      selectedModel = v;
      const n = ++seq;
      const cur = await window.api.speechStatus(v).catch(() => ({ downloaded: false }));
      if (n === seq) applyState(cur);
    });
    const options = [['auto', 'Automatic'], ...info.languages.map((l) => [l, LANGUAGE_NAMES[l] || l])];
    const lang = dropdown('Language of the recordings', options, selectedLang, (v) => { selectedLang = v; });
    const live = h('input', { type: 'checkbox', checked: sp.live !== false });
    const go = h('button', { class: 'btn btn-primary small' }, st.downloaded ? 'Start' : 'Download and start');
    const applyState = (cur) => {
      const meta = info.details && info.details[selectedModel];
      const englishOnly = !!(meta && meta.multilingual === false);
      lang.disabled = englishOnly;
      go.textContent = cur.downloaded ? 'Start' : 'Download and start';
      if (!cur.downloaded) {
        line.textContent = meta
          ? tr(`About ${formatApproxSize(meta.sizeMB)} download (once); then dictation works offline.`)
          : tr('The model is downloaded once, then dictation works offline.');
      } else {
        line.textContent = englishOnly ? tr('This model only supports English.') : '';
      }
    };
    applyState(st);
    const close = (v) => { pop.remove(); document.removeEventListener('mousedown', outside, true); resolve(v); };
    const outside = (e) => { if (!pop.contains(e.target)) close(false); };
    go.onclick = async () => {
      sp.model = selectedModel; sp.enabled = true;
      sp.fixedLanguage = selectedLang;
      sp.live = live.checked;
      if (selectedLang !== 'auto') sp.language = selectedLang; // also read by older versions
      app.saveSettings();
      const now = await window.api.speechStatus(sp.model).catch(() => ({ downloaded: false }));
      if (!now.downloaded) {
        go.disabled = true;
        try { await withProgress((id) => window.api.speechDownload(sp.model, id), (f) => { line.textContent = `${tr('Downloading…')} ${Math.round(f * 100)}%`; }); } catch (err) { line.textContent = String(err.message || err); go.disabled = false; return; }
      }
      close(true);
    };
    const pop = h('div', { class: 'mic-pop', role: 'dialog', 'aria-label': tr('Dictation') },
      h('b', {}, 'Dictation'),
      h('div', { class: 'row' }, h('span', { class: 'tk-label' }, 'Language'), lang),
      h('div', { class: 'row' }, h('span', { class: 'tk-label' }, 'Model'), model),
      h('label', { class: 'check' }, live, h('span', {}, 'Show text while speaking')),
      line, h('div', { class: 'row' }, go));
    document.body.append(pop);
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pw - 8)) + 'px';
    pop.style.top = (r.bottom + 6 + ph > innerHeight ? r.top - ph - 6 : r.bottom + 6) + 'px';
    setTimeout(() => document.addEventListener('mousedown', outside, true));
  });
}

export function dictationSetup(app, anchor) { return setup(app, anchor, true); }
