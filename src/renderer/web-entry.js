// Entry point for the web / WebView build (npm run build:web -> dist-web/).
// Installs the in-page window.api (IndexedDB-backed memory adapter + blob-URL
// library resolver) before loading the standard renderer app shell.
// Desktop Electron builds use src/renderer/main.js directly and never load this file.

import { installWebApi } from './api-local.js';
import { NO_LOCKS_MESSAGE } from './idb-platform.js';
import capabilitiesMod from '../shared/capabilities.js';

const version = typeof __STUDYNOTES_VERSION__ === 'string' ? __STUDYNOTES_VERSION__ : '0.0.0';
const proOpen = typeof __STUDYNOTES_PRO_OPEN__ === 'boolean' ? __STUDYNOTES_PRO_OPEN__ : false;
// Web OAuth client for Google Drive sync (STUDYNOTES_WEB_GOOGLE_CLIENT_ID at
// build time). Without it the build has no Drive sync.
const googleClientId = typeof __STUDYNOTES_WEB_GOOGLE_CLIENT_ID__ === 'string' ? __STUDYNOTES_WEB_GOOGLE_CLIENT_ID__ : '';

function showAnotherTabNotice() {
  const host = document.getElementById('app') || document.body;
  host.replaceChildren();
  const box = document.createElement('div');
  box.className = 'web-lock-notice';
  box.style.cssText = 'max-width:440px;margin:18vh auto 0;padding:24px;border-radius:12px;text-align:center;font-family:system-ui,-apple-system,sans-serif;';
  const title = document.createElement('h1');
  title.style.cssText = 'margin:0 0 10px;font-size:20px;';
  title.textContent = 'StudyNotes is open in another tab';
  const desc = document.createElement('p');
  desc.style.cssText = 'margin:0 0 18px;opacity:0.8;line-height:1.5;';
  desc.textContent = 'Only one tab can edit your library at a time so changes cannot overwrite each other. Close the other tab, then reload this one.';
  const btn = document.createElement('button');
  btn.className = 'btn btn-primary';
  btn.textContent = 'Reload';
  btn.onclick = () => location.reload();
  box.append(title, desc, btn);
  host.append(box);
}

function showReadOnlyBanner() {
  const host = document.getElementById('app') || document.body;
  const bar = document.createElement('div');
  bar.className = 'web-readonly-banner';
  bar.setAttribute('role', 'status');
  bar.style.cssText = 'flex:none;padding:8px 16px;background:#fef3c7;color:#78350f;border-bottom:1px solid #f59e0b;font-size:13px;font-weight:500;text-align:center;';
  bar.textContent = NO_LOCKS_MESSAGE;
  host.prepend(bar);
}

installWebApi({ version, proOpen, googleClientId, capabilities: capabilitiesMod.webCapabilities() })
  .then((res) => {
    if (res && res.readOnly && !res.api) {
      showAnotherTabNotice();
      return;
    }
    if (res && res.readOnly && res.readOnlyReason === 'no-locks') {
      showReadOnlyBanner();
    }
    return import('./main.js');
  })
  .catch((err) => {
    console.error(err);
    document.body.textContent = 'StudyNotes failed to start: ' + ((err && err.message) || err);
  });
