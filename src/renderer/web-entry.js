// Entry point for the web / Android WebView build (npm run build:web -> dist-web/).
// Chooses the storage adapter at startup:
//   - Native Capacitor app (Android) -> @capacitor/filesystem + native SnFiles
//     plugin (Directory.Data/library/) plus @capacitor/share and @capacitor/app
//   - Plain browser -> IndexedDB-backed memory adapter (as before)
// Desktop Electron builds use src/renderer/main.js directly and never load this file.

import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { App as CapApp } from '@capacitor/app';
import capacitorMod from '../platform/capacitor.js';
import { installWebApi } from './api-local.js';
import { NO_LOCKS_MESSAGE } from './idb-platform.js';
import { createCapacitorShareHandler, flushAppWork, installAndroidBackButton, installLifecycleFlush } from './android-bridge.js';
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

const isNative = Capacitor.isNativePlatform();
const convertFileSrc = isNative ? (uri) => Capacitor.convertFileSrc(uri) : null;
const boundFetch = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;

Promise.resolve()
  .then(async () => {
    let apiOptions;
    if (isNative) {
      if (!Capacitor.isPluginAvailable('SnFiles')) {
        throw new Error('Required native plugin SnFiles is unavailable. StudyNotes cannot start without atomic file storage.');
      }
      const SnFiles = Capacitor.registerPlugin('SnFiles');
      const nativeLibraryPlatform = capacitorMod.createCapacitorPlatform({
        Filesystem,
        SnFiles,
        convertFileSrc,
        fetch: boundFetch,
        directory: Directory.Data,
        rootDir: 'library',
      });
      const nativeStatePlatform = capacitorMod.createCapacitorPlatform({
        Filesystem,
        SnFiles,
        convertFileSrc,
        fetch: boundFetch,
        directory: Directory.Data,
        rootDir: 'state',
      });
      // Expose read-only storage counters for automated emulator tests.
      globalThis.__snPlatformStats = () => ({
        library: nativeLibraryPlatform.getStats(),
        state: nativeStatePlatform.getStats(),
      });
      // Clean up any leftover .sn-*.tmp files from an interrupted previous run.
      await Promise.all([
        nativeLibraryPlatform.cleanupTempFiles().catch(() => 0),
        nativeStatePlatform.cleanupTempFiles().catch(() => 0),
      ]);
      apiOptions = {
        version,
        proOpen,
        googleClientId: '', // GIS browser pop-ups do not work in Android WebView yet
        platform: nativeLibraryPlatform,
        statePlatform: nativeStatePlatform,
        platformName: Capacitor.getPlatform(),
        libraryLabel: 'On-device storage',
        capabilities: capabilitiesMod.androidCapabilities(),
        sharePdf: createCapacitorShareHandler({ Filesystem, Share, Directory }),
      };
    } else {
      apiOptions = {
        version,
        proOpen,
        googleClientId,
        capabilities: capabilitiesMod.webCapabilities(),
        saveOnLeave: () => flushAppWork(window.__app),
      };
    }
    const res = await installWebApi(apiOptions);
    if (res && res.readOnly && !res.api) {
      showAnotherTabNotice();
      return;
    }
    if (res && res.readOnly && res.readOnlyReason === 'no-locks') {
      showReadOnlyBanner();
    }
    await installLifecycleFlush({
      App: isNative ? CapApp : null,
      doc: document,
    });
    if (isNative) {
      const { isMenuOpen, closeMenu, confirmDialog } = await import('./ui.js');
      await installAndroidBackButton({
        App: CapApp,
        checkMenuOpen: isMenuOpen,
        dismissMenu: closeMenu,
        confirmExit: (err) => confirmDialog(
          'Some changes could not be saved',
          `${(err && err.message) || err}\n\nClose anyway and lose the unsaved changes? Choose Cancel to keep the app open and try again later.`,
          { okLabel: 'Close anyway', danger: true }
        ),
      });
    }
    // Make native lifecycle and Back handling ready before the library
    // becomes interactive. The callbacks resolve the current app lazily.
    await import('./main.js');
  })
  .catch((err) => {
    console.error(err);
    document.body.textContent = 'StudyNotes failed to start: ' + ((err && err.message) || err);
  });
