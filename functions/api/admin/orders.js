import { json } from '../../../lib/util.js';

// Orders paid on the site (newest first). Pending/expired checkouts are left out.
export const onRequestGet = async ({ env }) => {
  const { results } = await env.DB.prepare(
    `SELECT id, status, sku, kind, item_name, qty, product_p, shipping_p, total_p, refunded_p, email, name, phone, address, livemode, paid_at, created_at
     FROM orders WHERE status IN ('paid', 'processing', 'refunded', 'partly_refunded') ORDER BY id DESC LIMIT 50`
  ).all();
  return json({ orders: results.map((o) => ({ ...o, address: o.address ? JSON.parse(o.address) : null })) });
};
