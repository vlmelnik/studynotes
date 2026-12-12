// Settings → Add-ons → Speech to text: the language, the list of models
// (search, language filter, sort, grades, speed, size, badges; download,
// select, delete, "Use existing"), Test model / Test microphone, Advanced
// (device, unload, live text, silence filtering, filler words) and the
// files of older versions. Laid out after T3 Code's voice settings.
import { h, dropdown, toast } from './ui.js';
import { t as tr } from './i18n.js';
import { speechSettings, downloadModel } from './speech.js';
import { dictation } from './dictation.js';
import sm from '../shared/speech-models.js';

const BADGES = {
  recommended: ['Recommended', 'Balanced accuracy and speed for your languages on Handy\'s reference benchmarks.'],
  faster: ['Faster', 'Quicker than Recommended on this reference tier, with useful accuracy.'],
  accurate: ['More accurate', 'Higher accuracy with a longer reference processing time for your languages.'],
};
const UNLOAD_LABELS = [['immediately', 'Right after use'], ['min_2', 'After 2 minutes'], ['min_5', 'After 5 minutes'], ['min_10', 'After 10 minutes'], ['min_15', 'After 15 minutes'], ['hour_1', 'After 1 hour'], ['never', 'Never']];
const decimal = (n) => (Math.round(n * 100) / 100).toString();

/** → { state: the line under the add-on's name, settings: its controls } */
export function speechPanel(app) {
  const s = app.settings;
  // settings.speech, completed in place: other code (the add-on switch, the first
  // download) keeps and changes the same object, so nothing is lost when saving
  const sp = () => {
    const full = speechSettings(s);
    if (!s.speech || typeof s.speech !== 'object') s.speech = full;
    else {
      for (const k of Object.keys(s.speech)) if (!(k in full)) delete s.speech[k];
      Object.assign(s.speech, full);
    }
    return s.speech;
  };
  const save = () => app.saveSettings();
  // a choice the main process acts on (model, device) is saved at once
  const saveNow = () => Promise.resolve(app.saveSettings.flush ? app.saveSettings.flush() : app.saveSettings()).catch(() => {});
  sp();
  const lang = (code) => sm.languageName(code, s.lang || 'en');
  const state = h('small', { class: 'addon-state' }, '');
  const note = h('small', { class: 'hint wrap' }, '');
  const listEl = h('div', { class: 'sp-models', role: 'list' });
  const view = { search: '', filter: 'mine', sort: 'recommended' };
  let data = null, seq = 0;

  const langPick = dropdown('Language', [['auto', 'Auto']], sp().language, (v) => { sp().language = v; save(); }, { literal: (v) => v !== 'auto' });
  const search = h('input', { type: 'search', class: 'sp-search', placeholder: tr('Search models'), 'aria-label': tr('Search models'), oninput: (e) => { view.search = e.target.value; draw(); } });
  const filter = dropdown('Languages', [['mine', 'My languages'], ['all', 'All languages']], 'mine', (v) => { view.filter = v; draw(); }, { literal: (v) => /^[a-z]{2,3}$/.test(v) });
  const sort = dropdown('Sort', [['recommended', 'Recommended'], ['size', 'Smallest'], ['accuracy', 'Most accurate'], ['speed', 'Fastest'], ['downloaded', 'Downloaded only']], 'recommended', (v) => { view.sort = v; draw(); });

  const filterLanguages = () => (view.filter === 'mine' ? sp().languages : view.filter === 'all' ? [] : [view.filter]);

  async function refresh() {
    const mine = ++seq;
    const [res, st] = await Promise.all([window.api.speechModels().catch(() => null), window.api.speechStatus().catch(() => null)]);
    if (mine !== seq || !res) return;
    data = { ...res, status: st };
    const all = [...new Set(res.models.flatMap((m) => m.languages))].sort((a, b) => lang(a).localeCompare(lang(b)));
    filter.setOptions([['mine', 'My languages'], ['all', 'All languages'], ...all.map((c) => [c, lang(c)])], view.filter);
    const sel = res.models.find((m) => m.id === (res.selectedId || res.suggestedId));
    langPick.setOptions([['auto', 'Auto'], ...(sel ? sel.languages : all).map((c) => [c, lang(c)])], sp().language);
    const busy = res.models.find((m) => m.state === 'downloading' || m.state === 'verifying');
    state.textContent = !st?.supported ? tr('Not available on this computer')
      : st.ready ? `${st.model} · ${tr(res.tier === 'accelerated' && sp().device !== 'cpu' ? 'graphics card' : 'processor')} · ${tr('offline')}`
        : busy ? tr('Downloading the model…') : tr('No model downloaded yet');
    note.textContent = res.tier === 'cpu' ? tr("Grades and seconds per 30 s come from Handy's reference processor, not your computer.")
      : tr("Grades and seconds per 30 s come from Handy's reference graphics card, not your computer.");
    for (const el of controls) if (el !== old) el.hidden = !st?.supported;
    draw();
    if (busy && !refresh.polling) {
      refresh.polling = true;
      setTimeout(() => { refresh.polling = false; if (listEl.isConnected) refresh(); }, 700);
    }
  }

  function draw() {
    if (!data) return;
    const langs = filterLanguages();
    const roles = sm.recommendSpeechModels(data.models, langs.length ? langs : sp().languages, data.tier);
    const shown = sm.filterSpeechModels(data.models, {
      search: view.search, languages: langs, downloadedOnly: view.sort === 'downloaded',
      sort: view.sort === 'downloaded' ? 'recommended' : view.sort, accuracyLanguage: langs[0] || sp().languages[0], tier: data.tier,
    }, roles);
    listEl.replaceChildren(...shown.map((m) => row(m, roles.get(m.id), langs.length ? langs : sp().languages)),
      shown.length ? null : h('small', { class: 'hint' }, 'No model matches.'));
  }

  function row(m, role, langs) {
    const busy = m.state === 'downloading' || m.state === 'verifying';
    const badge = (label, tip) => h('span', { class: 'sp-badge', title: tr(tip) }, label);
    const bench = m.benchmark || {};
    const secs = bench.secondsPer30s?.[data.tier];
    const facts = [
      ...langs.filter((c) => m.languages.includes(c)).map((c) => {
        const a = bench.accuracy?.[c];
        return h('span', { class: 'no-i18n' }, `${lang(c)}: `, a ? h('b', {}, a.grade) : tr('not benchmarked'), a ? ` (${decimal(a.errorPercent)}% ${tr('error')})` : '');
      }),
      h('span', { class: 'no-i18n' }, `${tr('Speed')}: `, secs == null ? tr('not benchmarked') : h('b', {}, `${decimal(secs)} s`), secs == null ? '' : ' / 30 s'),
      m.languages.length > 1 ? h('span', { class: 'no-i18n' }, `${m.languages.length} ${tr('languages')}`) : h('span', { class: 'no-i18n' }, lang(m.languages[0])),
      h('span', { class: 'no-i18n' }, sm.formatModelSize(m.size)),
      h('span', { class: 'no-i18n' }, `${tr('Licence')}: ${m.license}`),
    ];
    const act = busy
      ? h('button', { class: 'btn ghost small', 'aria-label': `${tr('Cancel the download of')} ${m.name}`, onclick: () => window.api.speechCancelDownload(m.id).then(refresh) }, 'Cancel')
      : m.state === 'downloadable'
        ? h('button', { class: 'btn small', disabled: !!data.models.find((x) => x.state === 'downloading' || x.state === 'verifying'), onclick: () => download(m) }, 'Download')
        : m.active ? h('button', { class: 'btn small', disabled: true }, '✓ ', tr('Selected'))
          : h('button', { class: 'btn small', onclick: async () => { sp().modelId = m.id; await saveNow(); window.api.speechUnload().catch(() => {}); refresh(); } }, 'Use model');
    const del = m.state === 'installed' ? h('button', {
      class: 'btn ghost small', title: m.linkedFrom ? tr('Stop using this file; it stays on disk') : tr('Delete the model file'),
      onclick: async () => {
        try { await window.api.speechRemove(m.id); } catch (err) { toast(String(err.message || err), { error: true }); }
        if (sp().modelId === m.id) { sp().modelId = null; await saveNow(); }
        refresh();
      },
    }, m.linkedFrom ? 'Stop using' : 'Delete')
      // what a cancelled or failed download left
      : m.partial && !busy ? h('button', { class: 'btn ghost small', title: tr('Delete the part already downloaded'), onclick: async () => {
        try { await window.api.speechRemove(m.id); } catch (err) { toast(String(err.message || err), { error: true }); }
        refresh();
      } }, 'Delete partial download') : null;
    return h('div', { class: `sp-model${m.active ? ' active' : ''}`, role: 'listitem', 'data-model': m.id },
      h('div', { class: 'sp-model-main' },
        h('div', { class: 'sp-model-head' }, h('b', { class: 'no-i18n' }, m.name),
          role ? badge(BADGES[role][0], BADGES[role][1]) : null,
          m.supportsStreaming ? badge('Live preview', 'Shows the words while you speak, before the recording ends.') : null,
          m.supportsTranslation ? badge('Translate', 'Can write English text from speech in another language.') : null),
        m.description ? h('small', { class: 'hint no-i18n' }, m.description) : null,
        m.linkedFrom ? h('small', { class: 'hint sp-path no-i18n' }, `${tr('Using your file at')} ${m.linkedFrom}`) : null,
        h('div', { class: 'sp-facts' }, ...facts),
        busy ? h('div', { class: 'sp-progress' },
          h('div', { class: 'sp-bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': sm.downloadPercent(m.downloaded, m.size) },
            h('div', { style: `width:${sm.downloadPercent(m.downloaded, m.size)}%` })),
          h('small', { class: 'hint' }, m.state === 'verifying' ? tr('Checking the download…') : `${sm.downloadPercent(m.downloaded, m.size)}% ${tr('downloaded')}`)) : null),
      h('div', { class: 'sp-model-act' }, act, del));
  }

  async function download(m) {
    if (!app.needPro('dictation')) return;
    const p = downloadModel(m.id, () => {});
    setTimeout(refresh, 100);
    try {
      const res = await p;
      if (!res?.cancelled && !sp().modelId) { sp().modelId = m.id; await saveNow(); }
    } catch (err) { toast(`${m.name}: ${err.message || err}`, { error: true }); }
    refresh();
  }

  // "Use existing": a model file (or a folder with them) already on this computer
  const existing = h('input', { type: 'text', class: 'sp-existing', placeholder: tr('Path of a .gguf file or a folder'), 'aria-label': tr('Path of a model file') });
  const useExisting = h('button', { class: 'btn small', onclick: async () => {
    const path = existing.value;
    if (!path.trim()) return;
    useExisting.disabled = true;
    try {
      const ids = await window.api.speechLink(path);
      toast(ids.length ? tr('The model file is used where it is.') : tr('No model of the list was found there.'), { error: !ids.length });
      if (ids.length) existing.value = '';
    } catch (err) { toast(String(err.message || err), { error: true }); }
    useExisting.disabled = false;
    refresh();
  } }, 'Use existing');

  // Test model: speak, see the raw text (no filler removal)
  const testOut = h('small', { class: 'hint wrap sp-test-out no-i18n' }, '');
  const testModel = h('button', { class: 'btn small', onclick: async () => {
    if (dictation.on) { await dictation.stop(); return; }
    if (!app.needPro('dictation')) return;
    testOut.textContent = '';
    try {
      await dictation.start({
        settings: { ...s, speech: { ...sp(), removeFillers: false } }, pro: app.hasPro(),
        onText: (text) => { testOut.textContent = text; },
        onLive: (text) => { testOut.textContent = text; },
        onState: (st) => {
          if ('on' in st) testModel.textContent = tr(st.on ? 'Stop the test' : 'Test model');
          if (st.busy) testOut.textContent = tr('Transcribing…');
        },
      });
    } catch (err) { testOut.textContent = String(err.message || err); }
  } }, 'Test model');

  // Test microphone: 5 s recorded and played back here (no transcription)
  const level = h('div', { class: 'sp-level' }, h('div'));
  const testMic = h('button', { class: 'btn small', onclick: async () => {
    testMic.disabled = true;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const ctx = new AudioContext();
      const an = ctx.createAnalyser();
      ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Float32Array(an.fftSize);
      const rec = new MediaRecorder(stream);
      const parts = [];
      rec.ondataavailable = (e) => parts.push(e.data);
      rec.start();
      testMic.textContent = tr('Speak now…');
      const end = Date.now() + 5000;
      while (Date.now() < end) {
        an.getFloatTimeDomainData(buf);
        let sum = 0; for (const v of buf) sum += v * v;
        level.firstChild.style.width = `${Math.min(100, Math.sqrt(sum / buf.length) * 1200)}%`;
        await new Promise((r) => setTimeout(r, 50));
      }
      await new Promise((r) => { rec.onstop = r; rec.stop(); });
      level.firstChild.style.width = '0';
      ctx.close();
      testMic.textContent = tr('Playing back…');
      const audio = new Audio(URL.createObjectURL(new Blob(parts, { type: rec.mimeType })));
      await audio.play().catch(() => {});
      await new Promise((r) => { audio.onended = r; setTimeout(r, 6000); });
    } catch (err) { toast(`${tr('The microphone could not be used')}: ${err.message || err}`, { error: true }); }
    for (const t of stream?.getTracks() || []) t.stop();
    testMic.textContent = tr('Test microphone');
    testMic.disabled = false;
  } }, 'Test microphone');

  // Advanced
  const device = dropdown('Device', [['auto', 'Auto (graphics card, else processor)'], ['gpu', 'Graphics card'], ['cpu', 'Processor']], sp().device, async (v) => { sp().device = v; await saveNow(); window.api.speechUnload().catch(() => {}); refresh(); });
  const unload = dropdown('Unload the model', UNLOAD_LABELS, sp().unload, (v) => { sp().unload = v; save(); });
  const unloadNow = h('button', { class: 'btn ghost small', onclick: async () => {
    const ok = await window.api.speechUnload().catch(() => false);
    toast(tr(ok ? 'The model was unloaded.' : 'The model is in use.'));
  } }, 'Unload now');
  const check = (key, label, hint) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', checked: sp()[key] !== false, onchange: (e) => { sp()[key] = e.target.checked; save(); } }),
    h('span', {}, label, h('small', {}, hint)));
  const advanced = h('details', { class: 'sp-advanced' }, h('summary', {}, 'Advanced'),
    h('div', { class: 'row' }, h('span', { class: 'tk-label' }, 'Device'), device),
    h('div', { class: 'row' }, h('span', { class: 'tk-label' }, 'Unload the model'), unload, unloadNow),
    check('streaming', 'Show text while speaking', 'With models that have a live preview. Turn it off if the words lag behind.'),
    check('filterSilence', 'Skip silence', 'Pauses are cut out before the model hears the audio.'),
    check('removeFillers', 'Remove filler words', 'Hesitations like "uh", "äh", "хм" are left out.'));

  // what older versions downloaded (Whisper)
  const old = h('div', { class: 'row wrap', hidden: true });
  window.api.speechOldModels().then(({ bytes }) => {
    if (!bytes) return;
    const del = h('button', { class: 'btn ghost small', onclick: async () => { del.disabled = true; await window.api.speechRemoveOldModels().catch(() => {}); old.hidden = true; } }, 'Delete them');
    old.replaceChildren(h('small', { class: 'hint wrap' }, `${tr('Speech models of older versions (Whisper) are still on this computer')}: ${sm.formatModelSize(bytes)}.`), del);
    old.hidden = false;
  }, () => {});

  const controls = [
    h('div', { class: 'row' }, h('span', { class: 'tk-label' }, 'Language'), langPick),
    h('div', { class: 'row wrap' }, testModel, testMic, level), testOut,
    h('div', { class: 'row wrap sp-tools' }, search, filter, sort), note,
    listEl,
    h('div', { class: 'row wrap' }, existing, useExisting),
    advanced, old,
  ];
  refresh();
  return {
    state, refresh, settings: controls,
    enabled: () => !!sp().enabled,
    setEnabled: (v) => { sp().enabled = !!v; save(); },
  };
}
