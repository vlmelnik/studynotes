// The agreement at the first start (and once after an update from a version
// without it): what stays private, the anonymous usage count, the online
// features. Accepting it lets the daily update check go through the
// StudyNotes server, which counts it (tools/stats-worker). Settings → About
// shows the text again.
import { h, modal, toast, errorText } from './ui.js';
import { t as tr } from './i18n.js';

export const AGREEMENT = 1;

const TEXT = [
  'Your notebooks stay on this computer, and in your Google Drive if you connect it. They are never sent to us.',
  'Usage count: once a day StudyNotes looks for updates through the StudyNotes server. The server notes the app version, the update channel and the country of the connection, and so estimates how many people use which version. To count a connection once a day it keeps a one-way code made from the IP address with a key that changes every day; the code is deleted the next day (the database backups keep it a few days longer). The IP address itself is not stored and StudyNotes sends no ID.',
  'Online features send data only when you use them: Google reads handwriting, Google Drive keeps your backups, the AI service you choose answers in the AI chat.',
  'StudyNotes is provided as is, without warranty.',
];

const body = () => h('div', { class: 'agreement' }, ...TEXT.map((p) => h('p', {}, p)));

/** Shows the agreement until it is accepted (only its button closes it). Resolves once the acceptance is saved. */
export function maybeShowAgreement(app) {
  if ((app.settings.agreement || 0) >= AGREEMENT) return Promise.resolve();
  return new Promise((resolve) => {
    let busy = false;
    const accept = async (button) => {
      if (busy) return;
      busy = true; button.disabled = true;
      app.settings.agreement = AGREEMENT;
      // written now, not after the usual pause: closing the app right away must not lose it
      try { await app.saveSettings.flush(); } catch (err) {
        delete app.settings.agreement;
        busy = false; button.disabled = false;
        toast(`${tr('Could not save')}: ${errorText(err)}`, { error: true });
        return;
      }
      dialog.close(true);
      resolve();
    };
    const dialog = modal({
      title: tr('Welcome to StudyNotes'), width: 560, body: body(), keys: false, focus: 'primary',
      actions: [{ label: tr('Accept and continue'), primary: true, value: () => { accept(dialog.box.querySelector('.btn-primary')); return false; } }],
    });
  });
}

/** The text again (Settings → About). */
export function showAgreement() {
  modal({ title: tr('Terms and privacy'), width: 560, body: body(), actions: [{ label: tr('Close'), primary: true, result: true }] });
}
