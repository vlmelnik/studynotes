// Entry point for the web / WebView build (npm run build:web -> dist-web/).
// Installs the in-page window.api (IndexedDB-backed memory adapter + blob-URL
// library resolver) before loading the standard renderer app shell.
// Desktop Electron builds use src/renderer/main.js directly and never load this file.

import { installWebApi } from './api-local.js';

const version = typeof __STUDYNOTES_VERSION__ === 'string' ? __STUDYNOTES_VERSION__ : '0.0.0';

installWebApi({ version })
  .then(() => import('./main.js'))
  .catch((err) => {
    console.error(err);
    document.body.textContent = 'StudyNotes failed to start: ' + ((err && err.message) || err);
  });
