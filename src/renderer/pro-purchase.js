import { h, toast, modal, confirmDialog } from './ui.js';
import { t as tr } from './i18n.js';
import { afterProUnlock } from './pro-window.js';

export function copyProKey(getKey) {
  return h('button', { class: 'btn small', onclick: async e => {
    const button = e.currentTarget;
    try {
      await window.api.copyText(getKey());
      button.textContent = tr('Copied');
    } catch { toast(tr('Select the key and copy it manually.'), { error: true }); }
  } }, 'Copy');
}

function receipt(key) {
  modal({
    title: 'StudyNotes Pro key',
    body: h('div', { class: 'field' },
      h('p', {}, 'Keep this key in a safe place. You will need it to activate Pro on another computer.'),
      h('input', { class: 'input no-i18n', value: key, readonly: true, 'aria-label': tr('StudyNotes Pro key') }),
      h('div', { class: 'row' }, copyProKey(() => key))),
    actions: [{ label: 'Done', primary: true, result: true }],
  });
}

// One poll at a time, including after a restart. Closing the progress dialog
// leaves it running. Only the explicit stop action discards the reference.
export function waitForPurchase(app) {
  if (app.showPurchase) return app.showPurchase();
  const status = h('p', { role: 'status' }, 'Waiting for payment…');
  let dialog, confirmation, timer, stopped = false;
  const finish = () => {
    stopped = true;
    clearTimeout(timer);
    app.showPurchase = null;
    confirmation?.close();
    dialog?.close();
  };
  const cancel = () => {
    confirmation = modal({
      title: 'Stop waiting?',
      body: h('p', { class: 'modal-text' }, 'This does not cancel payment in the browser. If you have paid, keep waiting for your key.'),
      actions: [{ label: 'Cancel', result: false }, { label: 'Stop waiting', danger: true, result: true }],
      onClose: async confirmed => {
        confirmation = null;
        if (!confirmed || stopped) return;
        try {
          await window.api.cancelPurchase();
          finish();
        } catch { toast(tr('Could not stop waiting. Try again.'), { error: true }); }
      },
    });
  };
  app.showPurchase = () => {
    if (dialog) return;
    dialog = modal({
      title: 'StudyNotes Pro',
      body: h('div', { class: 'field' }, status,
        h('button', { class: 'btn', onclick: cancel }, 'Stop waiting')),
      actions: [{ label: 'Continue in background', primary: true, result: true }],
      onClose: () => { dialog = null; },
    });
  };
  const poll = async delay => {
    const result = await window.api.claimPro().catch(() => ({ code: 'offline' }));
    if (result.key) {
      finish();
      app.settings.proKey = result.key;
      app.applyProState(result.state);
      app.refreshProField?.(result.state, result.key);
      afterProUnlock(() => receipt(result.key));
      return;
    }
    if (stopped || result.code === 'cancelled') return finish();
    const messages = {
      pending: 'Waiting for payment…',
      revoked: 'This Pro key has been revoked.',
      invalid_device: 'The computer could not be verified. Check its date and time and try again.',
      device_storage: 'Could not unlock the saved device key. Unlock your system keyring or restart StudyNotes, then try again.',
    };
    status.textContent = tr(messages[result.code] || 'Could not check the payment. StudyNotes will try again.');
    if (result.code !== 'revoked') timer = setTimeout(() => poll(Math.min(delay * 2, 60000)), delay);
    else app.showPurchase();
  };
  app.showPurchase();
  poll(2000);
}

export async function getPro(app, openKey, button) {
  if (app.showPurchase) return app.showPurchase();
  if (!window.api.proOffer) return openKey();
  button.disabled = true;
  try {
    const offer = await window.api.proOffer();
    if (!button.isConnected) return;
    if (!offer?.available) return openKey();
    const price = offer.price + ' ' + offer.currency;
    if (await confirmDialog('Get StudyNotes Pro', price + ' · ' + tr('one-time purchase'), { okLabel: 'Open checkout' })) {
      if (await window.api.buyPro()) waitForPurchase(app);
      else openKey();
    }
  } catch {
    if (button.isConnected) openKey();
  } finally {
    button.disabled = false;
    if (button.isConnected && !app.showPurchase) button.focus();
  }
}
