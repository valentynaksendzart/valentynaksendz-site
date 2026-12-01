// POST /api/checkout  { sku, zone, qty, test }  ->  { url }  (Stripe Checkout page on the artist's account)
// Creates a pending order, then a Checkout Session as a DIRECT charge on the connected account,
// with the platform's 3% fee on the product price only.
import { json, err } from '../../lib/util.js';
import { ensureSchema } from '../../lib/schema.js';
import { SITE_TITLE } from '../../lib/site.js';
import { ZONES, SHIPPING, CURRENCY, findItem, shippingFor, fee, holdUntil, stripe, configured, testMode } from '../../lib/shop.js';

export const onRequestPost = async ({ request, env }) => {
  const origin = new URL(request.url).origin;
  const o = request.headers.get('origin');
  if (o && o !== origin) return err(403, 'Bad origin');
  if (!configured(env)) return err(503, 'off');
  const b = await request.json().catch(() => ({}));
  // While Stripe is in test mode only people who opened the site with ?checkout=test can pay,
  // so a stranger cannot "buy" a real painting with a test card.
  if (testMode(env) && b.test !== true) return err(503, 'off');
  const zone = String(b.zone || '');
  if (!ZONES[zone] || !SHIPPING[zone]) return err(400, 'Please choose where to send it.');

  await ensureSchema(env);
  const item = await findItem(env, String(b.sku || '').toUpperCase(), origin);
  if (item.error) return err(item.status, item.error);
  const qty = Math.max(1, Math.min(item.maxQty, Math.round(Number(b.qty) || 1)));

  const product = item.unit * qty;
  const shipping = shippingFor(item, zone, qty);
  const appFee = fee(product);
  // The same buyer coming back from the payment page (Back button) gets a fresh page at once:
  // their earlier unpaid session is closed instead of holding the painting for 30 minutes.
  const hold = typeof b.hold === 'string' && /^[a-f0-9]{32}$/.test(b.hold) ? b.hold : null;
  if (hold) {
    const prev = await env.DB.prepare("SELECT id, session_id FROM orders WHERE sku = ? AND hold_token = ? AND status = 'pending'").bind(item.sku, hold).first();
    if (prev) {
      if (prev.session_id) await stripe(env, 'POST', `checkout/sessions/${prev.session_id}/expire`, {}, { account: env.STRIPE_CONNECT_ACCOUNT_ID }).catch(() => {});
      await env.DB.prepare("UPDATE orders SET status = 'expired', updated_at = datetime('now') WHERE id = ? AND status = 'pending'").bind(prev.id).run();
    }
  }
  const token = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const until = holdUntil();
  const now = new Date().toISOString();

  // One original = one buyer: refuse while someone else is on the payment page for it.
  // INSERT ... WHERE NOT EXISTS keeps two buyers from slipping in at the same moment.
  const ins = await env.DB.prepare(
    `INSERT INTO orders (sku, kind, item_id, item_name, qty, zone, currency, product_p, shipping_p, fee_p, livemode, expires_at, hold_token)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?14
     WHERE ?2 != 'painting' OR NOT EXISTS (
       SELECT 1 FROM orders WHERE sku = ?1 AND (status = 'processing' OR (status = 'pending' AND expires_at > ?13)))
     RETURNING id`
  ).bind(item.sku, item.kind, item.id, item.name, qty, zone, CURRENCY, product, shipping, appFee, testMode(env) ? 0 : 1, until.toISOString(), now, token).first();
  if (!ins) return err(409, 'Someone is buying this painting right now. If they don’t finish, it will be available again in about 30 minutes.');
  const orderId = ins.id;

  const meta = { order_id: String(orderId), sku: item.sku };
  try {
    const session = await stripe(env, 'POST', 'checkout/sessions', {
      mode: 'payment',
      client_reference_id: String(orderId),
      line_items: [{
        quantity: qty,
        price_data: {
          currency: CURRENCY,
          unit_amount: item.unit,
          product_data: { name: item.name, description: item.description || undefined, images: item.image ? [item.image] : undefined, metadata: { sku: item.sku } },
        },
      }],
      shipping_address_collection: { allowed_countries: ZONES[zone].countries },
      shipping_options: [{
        shipping_rate_data: {
          type: 'fixed_amount',
          display_name: item.kind === 'painting' ? `Insured, tracked delivery to ${ZONES[zone].name}` : `Tracked delivery to ${ZONES[zone].name}`,
          fixed_amount: { amount: shipping, currency: CURRENCY },
        },
      }],
      phone_number_collection: { enabled: item.kind === 'painting' }, // the courier needs a phone number for a painting
      payment_intent_data: {
        application_fee_amount: appFee, // 3% of the product price only
        description: `${SITE_TITLE}: ${item.name}${qty > 1 ? ' × ' + qty : ''} (${item.sku})`,
        metadata: meta,
      },
      metadata: meta,
      expires_at: Math.floor(until.getTime() / 1000),
      success_url: `${origin}/?order={CHECKOUT_SESSION_ID}#thanks`,
      cancel_url: `${origin}/#${item.back}`,
    }, { account: env.STRIPE_CONNECT_ACCOUNT_ID, idem: `checkout-${orderId}` });

    await env.DB.prepare("UPDATE orders SET session_id = ?, updated_at = datetime('now') WHERE id = ?").bind(session.id, orderId).run();
    return json({ url: session.url, hold: token }, 200, { 'cache-control': 'no-store' });
  } catch (e) {
    await env.DB.prepare("UPDATE orders SET status = 'failed', updated_at = datetime('now') WHERE id = ?").bind(orderId).run();
    console.log('checkout failed', e.status, e.message);
    return err(502, 'The payment page could not be opened. Please try again in a minute, or write to me.');
  }
};

// GET /api/checkout?session=cs_...  ->  { status, item, qty }  (for the thank-you page; no personal data)
export const onRequestGet = async ({ request, env }) => {
  const id = new URL(request.url).searchParams.get('session') || '';
  if (!/^cs_[A-Za-z0-9_]{10,200}$/.test(id)) return err(404, 'Unknown order');
  await ensureSchema(env);
  const o = await env.DB.prepare('SELECT status, item_name, qty FROM orders WHERE session_id = ?').bind(id).first();
  if (!o) return err(404, 'Unknown order');
  return json({ status: o.status, item: o.item_name, qty: o.qty }, 200, { 'cache-control': 'no-store' });
};
