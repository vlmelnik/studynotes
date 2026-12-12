// Dictation: the microphone's audio goes to the speech model on this computer
// while you talk (src/main/speech-engine.js), and the text is inserted when you
// stop. With a model that streams, the words show while you speak (lighter,
// never saved) – as in T3 Code; other models write everything after the stop.
// The first time, a popover under the mic button downloads the model.
import { h, toast } from './ui.js';
import { icon } from './icons.js';
import { t as tr } from './i18n.js';
import { speechSettings, downloadModel } from './speech.js';
import { dictationPill } from './dictation-pill.js';
import sm from '../shared/speech-models.js';
import { binding } from '../shared/shortcuts.js';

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

  // the text is being made
  get busy() { return !!this.session?.stopping; }

  // a dictation for this owner (a chat, an editor) is running
  ownedBy(owner) { return !!owner && this.session?.owner === owner; }

  // onLive(text): where the words still being spoken show; '' removes them.
  // onEnd({ text, discarded }): after the text was handed to onText (also when there is none).
  async start({ settings, pro, onText, onLive, onState = () => {}, onEnd = () => {}, owner = null }) {
    if (this.session) return false;
    if (!pro || this.pro === false) throw new Error(tr('Dictation – part of StudyNotes Pro'));
    const cfg = speechSettings(settings);
    const session = this.session = { cfg, onText, onLive, onState, onEnd, owner, pending: [], heard: 0, revision: -1, inflight: null, id: null };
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
      if (session.discard) return false;
      if (session.stopping) { onEnd({ text: '', discarded: false }); return false; }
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
      if (this.session === session) this.stop({ discard: true });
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
    if (discard) {
      // Retire this session before any pending microphone or speech request settles.
      this.session = null;
      session.discard = session.stopping = true;
      session.flush?.();
      if (session.recording || session.flush) this.release(session);
      if (session.live) session.onLive('');
      session.onState({ on: false, busy: false });
      session.onEnd({ text: '', discarded: true });
      // If begin is pending, its handler cancels the id when it arrives.
      if (session.id != null) await window.api.speechCancel(session.id).catch(() => {});
      return;
    }
    if (session.stopping) return;
    session.stopping = true;
    if (!session.recording) return; // still asking for the microphone: start() ends it
    session.recording = false;
    // the last buffer of audio, then the microphone is free at once
    await new Promise((r) => { session.flush = r; setTimeout(r, FLUSH_MS); });
    session.flush = null;
    if (session.discard) return;
    await this.release(session);
    if (session.discard) return;
    session.onState({ on: false, busy: true });
    let text = '';
    try {
      if (await session.ready && !session.discard) {
        // (the model may still be loading: the main process gives up after 2 minutes)
        await session.inflight;
        while (session.pending.length && !session.failed && !session.taken && !session.discard) await this.pump(session);
        if (!session.discard) {
          const r = await window.api.speechFinish(session.id);
          if (session.discard) return;
          text = r?.text || '';
          if (r?.ended && !session.taken) toast(tr('Dictation went on in another window; the text said here so far is inserted.'), { timeout: 6000 });
        }
      }
    } catch (err) {
      if (session.discard) return;
      toast(`${tr('Dictation')}: ${err.message || err}`, { error: true });
      if (session.id != null) window.api.speechCancel(session.id).catch(() => {});
    }
    if (session.discard) return;
    if (session.live) session.onLive('');
    this.session = null;
    session.onState({ on: false, busy: false });
    text = String(text || '').trim();
    if (text) session.onText(text);
    session.onEnd({ text, discarded: false });
  }
}

export const dictation = new Dictation();

/**
 * A mic button: a click starts dictation (after the setup popover the first
 * time); a click while dictating stops it. While it records a pill shows
 * (cancel, time, level, accept). target() gives { insert(text) } and, where
 * words can be shown while speaking, provisional(text); begin() / end() if it
 * wants to know when the dictation runs; and for the pill:
 *   owner     who the dictation belongs to (dictation.ownedBy(owner))
 *   mountPill(el) -> unmount()   put the pill in the page itself (else it floats in host)
 *   host      the element a floating pill sits in (bottom centre); avoid(): what it keeps clear of
 *   watch     an element that ends the dictation when it leaves the page
 *   onEnd({ text, discarded })   the dictation is over, after insert()
 * btn.toggle() does what a click does and resolves when it has started.
 * shortcut: the tooltip names the dictation key (where the key reaches this button).
 */
export function micButton(app, { target, className = 'icon-btn', size = 18, shortcut = false } = {}) {
  const btn = h('button', { class: `${className} mic-btn`, 'aria-label': tr('Dictate'), 'aria-pressed': 'false', html: icon('mic', size) });
  btn.relabel = () => {
    const key = shortcut ? binding(app.settings.keys, 'dictate') : '';
    btn.title = tr('Dictate (speech to text)') + (key ? ` (${key})` : '');
    btn.removeAttribute('aria-keyshortcuts');
    if (key) btn.setAttribute('aria-keyshortcuts', key.replace('Ctrl', 'Control'));
  };
  btn.relabel();
  btn.addEventListener('mousedown', (e) => e.preventDefault()); // keeps the caret where it is
  let pill = null;
  let unmount = null;
  const endPill = () => { pill?.destroy(); pill = null; unmount?.(); unmount = null; };
  const showPill = (t) => {
    if (pill) return;
    pill = dictationPill({
      app,
      onCancel: () => dictation.stop({ discard: true }),
      onAccept: () => dictation.stop(),
      alive: () => !t.watch || t.watch.isConnected,
      avoid: t.mountPill ? null : t.avoid,
    });
    if (t.mountPill) unmount = t.mountPill(pill.el);
    else {
      const host = t.host && t.host.isConnected ? t.host : document.body;
      pill.el.classList.add('float');
      pill.el.classList.toggle('screen', host === document.body); // (else it sits in the page area of the editor)
      host.append(pill.el);
    }
  };
  const toggle = async () => {
    // a click while recording or still starting stops; while the text is being made it waits
    if (dictation.session) { if (dictation.on) await dictation.stop(); return; }
    if (!app.needPro('dictation')) return;
    const ok = await setup(app, btn);
    if (!ok || !btn.isConnected) return;
    const t = target();
    if (!t) return;
    try {
      const started = await dictation.start({
        settings: app.settings, pro: app.hasPro(), owner: t.owner || btn,
        onText: (text) => t.insert(text),
        onLive: t.provisional,
        onEnd: (r) => t.onEnd?.(r),
        onState: (st) => {
          if ('on' in st) {
            btn.classList.toggle('on', st.on); btn.setAttribute('aria-pressed', String(st.on)); document.body.classList.toggle('dictating', st.on);
            if (st.on) showPill(t); else t.end?.();
          }
          if ('level' in st) { btn.style.setProperty('--level', String(Math.min(1, st.level * 12))); pill?.level(st.level); }
          if ('busy' in st) {
            btn.classList.toggle('busy', st.busy);
            if (st.busy) pill?.busy(); else endPill();
          }
        },
      });
      if (started) t.begin?.();
    } catch (err) {
      endPill();
      toast(`${tr('The microphone could not be used')}: ${err.message || err}`, { error: true });
    }
  };
  btn.addEventListener('click', toggle);
  btn.toggle = toggle;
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
