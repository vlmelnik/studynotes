'use strict';

// The Worker publishes a validated offer. Checkout always opens the Worker's
// own page, so no address comes from the offer.
function validOffer(offer) {
  if (offer?.available !== true || typeof offer.price !== 'string' ||
      !/^\d{1,9}(\.\d{1,4})?$/.test(offer.price) || Number(offer.price) <= 0 ||
      !/^[A-Z]{3}$/.test(offer.currency)) return false;
  return offer.provider === 'paddle';
}

module.exports = { validOffer };
