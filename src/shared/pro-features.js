'use strict';
// One list for the Pro gates, Settings and the add-on pages.

const { hasCap } = require('./capabilities');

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

// What works without Pro, for the comparison in Settings → StudyNotes Pro.
// cap: only where the host has it; desktopOnly: not in the web or Android build.
const FREE_FEATURES = [
  { name: 'Pen, highlighter, shapes and lasso' },
  { name: 'PDF import, annotation and export' },
  { name: 'Text boxes, tables and pictures' },
  { name: 'Search in scanned pages (OCR)', desktopOnly: true },
  { name: 'Selected handwriting to text', cap: 'inkToText' },
  { name: 'Study sessions', cap: 'study' },
  { name: 'Google Drive sync', cap: 'driveSync' },
  { name: 'Library backups', cap: 'backups' },
];

// Pro features that need the desktop app (an AI service, a speech model or the Claude app).
const DESKTOP_PRO = new Set(['ai', 'dictation', 'liveInk', 'editableScans', 'mcp']);

/** The rows of the comparison on this host: { pro, free }. */
function compareRows(info) {
  const desktop = info.platform !== 'web' && info.platform !== 'android';
  return {
    pro: PRO_FEATURES.filter((f) => (desktop || !DESKTOP_PRO.has(f.id)) && (f.id !== 'bgRemove' || hasCap(info, 'bgRemove'))),
    free: FREE_FEATURES.filter((f) => (desktop || !f.desktopOnly) && (!f.cap || hasCap(info, f.cap))),
  };
}

module.exports = { PRO_FEATURES, proFeature, FREE_FEATURES, compareRows };
