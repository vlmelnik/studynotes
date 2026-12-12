'use strict';

// The Worker publishes a validated offer. Check it again before handing a URL
// to the OS. Paddle always opens our own fixed checkout page.
function validOffer(offer) {
  if (offer?.available !== true || typeof offer.price !== 'string' ||
      !/^\d{1,9}(\.\d{1,4})?$/.test(offer.price) || Number(offer.price) <= 0 ||
      !/^[A-Z]{3}$/.test(offer.currency)) return false;
  if (offer.provider === 'paddle') return true;
  return offer.provider === 'lemon' && typeof offer.checkout === 'string' &&
    /^https:\/\/[a-z0-9-]+\.lemonsqueezy\.com\/checkout\/buy\/[\w-]+$/.test(offer.checkout);
}

module.exports = { validOffer };
