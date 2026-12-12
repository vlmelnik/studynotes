'use strict';
const { randomBytes } = require('node:crypto');
const { UPDATE_WORKER_URL } = require('./app-update');
const { purchaseId } = require('./licence');
const { validOffer } = require('./licence-offer');

async function startPurchase(offer, device, save, openExternal) {
  if (!validOffer(offer)) throw new Error('Invalid checkout');
  const reference = randomBytes(32).toString('hex');
  const lemon = offer.provider === 'lemon';
  const url = lemon ? new URL(offer.checkout) : new URL('/v1/licence/checkout', UPDATE_WORKER_URL);
  url.searchParams.set(lemon ? 'checkout[custom][purchase]' : 'purchase', purchaseId(reference, device));
  await save({ reference, device });
  try { await openExternal(url.href); }
  catch (error) {
    await save(null);
    throw error;
  }
}

module.exports = { startPurchase };
