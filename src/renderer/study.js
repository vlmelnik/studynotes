// Study session in the main window: the start dialog, and at the end the
// review of what was collected – then Claude files it into the notebook as
// nicely laid-out notes, or StudyNotes lays it out itself (no AI).
import { h, modal, toast, shortcutKey } from './ui.js';
import { icon } from './icons.js';
import { t as tr } from './i18n.js';
import { uid } from './tools.js';
import { groups, itemRole, removeItem, setRole, setAllRoles, studyPrompt } from '../shared/capture-session.js';
import { layoutNotes, notesStyle } from '../shared/notes-layout.js';
import { FONTS, DEFAULT_FONT } from '../shared/fonts.js';
import { micButton } from './dictation.js';
import { binding } from '../shared/shortcuts.js';

// a text box with a mic button: speak the wishes instead of typing them
function wishesField(app, value, label) {
  const ta = h('textarea', { class: 'ai-prompt', rows: 2, 'aria-label': label, placeholder: tr('For example: focus on the formulas and add exam questions at the end.') });
  ta.value = value || '';
  const insert = (text) => { const a = ta.selectionStart, b = ta.selectionEnd; const pre = ta.value.slice(0, a); const sep = pre && !/\s$/.test(pre) ? ' ' : ''; ta.value = pre + sep + text + ta.value.slice(b); ta.selectionStart = ta.selectionEnd = a + sep.length + text.length; };
  const mic = micButton(app, { className: 'icon-btn study-mic', target: () => ({ insert }) });
  return { ta, el: h('label', { class: 'field' }, h('span', {}, label), h('div', { class: 'study-wish' }, ta, mic)) };
}

/** Starts, pauses or resumes a study session in the open notebook. */
export function startStudy(editor) {
  if (!editor) { toast(tr('Open a notebook first.'), { error: true }); return; }
  window.api.studyToggle({ topic: editor.doc.nb.title, prompt: '', rel: editor.rel }).catch((err) => toast(String(err.message || err), { error: true }));
}

/** On pause, put new material in the notebook's chat without sending it. */
export async function studyPaused(app, st) {
  if (!st.fresh || !st.fresh.length) return;
  const ed = await openFor(app, st.rel);
  if (!ed) return;
  const panel = ed.aiPanel;
  if (!panel.ready() || !panel.isChat) { toast(`${st.fresh.length} ${tr('items collected – Finish on the bar files them')}`); return; }
  if (!panel.el) panel.open();
  if (panel.chatView !== 'chat') panel.showChatView('chat');
  const pics = st.fresh.filter((it) => it.image);
  await panel.addFiles(await Promise.all(pics.map(async (it) => new File([new Uint8Array(await window.api.studyImage(it.image.hash))], fileName(it), { type: 'image/png' }))));
  const text = st.fresh.filter((it) => !it.image).map((it) => (it.kind === 'note' ? `(${tr('my note')}) ` : '') + String(it.text || '').trim()).filter(Boolean).join('\n\n');
  if (text) {
    panel.input.value = (panel.input.value ? panel.input.value.replace(/\s*$/, '\n\n') : '') + text.split('\n').map((l) => '> ' + l).join('\n') + '\n\n';
    panel.syncComposer?.();
  }
  toast(`${st.fresh.length} ${tr('items are in the chat – {key} resumes').replace('{key}', binding(app.settings.keys, 'study'))}`);
}

const fileName = (it) => `${it.kind}-${it.id}.png`;

/** The session came back: show what was collected, then file it. */
export async function reviewStudy(app, st) {
  const mins = st.summary && Number.isFinite(st.summary.minutes) ? st.summary.minutes : 0;
  let session = { topic: st.topic || '', prompt: st.prompt || '', startedAt: Date.now() - mins * 60000, items: (st.items || []).map((it) => ({ ...it })) };
  const urls = [];
  const objUrls = new Map(); // hash -> blob URL
  const bytes = new Map(); // hash -> Uint8Array
  const preset = st.images || null;
  const decodePreset = (v) => {
    if (v instanceof Uint8Array) return v;
    if (v instanceof ArrayBuffer) return new Uint8Array(v);
    if (Array.isArray(v)) return new Uint8Array(v);
    if (typeof v === 'string') return Uint8Array.from(atob(v), (c) => c.charCodeAt(0));
    return null;
  };
  const pic = async (hash) => {
    if (!bytes.has(hash)) {
      const fromPreset = preset && (preset instanceof Map ? preset.get(hash) : preset[hash]);
      const data = fromPreset ? decodePreset(fromPreset) : null;
      bytes.set(hash, data || new Uint8Array(await window.api.studyImage(hash)));
    }
    return bytes.get(hash);
  };
  const picUrl = async (hash) => {
    if (!objUrls.has(hash)) {
      const u = URL.createObjectURL(new Blob([await pic(hash)], { type: 'image/png' }));
      urls.push(u);
      objUrls.set(hash, u);
    }
    return objUrls.get(hash);
  };
  const ed = await openFor(app, st.rel);
  const canAI = !!(ed && ed.aiPanel.ready() && ed.aiPanel.isChat);
  const topic = { value: st.topic };
  const wish = wishesField(app, st.prompt, 'Wishes for the notes');
  const prompt = wish.ta;
  const countEl = h('div', { class: 'hint' });
  const allTextBtn = canAI ? h('button', { type: 'button', class: 'btn study-all-text', onclick: () => { session = setAllRoles(session, 'text'); syncRoles(); } }, 'All as text') : null;
  const allPicBtn = canAI ? h('button', { type: 'button', class: 'btn study-all-pic', onclick: () => { session = setAllRoles(session, 'picture'); syncRoles(); } }, 'All as pictures') : null;
  const roleAll = canAI ? h('div', { class: 'study-role-all' }, allTextBtn, allPicBtn) : null;
  const roleHint = canAI ? h('div', { class: 'hint study-role-hint' }, 'Text pictures are read by the AI and become text in your notes; pictures are inserted as pictures.') : null;
  const list = h('div', { class: 'study-items' });
  const applyTileRole = (tile, role) => {
    const isText = role === 'text';
    tile.classList.toggle('is-text', isText);
    tile.dataset.role = role;
    const sw = tile.querySelector('.study-role');
    if (sw) {
      sw.setAttribute('aria-pressed', String(isText));
      sw.title = isText
        ? tr('Read as text source – click or press T to insert as picture')
        : tr('Insert as picture – click or press T to use as text source');
      const ic = sw.querySelector('.study-role-ic');
      const lb = sw.querySelector('.study-role-label');
      if (ic) ic.innerHTML = icon(isText ? 'text' : 'image', 13);
      if (lb) lb.textContent = isText ? tr('Text') : tr('Picture');
    }
  };
  const syncRoles = () => {
    countEl.textContent = `${session.items.length} ${tr('items')} · ${mins} min`;
    const pics = session.items.filter((it) => it.image);
    const hasPics = pics.length > 0;
    if (roleAll) roleAll.hidden = !hasPics;
    if (roleHint) roleHint.hidden = !hasPics;
    if (!canAI) return;
    if (allTextBtn && allPicBtn) {
      allTextBtn.classList.toggle('active', hasPics && pics.every((it) => itemRole(it) === 'text'));
      allPicBtn.classList.toggle('active', hasPics && pics.every((it) => itemRole(it) === 'picture'));
    }
    const byId = new Map(pics.map((it) => [it.id, itemRole(it)]));
    for (const tile of list.querySelectorAll('.study-item.pic')) {
      const role = byId.get(tile.dataset.id);
      if (role) applyTileRole(tile, role);
    }
  };
  const toggleRole = (id) => {
    const cur = session.items.find((x) => x.id === id);
    if (!cur || !cur.image) return;
    session = setRole(session, id, itemRole(cur) === 'text' ? 'picture' : 'text');
    syncRoles();
  };
  const draw = () => {
    list.replaceChildren(...groups(session).map((g) => h('div', { class: 'study-group' },
      h('div', { class: 'study-group-title no-i18n' }, g.label),
      h('div', { class: 'study-group-items' }, ...g.items.map((it) => {
        const rm = h('button', {
          type: 'button', class: 'icon-btn study-rm', title: tr('Leave out'), 'aria-label': `${tr('Leave out')} ${it.id}`,
          html: icon('close', 12),
          onclick: (e) => { e.stopPropagation(); session = removeItem(session, it.id); draw(); },
        });
        if (it.image) {
          const img = h('img', { alt: it.kind });
          picUrl(it.image.hash).then((u) => { img.src = u; }, () => {});
          if (!canAI) return h('div', { class: 'study-item pic', dataset: { id: it.id } }, img, rm);
          const sw = h('button', {
            type: 'button', class: 'study-role',
            onclick: (e) => { e.stopPropagation(); toggleRole(it.id); },
          }, h('span', { class: 'study-role-ic' }), h('span', { class: 'study-role-label' }));
          const tile = h('div', {
            class: 'study-item pic can-role', tabindex: '0', dataset: { id: it.id },
            onclick: () => { tile.focus(); toggleRole(it.id); },
            onkeydown: (e) => {
              if (e.target === rm) return;
              if (!e.ctrlKey && !e.metaKey && !e.altKey && shortcutKey(e) === 't') {
                e.preventDefault(); e.stopPropagation(); toggleRole(it.id);
              } else if (e.target === tile && (e.key === ' ' || e.key === 'Enter')) {
                e.preventDefault(); e.stopPropagation(); toggleRole(it.id);
              }
            },
          }, img, sw, rm);
          applyTileRole(tile, itemRole(it));
          return tile;
        }
        return h('div', { class: `study-item txt${it.kind === 'note' ? ' note' : ''} no-i18n`, dataset: { id: it.id } }, h('span', {}, (it.text || '').slice(0, 280)), rm);
      })))));
    if (!session.items.length) list.append(h('div', { class: 'hint' }, 'Nothing was collected.'));
    syncRoles();
  };
  draw();
  const dlg = modal({
    title: 'Study session – file into the notebook', width: 760,
    body: h('div', { class: 'study-review' },
      h('div', { class: 'study-head' }, countEl, roleAll),
      wish.el,
      roleHint,
      list,
      canAI ? null : h('small', { class: 'hint wrap' }, 'For notes written by Claude, set up the AI assistant with Claude Code (Settings → AI assistant). Without it StudyNotes lays the material out as it is.')),
    actions: [
      { label: 'Discard', result: null },
      { label: 'Lay out without AI', value: () => { file(app, ed, session, topic.value, null, pic); return true; } },
      ...(canAI ? [{ label: 'Claude writes the notes', primary: true, value: () => { file(app, ed, session, topic.value, prompt.value, pic); return true; } }] : []),
    ],
    onClose: () => setTimeout(() => { for (const u of urls) URL.revokeObjectURL(u); }, 60000),
  });
  return dlg;
}

async function openFor(app, rel) {
  if (rel && (!app.active || app.active.rel !== rel)) {
    try { await app.openNotebook(rel); } catch { /* gone: use what is open */ }
  }
  return app.active;
}

async function file(app, ed, session, topic, prompt, pic) {
  if (!ed) { toast(tr('Open a notebook first.'), { error: true }); return; }
  if (!session.items.length) return;
  try {
    if (prompt != null) await withClaude(ed, session, topic, prompt, pic);
    else await layOut(ed, session, topic, pic);
  } catch (err) { console.error('study filing', err); toast(String(err.message || err), { error: true }); }
}

// Claude gets the pictures as attachments and the text as material
async function withClaude(ed, session, topic, prompt, pic) {
  const panel = ed.aiPanel;
  if (!panel.el) panel.open();
  if (panel.chatView !== 'chat') panel.showChatView('chat');
  const pics = session.items.filter((it) => it.image);
  // pictures a pause put into the chat come again with the whole session
  panel.files = (panel.files || []).filter((f) => !/^(region|page|window)-c\d+\.png$/.test(f.name));
  panel.drawFiles();
  const before = panel.files.length;
  await panel.addFiles(await Promise.all(pics.map(async (it) => new File([await pic(it.image.hash)], fileName(it), { type: 'image/png' }))));
  const added = panel.files.slice(before);
  const ids = new Map(pics.map((it, i) => [it.id, added[i] && added[i].id]));
  panel.input.value = studyPrompt(session, { topic: topic || ed.doc.nb.title, prompt, ids });
  panel.syncComposer?.();
  await panel.sendChat();
}

// No AI: the material as it is, grouped by source, laid out on the lines
async function layOut(ed, session, topic, pic) {
  const images = {};
  const index = ed.viewer.currentIndex;
  for (const it of session.items.filter((x) => x.image)) {
    const item = await ed.insertImageBytes(await pic(it.image.hash), 'image/png', { index, x: 0, y: 0 });
    images[it.id] = { src: item.src, w: item.w, h: item.h };
  }
  const blocks = [{ type: 'heading', level: 1, text: topic || ed.doc.nb.title }];
  for (const g of groups(session)) {
    blocks.push({ type: 'heading', level: 2, text: g.label });
    for (const it of g.items) {
      if (it.image) blocks.push({ type: 'image', ref: it.id, size: it.kind === 'region' ? 'medium' : 'full', caption: it.url || '' });
      else if (it.kind === 'note') blocks.push({ type: 'paragraph', tone: 'note', text: it.text });
      else blocks.push({ type: 'paragraph', text: it.text.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n') });
    }
  }
  const canvas = document.createElement('canvas').getContext('2d');
  const measure = (t, r) => { const f = FONTS[r.ff] || FONTS[DEFAULT_FONT]; canvas.font = `${r.i ? 'italic ' : ''}${r.b ? '700' : '400'} ${r.fs || 15}px "${f.css}", sans-serif`; return canvas.measureText(t).width; };
  const style = notesStyle(ed.app.settings.notesStyle, ed.doc.nb.notesStyle);
  const r = layoutNotes(blocks.filter((b) => b.type !== 'paragraph' || String(b.text || '').trim()), index, {
    pages: ed.pages, data: (id) => ed.pageData(id), style, measure, newId: uid, images, place: 'next',
    newPage: (ref) => { const s = ed.styleOf(ref); return { id: uid(), kind: 'paper', paper: ref.kind === 'pdf' || s.paper === 'blank' || ref.paper === 'cover' ? 'lined' : s.paper, ...(s.pc && s.pc !== 'cream' ? { pc: s.pc } : {}), w: s.w, h: s.h }; },
  });
  ed.commitPlan(r);
  if (r.placed[0]) ed.viewer.scrollToPage(r.placed[0].index);
  toast(tr('The study session is in the notebook – Ctrl+Z undoes it'));
}
