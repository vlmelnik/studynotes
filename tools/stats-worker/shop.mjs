import { createHmac, createPublicKey, timingSafeEqual } from 'node:crypto';
import licence from '../../src/main/licence.js';
import offers from '../../src/main/licence-offer.js';
import issue from '../licence/issue.js';

const { hash, isHash } = licence;
export function fingerprint(pem) {
  try {
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType === 'ed25519') return hash(key.export({ type: 'spki', format: 'der' }));
  } catch { /* Missing or malformed. */ }
  return null;
}

export function offer(env, shopPublicKey, issuer) {
  const { SHOP_PROVIDER: provider, SHOP_PRICE: price, SHOP_CURRENCY: currency, SHOP_PRODUCT: product } = env;
  const off = { available: false };
  const pub = fingerprint(shopPublicKey);
  if (!env.LICENCE_WEBHOOK_SECRET || !env.LICENCE_SHOP_SIGNING_KEY?.includes('BEGIN PRIVATE KEY') ||
      !fingerprint(env.LICENCE_SIGNING_KEY) || !pub || pub !== fingerprint(env.LICENCE_SHOP_SIGNING_KEY) ||
      pub === fingerprint(issuer) || pub === fingerprint(env.LICENCE_SIGNING_KEY)) return off;
  const result = { available: true, provider, price, currency };
  if (provider === 'lemon' && /^\d+$/.test(product)) result.checkout = env.LEMON_CHECKOUT;
  else if (provider !== 'paddle' || !/^pri_[a-z0-9]+$/.test(product) ||
      !/^live_[a-zA-Z0-9]+$/.test(env.PADDLE_CLIENT_TOKEN)) return off;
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
  const hmac = createHmac('sha256', env.LICENCE_WEBHOOK_SECRET);
  let signatures = [request.headers.get('x-signature') || ''];
  if (env.SHOP_PROVIDER === 'paddle') {
    const parts = (request.headers.get('paddle-signature') || '').split(';').map(s => s.trim());
    const ts = parts.find(p => p.startsWith('ts='))?.slice(3);
    if (!/^\d{10}$/.test(ts) || Math.abs(Math.floor(time / 1000) - Number(ts)) > 5) return false;
    hmac.update(ts + ':');
    signatures = parts.filter(p => p.startsWith('h1=')).map(p => p.slice(3));
  }
  const digest = hmac.update(raw).digest();
  return signatures.some(sig => /^[a-f\d]{64}$/i.test(sig) && timingSafeEqual(digest, Buffer.from(sig, 'hex')));
}

function lemon({ meta, data }, product) {
  const attrs = data?.attributes;
  if (data?.type !== 'orders' || attrs?.test_mode !== false) return;
  if (meta?.event_name === 'order_refunded') return { id: data.id, refund: true };
  if (meta?.event_name === 'order_created' && attrs.status === 'paid' && !attrs.refunded &&
      String(attrs.first_order_item?.variant_id) === product) return { id: data.id, purchase: meta.custom_data?.purchase };
}

function paddle({ event_type: event, data }, product) {
  if (['adjustment.created', 'adjustment.updated'].includes(event) &&
      ['refund', 'chargeback'].includes(data?.action) && data.status === 'approved') {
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
  const { id, purchase, refund } = (provider === 'lemon' ? lemon : paddle)(event || {}, product) || {};
  if (typeof id !== 'string' || !id || id.length > 128) return 200;
  if (refund) {
    await db.prepare(`INSERT INTO orders (provider, order_id, state, created, refunded)
      VALUES (?, ?, 'refunded', ?, ?) ON CONFLICT(provider, order_id) DO UPDATE SET
      state = 'refunded', refunded = excluded.refunded WHERE orders.refunded IS NULL`).bind(provider, id, time, time).run();
  } else if (isHash(purchase)) {
    await db.prepare(`INSERT INTO orders (provider, order_id, purchase, key_id, state, created)
      VALUES (?, ?, ?, ?, 'paid', ?) ON CONFLICT DO NOTHING`)
      .bind(provider, id, purchase, hash(orderKey(provider, id, purchase)), time).run();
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
