'use strict';
// One list for the Pro gates, Settings and the add-on pages.

const PRO_FEATURES = [
  { id: 'ai', name: 'AI assistant and chat', what: 'Ask about your notes, summaries, the chat with Claude, ChatGPT or Gemini, "Claude writes the notes"' },
  { id: 'dictation', name: 'Speech to text', what: 'Speak and the text is typed, on this computer' },
  { id: 'liveInk', name: 'Handwriting becomes text', what: 'Write by hand and the words move into the line as typed text' },
  { id: 'editableScans', name: 'Editable scans', what: 'Scans and photos become editable text' },
  { id: 'bgRemove', name: 'Remove background', what: 'Cut a picture out of its background' },
  { id: 'mcp', name: 'Claude app connection', what: 'The Claude app reads and writes your notebooks' },
];

const byId = new Map(PRO_FEATURES.map((f) => [f.id, f]));

/** The feature { id, name, what } or null. */
function proFeature(id) { return byId.get(id) || null; }

module.exports = { PRO_FEATURES, proFeature };
