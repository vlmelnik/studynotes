// Dictation: the microphone's audio goes to the speech model on this computer
// while you talk (src/main/speech-engine.js), and the text is inserted when you
// stop. With a model that streams, the words show while you speak (lighter,
// never saved) – as in T3 Code; other models write everything after the stop.
// The first time, a popover under the mic button downloads the model.
import { h, toast } from './ui.js';
import { icon } from './icons.js';
import { t as tr } from './i18n.js';
import { speechSettings, downloadModel } from './speech.js';
import sm from '../shared/speech-models.js';

const RATE = 16000;
const FLUSH_MS = 350; // after the stop, one more buffer of audio (4096 samples, 256 ms): the end of the last word

class Dictation {
  constructor() {
    window.api?.onProChanged?.(({ pro }) => {
      this.pro = pro;
      if (!pro) this.stop({ discard: true });
    });
  }

  // recording or still starting (a click then stops it); not while the text is being made
  get on() { return !!this.session && !this.session.stopping; }

  // onLive(text): where the words still being spoken show; '' removes them.
  async start({ settings, pro, onText, onLive, onState = () => {} }) {
    if (this.session) return false;
    if (!pro || this.pro === false) throw new Error(tr('Dictation – part of StudyNotes Pro'));
    const cfg = speechSettings(settings);
    const session = this.session = { cfg, onText, onLive, onState, pending: [], heard: 0, revision: -1, inflight: null, id: null };
    try {
      session.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (session.stopping) throw new Error('stopped');
      session.ctx = new AudioContext({ sampleRate: RATE });
      const src = session.ctx.createMediaStreamSource(session.stream);
      // (ScriptProcessor: no worklet file to load under the app's content policy)
      const proc = session.proc = session.ctx.createScriptProcessor(4096, 1, 1);
      proc.onaudioprocess = (e) => this.audio(session, new Float32Array(e.inputBuffer.getChannelData(0)));
      src.connect(proc);
      proc.connect(session.ctx.destination);
    } catch (err) {
      await this.release(session);
      if (this.session === session) this.session = null;
      if (session.stopping) return false;
      throw err;
    }
    session.recording = true;
    onState({ on: true });
    // the model loads while the first words are already recorded; a click meanwhile stops
    session.ready = window.api.speechBegin({}).then((r) => {
      session.id = r.session;
      session.live = !!(r.streaming && onLive);
      if (session.discard) { window.api.speechCancel(r.session).catch(() => {}); return false; }
      this.pump(session);
      return true;
    }, (err) => {
      session.failed = err;
      if (!session.discard) toast(`${tr('Dictation')}: ${err.message || err}`, { error: true });
      this.stop({ discard: true });
      return false;
    });
    return true;
  }

  audio(session, frame) {
    if (session.discard) return;
    if (session.flush) { session.pending.push(frame); session.flush(); return; }
    if (session.stopping) return;
    session.pending.push(frame);
    session.heard += frame.length;
    let sum = 0;
    for (const v of frame) sum += v * v;
    session.onState({ level: Math.sqrt(sum / frame.length) });
    if (session.heard >= sm.MAX_RECORDING_SECONDS * RATE && !session.limit) {
      session.limit = true;
      toast(tr('Dictation stops after 5 minutes; the text is being inserted.'), { timeout: 5000 });
      this.stop();
      return;
    }
    this.pump(session);
  }

  // one request at a time; what came meanwhile goes along with the next
  pump(session) {
    if (session.inflight || !session.pending.length || session.failed || session.taken || session.id == null || session.discard) return session.inflight;
    const parts = session.pending;
    session.pending = [];
    const pcm = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { pcm.set(p, at); at += p.length; }
    session.inflight = window.api.speechFeed(session.id, pcm).then((u) => {
      if (session.discard || !u) return;
      if (u.ended) {
        // another window started a dictation: this one ends with what was said here
        session.taken = u.message || tr('Dictation went on in another window; the text said here so far is inserted.');
        toast(session.taken, { timeout: 6000 });
        this.stop();
        return;
      }
      if (!session.live || u.revision <= session.revision) return;
      session.revision = u.revision;
      if (u.preview) session.onLive(sm.previewText(u.preview));
    }, (err) => {
      if (session.discard) return;
      session.failed = err;
      toast(`${tr('Dictation')}: ${err.message || err}`, { error: true });
      this.stop(); // the words already recognised still come
    }).finally(() => {
      session.inflight = null;
      if (!session.stopping) this.pump(session);
    });
    return session.inflight;
  }

  // the microphone and the audio context
  async release(session) {
    if (session.proc) { session.proc.onaudioprocess = null; try { session.proc.disconnect(); } catch { /* gone */ } }
    for (const track of session.stream?.getTracks() || []) track.stop();
    await session.ctx?.close().catch(() => {});
    session.proc = session.ctx = null;
  }

  async stop({ discard = false } = {}) {
    const session = this.session;
    if (!session) return;
    if (discard) session.discard = true;
    if (session.stopping) return;
    session.stopping = true;
    if (!session.recording) return; // still asking for the microphone: start() ends it
    session.recording = false;
    // the last buffer of audio, then the microphone is free at once
    if (!session.discard) await new Promise((r) => { session.flush = r; setTimeout(r, FLUSH_MS); });
    session.flush = null;
    await this.release(session);
    session.onState({ on: false, busy: !session.discard });
    let text = '';
    try {
      if (session.discard) {
        if (session.id != null) await window.api.speechCancel(session.id).catch(() => {});
      } else if (await session.ready) {
        // (the model may still be loading: the main process gives up after 2 minutes)
        await session.inflight;
        while (session.pending.length && !session.failed && !session.taken && !session.discard) await this.pump(session);
        if (!session.discard) {
          const r = await window.api.speechFinish(session.id);
          text = r?.text || '';
          if (r?.ended && !session.taken) toast(tr('Dictation went on in another window; the text said here so far is inserted.'), { timeout: 6000 });
        } else {
          await window.api.speechCancel(session.id).catch(() => {});
        }
      }
    } catch (err) {
      toast(`${tr('Dictation')}: ${err.message || err}`, { error: true });
      if (session.id != null) window.api.speechCancel(session.id).catch(() => {});
    } finally {
      if (session.live) session.onLive('');
      if (this.session === session) this.session = null;
      session.onState({ on: false, busy: false });
    }
    text = String(text || '').trim();
    if (text && !session.discard) session.onText(text);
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
    // a click while recording or still starting stops; while the text is being made it waits
    if (dictation.session) { if (dictation.on) await dictation.stop(); return; }
    if (!app.needPro('dictation')) return;
    const ok = await setup(app, btn);
    if (!ok) return;
    const t = target();
    if (!t) return;
    try {
      const started = await dictation.start({
        settings: app.settings, pro: app.hasPro(),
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

// settings the main process reads at the next step are saved at once
const saveNow = (app) => Promise.resolve(app.saveSettings.flush ? app.saveSettings.flush() : app.saveSettings()).catch(() => {});

// the model, downloaded the first time – shown when no model is on this computer yet
async function setup(app, anchor) {
  const s = app.settings;
  const st = await window.api.speechStatus().catch((err) => ({ error: err }));
  if (st.error) { toast(`${tr('Dictation')}: ${st.error.message || st.error}`, { error: true }); return false; }
  if (!st.supported) { toast(tr('Speech to text does not run on this computer.'), { error: true }); return false; }
  if (st.ready) {
    if (!s.speech?.enabled || s.speech.version !== sm.SETTINGS_VERSION) { s.speech = { ...speechSettings(s), enabled: true }; app.saveSettings(); }
    return true;
  }
  return new Promise((resolve) => {
    const r = anchor.getBoundingClientRect();
    const line = h('small', { class: 'hint wrap' }, `${st.model} (${sm.formatModelSize(st.size)}): ${tr('downloaded once from Hugging Face, then dictation works offline.')}`);
    const go = h('button', { class: 'btn btn-primary small' }, 'Download and start');
    const more = h('button', { class: 'btn ghost small', onclick: () => { close(false); app.showSettings('addons'); } }, 'Other models…');
    let downloading = false;
    const close = (v) => {
      if (downloading && !v) { window.api.speechCancelDownload(st.modelId).catch(() => {}); }
      pop.remove(); document.removeEventListener('mousedown', outside, true); resolve(v);
    };
    const outside = (e) => { if (!pop.contains(e.target)) close(false); };
    go.onclick = async () => {
      go.disabled = true;
      downloading = true;
      try {
        const res = await downloadModel(st.modelId, (n, verifying) => {
          line.textContent = verifying ? tr('Checking the download…') : `${tr('Downloading…')} ${sm.downloadPercent(n, st.size)}%`;
        });
        downloading = false;
        if (res?.cancelled) { go.disabled = false; return; }
      } catch (err) { downloading = false; line.textContent = String(err.message || err); go.disabled = false; return; }
      s.speech = { ...speechSettings(s), enabled: true, modelId: st.modelId };
      await saveNow(app);
      close(true);
    };
    const pop = h('div', { class: 'mic-pop', role: 'dialog', 'aria-label': tr('Dictation') },
      h('b', {}, 'Dictation'), line, h('div', { class: 'row' }, go, more));
    document.body.append(pop);
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pw - 8)) + 'px';
    pop.style.top = (r.bottom + 6 + ph > innerHeight ? r.top - ph - 6 : r.bottom + 6) + 'px';
    setTimeout(() => document.addEventListener('mousedown', outside, true));
  });
}
