'use strict';
// One list for the Pro gates, Settings and the add-on pages.

const PRO_FEATURES = [
  { id: 'ai', icon: 'ai', name: 'AI assistant and chat', what: 'Ask about your notes, summaries, the chat with Claude, ChatGPT or Gemini, "Claude writes the notes"' },
  { id: 'dictation', icon: 'mic', name: 'Speech to text', what: 'Speak and the text is typed, on this computer' },
  { id: 'liveInk', icon: 'inkWave', name: 'Handwriting becomes text', what: 'Write by hand and the words move into the line as typed text' },
  { id: 'editableScans', icon: 'scanFrame', name: 'Editable scans', what: 'Scans and photos become editable text' },
  { id: 'bgRemove', icon: 'cut', name: 'Remove background', what: 'Cut a picture out of its background' },
  { id: 'mcp', icon: 'plug', name: 'Claude app connection', what: 'The Claude app reads and writes your notebooks' },
];

const byId = new Map(PRO_FEATURES.map((f) => [f.id, f]));

/** The feature { id, icon, name, what } or null. */
function proFeature(id) { return byId.get(id) || null; }

module.exports = { PRO_FEATURES, proFeature };
