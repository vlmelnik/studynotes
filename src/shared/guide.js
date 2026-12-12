'use strict';

const GUIDE_LABEL = 'Guide';
const GUIDE_MEDIA_BASE = 'https://cdn.jsdelivr.net/gh/vlmelnik/studynotes@main/docs/guide/media/';

const GUIDE_ENTRIES = [
  {
    id: 'scribble-erase', group: 'Writing & ink', title: 'Scribble to erase',
    text: 'Scribble back and forth over handwriting to erase it. Turn the gesture on or off in Settings under Pen & input.',
    media: 'scribble-erase.webm', pro: null,
  },
  {
    id: 'lasso', group: 'Writing & ink', title: 'Lasso and selection',
    text: 'Draw a loop with the Lasso to select ink and objects. Drag the selection to move it, or use the selection toolbar to copy or delete it.',
    media: 'lasso.webm', pro: null,
  },
  {
    id: 'shapes', group: 'Writing & ink', title: 'Shapes',
    text: 'Choose a shape in the Shapes tool and drag on the page to draw it. With Draw & hold enabled, you can also draw a shape with the pen and hold at the end to straighten it.',
    media: 'shapes.webm', pro: null,
  },
  {
    id: 'handwriting', group: 'Writing & ink', title: 'Handwriting to text',
    text: 'Select handwritten ink with the Lasso and choose To text to turn it into a text box. Choose Copy as text to copy the words and keep the ink on the page.',
    media: 'handwriting.webm', pro: null,
  },
  {
    id: 'rich-paste', group: 'Writing & ink', title: 'Rich paste',
    text: 'Paste formatted text, Markdown or LaTeX into a notebook. StudyNotes keeps formatting such as bold and lists and displays LaTeX as formulas.',
    media: 'rich-paste.webm', pro: null,
  },
  {
    id: 'pdf', group: 'PDF & scans', title: 'Annotate PDFs',
    text: 'Import a PDF and write or highlight directly on its pages. Export the notebook as a PDF to share the annotated pages.',
    media: 'pdf.webp', pro: null,
  },
  {
    id: 'recognize-text', group: 'PDF & scans', title: 'Recognize text in scans',
    text: 'Open notebook search and choose Recognize text (OCR) to make scanned pages searchable. Search for a word to highlight where it appears on the original page.',
    media: 'recognize-text.webm', pro: null,
  },
  {
    id: 'study-capture', group: 'Study mode', title: 'Capture during a study session',
    text: 'Start a study session from the notebook menu. Hold Ctrl and drag to capture an area, or right-click an image to capture it. Review your captures before adding them to the notebook.',
    media: 'study-capture.webp', pro: null,
  },
  {
    id: 'study-roles', group: 'Study mode', title: 'Study session: text or picture',
    text: 'When you review a study session, switch each collected picture between Text and Picture. This needs StudyNotes Pro and the AI assistant. When you choose Claude writes the notes, Claude reads the Text pictures and writes their content into your notes as typed text. Picture items are inserted as pictures with a caption. Press Ctrl+Z to undo the notes.',
    media: 'study-roles.webm', pro: 'ai',
  },
  {
    id: 'folders', group: 'Organising', title: 'Folders and notebooks',
    text: 'Create folders in the Library to organise notebooks and PDFs. Use a notebook’s menu to move it to a different folder.',
    media: 'folders.webp', pro: null,
  },
  {
    id: 'contents', group: 'Organising', title: 'Notebook contents',
    text: 'Open Contents in the notebook sidebar to jump to headings and PDF outline entries. Format text as headings to add your own sections.',
    media: 'contents.webp', pro: null,
  },
  {
    id: 'drive', group: 'Sync & backup', title: 'Google Drive sync',
    text: 'Connect Google Drive in Settings to sync your library. Sign in with the same Google account in StudyNotes on another computer to access your synced notes.',
    media: 'drive.webp', pro: null,
  },
  {
    id: 'backups', group: 'Sync & backup', title: 'Library backups',
    text: 'Use Library & backups in Settings to export all your notes to a StudyNotes backup. Importing a backup puts its notebooks in a new folder.',
    media: 'backups.webp', pro: null,
  },
  {
    id: 'ai', group: 'Pro', title: 'AI assistant and chat',
    text: 'Ask about your notes, get summaries or explanations, and generate practice questions. You can preview suggested edits before applying them to your notebook.',
    media: 'ai.webp', pro: 'ai',
  },
  {
    id: 'dictation', group: 'Pro', title: 'Speech to text',
    text: 'Set up Speech to text in Add-ons and use the notebook microphone to dictate a note. Once the model is downloaded, transcription runs on your computer.',
    media: 'dictation.webp', pro: 'dictation',
  },
  {
    id: 'liveInk', group: 'Pro', title: 'Handwriting becomes text',
    text: 'Turn on live handwriting conversion to see words turn into typed text as you write. Use the resulting text as you would any text box.',
    media: 'liveInk.webp', pro: 'liveInk',
  },
  {
    id: 'editableScans', group: 'Pro', title: 'Editable scans',
    text: 'Use Make text editable to turn printed text in a scan into text boxes you can change. Select Text area in the Lasso to convert just one region.',
    media: 'editableScans.webp', pro: 'editableScans',
  },
  {
    id: 'bgRemove', group: 'Pro', title: 'Remove background',
    text: 'Select a picture in a notebook and choose Remove background. StudyNotes separates the subject from its background on your computer.',
    media: 'bgRemove.webm', pro: 'bgRemove',
  },
  {
    id: 'mcp', group: 'Pro', title: 'Claude app connection',
    text: 'Set up the Claude app connection so Claude can read and write your notebooks. You can ask Claude to work with the notebook you have open in StudyNotes.',
    media: 'mcp.webp', pro: 'mcp',
  },
];

module.exports = { GUIDE_LABEL, GUIDE_MEDIA_BASE, GUIDE_ENTRIES };
