// Apple Pay / Google Pay button on a painting page (Stripe Express Checkout Element).
// Same money flow as /api/checkout: a DIRECT charge on the artist's connected account with the
// platform's 3% fee on the product price only, the same order row, hold and webhook.
// The difference: the buyer never leaves the page. The wallet sheet asks for the delivery address,
// we price delivery for that country, and the payment is confirmed with Touch ID / Face ID.
//
// GET  /api/express?sku=VK-O-0001[&test=1]  -> what the button needs (publishable key, price, delivery per country)
// POST /api/express { sku, country, amount, test, hold, email, name, phone, address }  -> { clientSecret, pi, hold }
//
// Needs, besides the /api/checkout secrets: STRIPE_PUBLISHABLE_KEY (pk_test_... / pk_live_... of the PLATFORM account).
import { json, err } from '../../lib/util.js';
import { ensureSchema } from '../../lib/schema.js';
import { SITE_TITLE } from '../../lib/site.js';
import { ZONES, SHIPPING, CURRENCY, findItem, shippingFor, shippingName, fee, holdUntil, reserveOrder, zoneOfCountry, ensureWalletDomain, stripe, configured, testMode } from '../../lib/shop.js';

const HOLD_MIN = 15; // the wallet sheet is quick; a stuck attempt frees the painting after 15 minutes

const ready = (env) => configured(env) && /^pk_(test|live)_/.test(env.STRIPE_PUBLISHABLE_KEY || '')
  // test secret key with live publishable key (or the other way round) would never work
  && String(env.STRIPE_PUBLISHABLE_KEY).startsWith(testMode(env) ? 'pk_test_' : 'pk_live_');

export const onRequestGet = async ({ request, env, waitUntil }) => {
  const url = new URL(request.url);
  if (!ready(env)) return err(503, 'off');
  if (testMode(env) && url.searchParams.get('test') !== '1') return err(503, 'off');
  await ensureSchema(env);
  const item = await findItem(env, String(url.searchParams.get('sku') || '').toUpperCase(), url.origin);
  if (item.error) return err(item.status, item.error);
  if (item.kind !== 'painting') return err(404, 'Unknown item'); // cards keep the normal Buy button (they need a quantity)
  waitUntil(ensureWalletDomain(env, url.hostname));
  const ship = {}, countries = {};
  for (const z of Object.keys(ZONES)) {
    if (!SHIPPING[z]) continue;
    ship[z] = { amount: shippingFor(item, z, 1), name: shippingName(item, z) };
    for (const c of ZONES[z].countries) countries[c] = z;
  }
  return json({
    pk: env.STRIPE_PUBLISHABLE_KEY, account: env.STRIPE_CONNECT_ACCOUNT_ID, currency: CURRENCY,
    sku: item.sku, name: item.name, amount: item.unit, ship, countries,
  }, 200, { 'cache-control': 'no-store' });
};

export const onRequestPost = async ({ request, env }) => {
  const origin = new URL(request.url).origin;
  const o = request.headers.get('origin');
  if (o && o !== origin) return err(403, 'Bad origin');
  if (!ready(env)) return err(503, 'off');
  const b = await request.json().catch(() => ({}));
  if (testMode(env) && b.test !== true) return err(503, 'off');
  const zone = zoneOfCountry(b.country);
  if (!zone) return err(400, 'Sorry, I cannot deliver to this country yet. Please write to me.');

  await ensureSchema(env);
  const item = await findItem(env, String(b.sku || '').toUpperCase(), origin);
  if (item.error) return err(item.status, item.error);
  if (item.kind !== 'painting') return err(404, 'Unknown item');
  const product = item.unit;
  const shipping = shippingFor(item, zone, 1);
  const total = product + shipping;
  // The buyer approved an amount in the Apple Pay / Google Pay sheet. Never charge anything else.
  if (Number(b.amount) !== total) return err(409, 'The price has changed. Please reload the page and try again.');
  const appFee = fee(product);

  const a = b.address && typeof b.address === 'object' ? b.address : {};
  const str = (v, n = 200) => (typeof v === 'string' ? v.trim().slice(0, n) : '') || undefined;
  const address = {
    line1: str(a.line1), line2: str(a.line2), city: str(a.city), state: str(a.state),
    postal_code: str(a.postal_code, 20), country: String(b.country).toUpperCase(),
  };
  const name = str(b.name), email = str(b.email), phone = str(b.phone, 40);

  const r = await reserveOrder(env, {
    item, qty: 1, zone, product, shipping, appFee, hold: b.hold, until: holdUntil(HOLD_MIN),
    extra: { email, name, phone, address: JSON.stringify({ name: name || '', ...address }) },
  });
  if (r.error) return err(409, r.error);

  const meta = { order_id: String(r.orderId), sku: item.sku, via: 'wallet' };
  try {
    const pi = await stripe(env, 'POST', 'payment_intents', {
      amount: total,
      currency: CURRENCY,
      automatic_payment_methods: { enabled: 'true' },
      application_fee_amount: appFee, // 3% of the product price only
      description: `${SITE_TITLE}: ${item.name} (${item.sku}), delivery to ${ZONES[zone].name}`,
      receipt_email: email,
      // No `shipping` here: the wallet sends the delivery address itself when the buyer confirms, and Stripe refuses
      // a publishable-key confirm that tries to change shipping set by the secret key. The address is saved in the order row.
      metadata: meta,
    }, { account: env.STRIPE_CONNECT_ACCOUNT_ID, idem: `express-${r.orderId}` });
    await env.DB.prepare("UPDATE orders SET payment_intent = ?, updated_at = datetime('now') WHERE id = ?").bind(pi.id, r.orderId).run();
    return json({ clientSecret: pi.client_secret, pi: pi.id, hold: r.token }, 200, { 'cache-control': 'no-store' });
  } catch (e) {
    await env.DB.prepare("UPDATE orders SET status = 'failed', updated_at = datetime('now') WHERE id = ?").bind(r.orderId).run();
    console.log('express failed', e.status, e.message);
    return err(502, 'The payment could not be started. Please try again in a minute, or write to me.');
  }
};
