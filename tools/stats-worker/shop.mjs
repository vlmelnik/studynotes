import { createHmac, timingSafeEqual } from 'node:crypto';
import licence from '../../src/main/licence.js';
import offers from '../../src/main/licence-offer.js';
import issue from '../licence/issue.js';

const { hash, isHash, fingerprint } = licence;

export function offer(env, shopPublicKey, issuer) {
  const { SHOP_PROVIDER: provider, SHOP_PRICE: price, SHOP_CURRENCY: currency, SHOP_PRODUCT: product } = env;
  const off = { available: false };
  const pub = fingerprint(shopPublicKey);
  const activation = fingerprint(env.LICENCE_SIGNING_KEY, true);
  if (!env.LICENCE_WEBHOOK_SECRET || !activation || !pub || pub !== fingerprint(env.LICENCE_SHOP_SIGNING_KEY, true) ||
      pub === fingerprint(issuer) || pub === activation) return off;
  const result = { available: true, provider, price, currency };
  if (!/^pri_[a-z0-9]+$/.test(product) || !/^live_[a-zA-Z0-9]+$/.test(env.PADDLE_CLIENT_TOKEN)) return off;
  return offers.validOffer(result) ? result : off;
}

// Paddle.js needs customData on Checkout.open, not a checkout URL parameter.
// All interpolated values have restricted alphabets (offer and isHash).
export function paddlePage(env, purchase) {
  if (!isHash(purchase)) return new Response('Invalid reference', { status: 400 });
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>StudyNotes Pro</title><h1>StudyNotes Pro</h1>
    <button onclick="checkout()">Open checkout</button>
    <script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script>
    <script>
      Paddle.Initialize({token: "${env.PADDLE_CLIENT_TOKEN}"});
      function checkout() {
        Paddle.Checkout.open({items: [{priceId: "${env.SHOP_PRODUCT}", quantity: 1}],
          customData: {purchase: "${purchase}"}});
      }
      checkout();
    </script></html>`, { headers: { 'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' } });
}

function authenticated(request, raw, env, time) {
  const parts = (request.headers.get('paddle-signature') || '').split(';').map(s => s.trim());
  const ts = parts.find(p => p.startsWith('ts='))?.slice(3);
  if (!/^\d{10}$/.test(ts) || Math.abs(Math.floor(time / 1000) - Number(ts)) > 5) return false;
  const digest = createHmac('sha256', env.LICENCE_WEBHOOK_SECRET).update(ts + ':').update(raw).digest();
  return parts.filter(p => p.startsWith('h1=')).map(p => p.slice(3))
    .some(sig => /^[a-f\d]{64}$/i.test(sig) && timingSafeEqual(digest, Buffer.from(sig, 'hex')));
}

// The money went back: a chargeback, also an early warning of one (Paddle
// refunds it), or a full refund. A partial refund keeps Pro, for example the tax
// returned after a VAT number was added.
function moneyBack({ action, type, items }) {
  if (['chargeback', 'chargeback_warning'].includes(action)) return true;
  return action === 'refund' && (type === 'full' ||
    (type == null && items?.length > 0 && items.every(item => item.type === 'full')));
}

function paddle({ event_type: event, data }, product) {
  if (['adjustment.created', 'adjustment.updated'].includes(event) && data?.status === 'approved' && moneyBack(data)) {
    return { id: data.transaction_id, refund: true };
  }
  if (event === 'transaction.completed' && data?.status === 'completed' &&
      data.items?.some(item => item.price?.id === product)) return { id: data.id, purchase: data.custom_data?.purchase };
}

const orderKey = (provider, id, purchase) => hash(JSON.stringify([provider, id, purchase]));

export async function webhook(request, env, time) {
  const raw = Buffer.from(await request.arrayBuffer());
  if (!authenticated(request, raw, env, time)) return 401;
  let event;
  try { event = JSON.parse(raw.toString()); } catch { return 400; }
  const { STATS_DB: db, SHOP_PROVIDER: provider, SHOP_PRODUCT: product } = env;
  const { id, purchase, refund } = paddle(event || {}, product) || {};
  if (typeof id !== 'string' || !id || id.length > 128) return 200;
  if (refund) {
    await db.prepare(`INSERT INTO orders (provider, order_id, state, created, refunded)
      VALUES (?, ?, 'refunded', ?, ?) ON CONFLICT(provider, order_id) DO UPDATE SET
      state = 'refunded', refunded = excluded.refunded WHERE orders.refunded IS NULL`).bind(provider, id, time, time).run();
  } else {
    // A paid order without a usable reference, or a second payment from the same
    // checkout link, is kept without a key: `admin.js orders` shows it.
    const valid = isHash(purchase) ? purchase : null;
    await db.prepare(`INSERT INTO orders (provider, order_id, purchase, key_id, state, created)
      SELECT ?1, ?2, CASE WHEN taken THEN NULL ELSE ?3 END, CASE WHEN taken THEN NULL ELSE ?4 END, 'paid', ?5
      FROM (SELECT ?3 IS NULL OR EXISTS (SELECT 1 FROM orders WHERE purchase = ?3) AS taken) WHERE true
      ON CONFLICT DO NOTHING`)
      .bind(provider, id, valid, valid && hash(orderKey(provider, id, valid)), time).run();
  }
  return 200;
}

// Ed25519 is deterministic. Reissue the exact same bytes on a lost response
// without keeping a second copy of the signed key in D1.
export async function purchasedKey(env, reference, device) {
  const purchase = licence.purchaseId(reference, device);
  const row = await env.STATS_DB.prepare('SELECT * FROM orders WHERE purchase = ?').bind(purchase).first();
  if (!row) return { code: 'pending' };
  if (row.refunded !== null) return { code: 'revoked' };
  return { key: issue.makeKey(env.LICENCE_SHOP_SIGNING_KEY, {
    id: orderKey(row.provider, row.order_id, purchase), issued: new Date(row.created).toISOString().slice(0, 10),
  }) };
}
