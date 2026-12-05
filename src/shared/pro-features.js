'use strict';
// What StudyNotes Pro unlocks (the user's decision, 2026-12-05): the AI and
// the other neural-network features. Everything else stays free. One list for
// the gates (src/renderer/pro.js), Settings and the add-on pages. Pure.

const PRO_FEATURES = [
  { id: 'ai', name: 'AI assistant and chat', what: 'Ask about your notes, summaries, the chat with Claude, ChatGPT or Gemini, "Claude writes the notes"' },
  { id: 'dictation', name: 'Dictation', what: 'Speak and the text is typed, on this computer' },
  { id: 'liveInk', name: 'Handwriting becomes text', what: 'Write by hand and the words move into the line as typed text' },
  { id: 'ocr', name: 'Text recognition', what: 'Scans become searchable, scans and photos become editable text' },
  { id: 'bgRemove', name: 'Remove background', what: 'Cut a picture out of its background' },
  { id: 'mcp', name: 'Claude app connection', what: 'The Claude app reads and writes your notebooks' },
];

const byId = new Map(PRO_FEATURES.map((f) => [f.id, f]));

/** The feature { id, name, what } or null. */
function proFeature(id) { return byId.get(id) || null; }

module.exports = { PRO_FEATURES, proFeature };
