// POST /api/stripe/webhook  — Stripe Connect webhook ("events on connected accounts").
// Events used:
//   checkout.session.completed               paid by card -> order paid, painting sold / card counted
//   checkout.session.async_payment_succeeded  same, for slower payment methods
//   checkout.session.async_payment_failed     order failed, the painting is free again
//   checkout.session.expired                  buyer left the payment page, the painting is free again
//   charge.refunded                           order refunded; the platform gives back its 3% for the refunded part
//   payment_intent.succeeded                  Apple Pay / Google Pay button (/api/express): order paid, painting sold
//   payment_intent.payment_failed             Apple Pay / Google Pay payment declined: the painting is free again
import { json, err } from '../../../lib/util.js';
import { ensureSchema } from '../../../lib/schema.js';
import { stripe, verifySignature, FEE_RATE } from '../../../lib/shop.js';

export const onRequestPost = async ({ request, env }) => {
  const body = await request.text();
  if (!(await verifySignature(body, request.headers.get('stripe-signature'), env.STRIPE_WEBHOOK_SECRET))) return err(400, 'Bad signature');
  const event = JSON.parse(body);
  // Only the artist's own account (a platform may later have several artists).
  if (env.STRIPE_CONNECT_ACCOUNT_ID && event.account && event.account !== env.STRIPE_CONNECT_ACCOUNT_ID) return json({ ignored: 'other account' });
  await ensureSchema(env);
  const obj = event.data && event.data.object;
  try {
    switch (event.type) {
      case 'checkout.session.completed':
        if (obj.payment_status === 'paid' || obj.payment_status === 'no_payment_required') await fulfil(env, obj);
        else await setStatus(env, obj.id, 'processing', ['pending']);
        break;
      case 'checkout.session.async_payment_succeeded':
        await fulfil(env, obj);
        break;
      case 'checkout.session.async_payment_failed':
        await setStatus(env, obj.id, 'failed', ['pending', 'processing']);
        break;
      case 'checkout.session.expired':
        await setStatus(env, obj.id, 'expired', ['pending']);
        break;
      // Only orders from the Apple Pay / Google Pay button: Checkout orders are handled by the session events above.
      case 'payment_intent.succeeded':
        await fulfilIntent(env, obj);
        break;
      case 'payment_intent.payment_failed':
      case 'payment_intent.canceled':
        await env.DB.prepare("UPDATE orders SET status = 'failed', updated_at = datetime('now') WHERE payment_intent = ? AND session_id IS NULL AND status = 'pending'").bind(obj.id).run();
        break;
      case 'charge.refunded':
        await refunded(env, obj);
        break;
    }
  } catch (e) {
    console.log('webhook error', event.type, e.message);
    return err(500, 'Retry later'); // Stripe will send the event again
  }
  return json({ received: true });
};

const setStatus = (env, sessionId, status, from) =>
  env.DB.prepare(`UPDATE orders SET status = ?, updated_at = datetime('now') WHERE session_id = ? AND status IN (${from.map(() => '?').join(',')})`)
    .bind(status, sessionId, ...from).run();

async function fulfil(env, s) {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE session_id = ?').bind(s.id).first();
  if (!order) return console.log('no order for session', s.id);
  const cd = s.customer_details || {};
  const ship = (s.collected_information && s.collected_information.shipping_details) || s.shipping_details || {};
  const address = ship.address ? JSON.stringify({ name: ship.name || cd.name || '', ...ship.address }) : null;
  // Mark paid once: if Stripe sends the event twice, the second time changes nothing.
  const r = await env.DB.prepare(
    `UPDATE orders SET status = 'paid', paid_at = datetime('now'), updated_at = datetime('now'),
       email = ?, name = ?, phone = ?, address = ?, payment_intent = ?, total_p = ?, shipping_p = COALESCE(?, shipping_p)
     WHERE id = ? AND status IN ('pending', 'processing', 'expired')`
  ).bind(cd.email || null, ship.name || cd.name || null, cd.phone || null, address, s.payment_intent || null,
    s.amount_total ?? null, s.total_details ? s.total_details.amount_shipping : null, order.id).run();
  if (r.meta && r.meta.changes) await markSold(env, order);
}

// Apple Pay / Google Pay: buyer, address and amounts were saved when the payment started.
async function fulfilIntent(env, pi) {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE payment_intent = ? AND session_id IS NULL').bind(pi.id).first();
  if (!order) return; // a Checkout payment, or not from this site
  const r = await env.DB.prepare(
    `UPDATE orders SET status = 'paid', paid_at = datetime('now'), updated_at = datetime('now'), total_p = ?
     WHERE id = ? AND status IN ('pending', 'processing', 'expired', 'failed')`
  ).bind(pi.amount_received ?? pi.amount, order.id).run();
  if (r.meta && r.meta.changes) await markSold(env, order);
}

async function markSold(env, order) {
  if (order.kind === 'painting') {
    // Same as the admin button "Отметить как продано": status sold, date, price for the stats.
    await env.DB.prepare(
      "UPDATE paintings SET status = 'sold', sold_at = ?, sold_price = ?, updated_at = datetime('now') WHERE id = ?"
    ).bind(new Date().toISOString(), Math.round(order.product_p / 100), order.item_id).run();
  } else {
    const table = order.kind === 'set' ? 'card_sets' : 'products';
    await env.DB.prepare(`UPDATE ${table} SET sold = MIN(stock, sold + ?), updated_at = datetime('now') WHERE id = ?`).bind(order.qty, order.item_id).run();
  }
}

// A refund made by the artist on her Stripe account. With direct charges Stripe does not give the
// platform's fee back by itself, so the platform refunds 3% of the refunded amount (never more than
// it took). Delivery refunded on top of the product price is capped by that limit too.
async function refunded(env, ch) {
  const order = ch.payment_intent
    ? await env.DB.prepare('SELECT * FROM orders WHERE payment_intent = ?').bind(ch.payment_intent).first()
    : null;
  if (order) {
    const full = ch.amount_refunded >= ch.amount;
    await env.DB.prepare("UPDATE orders SET status = ?, refunded_p = ?, updated_at = datetime('now') WHERE id = ?")
      .bind(full ? 'refunded' : 'partly_refunded', ch.amount_refunded, order.id).run();
  }
  const feeId = typeof ch.application_fee === 'string' ? ch.application_fee : ch.application_fee && ch.application_fee.id;
  if (!feeId) return;
  const f = await stripe(env, 'GET', `application_fees/${feeId}`); // platform object: no Stripe-Account header
  const target = Math.min(f.amount, Math.round(Math.min(ch.amount_refunded, order ? order.product_p : ch.amount_refunded) * FEE_RATE));
  const give = target - f.amount_refunded;
  if (give > 0) await stripe(env, 'POST', `application_fees/${feeId}/refunds`, { amount: give }, { idem: `fee-refund-${feeId}-${target}` });
}
