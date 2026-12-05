// The agreement at the first start (and once after an update from a version
// without it): what stays private, the anonymous usage count, the online
// features. Accepting it lets the daily update check go through the
// StudyNotes server, which counts it (tools/stats-worker). Settings → About
// shows the text again.
import { h, modal } from './ui.js';
import { t as tr } from './i18n.js';

export const AGREEMENT = 1;

const TEXT = [
  'Your notebooks stay on this computer, and in your Google Drive if you connect it. They are never sent to us.',
  'Usage count: once a day, when StudyNotes looks for updates, the StudyNotes server learns the app version, the update channel and the country of the connection. It counts how many people use which version. Your IP address is not stored and StudyNotes sends no ID.',
  'Online features send data only when you use them: Google reads handwriting, Google Drive keeps your backups, the AI service you choose answers in the AI chat.',
  'StudyNotes is provided as is, without warranty.',
];

const body = () => h('div', { class: 'agreement' }, ...TEXT.map((p) => h('p', {}, p)));

/** Shows the agreement until it is accepted (Esc brings it back). Resolves when accepted. */
export function maybeShowAgreement(app) {
  if ((app.settings.agreement || 0) >= AGREEMENT) return Promise.resolve();
  return new Promise((resolve) => {
    const ask = () => modal({
      title: tr('Welcome to StudyNotes'), width: 560, body: body(),
      actions: [{ label: tr('Accept and continue'), primary: true, result: true }],
      onClose: (ok) => {
        if (ok !== true) { ask(); return; }
        app.settings.agreement = AGREEMENT;
        app.saveSettings();
        resolve();
      },
    });
    ask();
  });
}

/** The text again (Settings → About). */
export function showAgreement() {
  modal({ title: tr('Terms and privacy'), width: 560, body: body(), actions: [{ label: tr('Close'), primary: true, result: true }] });
}
