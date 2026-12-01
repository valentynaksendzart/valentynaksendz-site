// Online shop: what can be bought, delivery prices and the Stripe calls.
// Магазин: что продаётся, цены доставки и запросы к Stripe.
//
// Payments: Stripe Connect Standard with DIRECT charges. The Checkout Session is created ON the
// artist's own Stripe account (header Stripe-Account), the money lands there, and the platform
// (website maker) takes an application fee of 3% of the PRODUCT price only (never of delivery).
// Keys come from Cloudflare Pages secrets, never from the repo:
//   STRIPE_SECRET_KEY          platform secret key (sk_test_... first, sk_live_... later)
//   STRIPE_WEBHOOK_SECRET      signing secret of the Connect webhook endpoint (whsec_...)
//   STRIPE_CONNECT_ACCOUNT_ID  the artist's connected account (acct_...)
import { paintingSku, cardSku } from './util.js';

export const CURRENCY = 'gbp';
export const FEE_RATE = 0.03; // 3% of the product price; delivery and insurance are not counted
const STRIPE_VERSION = '2024-06-20';
const HOLD_MIN = 31; // a painting is held for a buyer while they pay (Stripe needs at least 30 minutes)

// ---------------- Delivery ----------------
// Zones match `countries` in site.config.js (the "Shipping to" list on a painting page).
// Each zone lists the countries Stripe lets the buyer type as the delivery address.
const EU = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];
const ASIA = ['CN', 'HK', 'MO', 'TW', 'KR', 'SG', 'MY', 'TH', 'VN', 'PH', 'ID', 'IN', 'AE', 'QA', 'SA', 'IL', 'KW', 'BH', 'OM'];
export const ZONES = {
  uk: { name: 'United Kingdom', countries: ['GB', 'IM', 'JE', 'GG'] },
  eu: { name: 'Europe (EU)', countries: EU },
  us: { name: 'United States', countries: ['US'] },
  ca: { name: 'Canada', countries: ['CA'] },
  jp: { name: 'Japan', countries: ['JP'] },
  asia: { name: 'Asia', countries: ASIA },
  au: { name: 'Australia', countries: ['AU'] },
  nz: { name: 'New Zealand', countries: ['NZ'] },
};

// Delivery prices in pence, insured and tracked. ALL NUMBERS ARE PLACEHOLDERS (TBC by Valentyna).
// Цены доставки в пенсах, со страховкой и трекингом. ВСЕ ЦИФРЫ ПРИМЕРНЫЕ, Валентина должна подтвердить.
//   S = longest side up to 50 cm, M = up to 90 cm, L = bigger (a diptych counts all canvases side by side)
//   card = one or a few greeting cards (large letter), set = a box of cards (small parcel)
export const SHIPPING = {
  uk: { S: 2500, M: 3500, L: 5000, card: 250, set: 450 },
  eu: { S: 6000, M: 8000, L: 12000, card: 500, set: 950 },
  us: { S: 8000, M: 11000, L: 16000, card: 600, set: 1200 },
  ca: { S: 8000, M: 11000, L: 16000, card: 600, set: 1200 },
  jp: { S: 9000, M: 12000, L: 18000, card: 600, set: 1200 },
  asia: { S: 9000, M: 12000, L: 18000, card: 600, set: 1200 },
  au: { S: 10000, M: 14000, L: 20000, card: 650, set: 1300 },
  nz: { S: 10000, M: 14000, L: 20000, card: 650, set: 1300 },
};

const sizeClass = (p) => {
  const panels = p.panels > 1 ? p.panels : 1;
  const gap = panels > 1 ? (p.gap_cm ?? 5) : 0;
  const w = (p.width_cm || 0) * panels + gap * (panels - 1);
  const side = Math.max(w, p.height_cm || 0);
  if (!side) return 'M';
  return side <= 50 ? 'S' : side <= 90 ? 'M' : 'L';
};

// Name of the delivery line the buyer sees in Stripe / Apple Pay.
export const shippingName = (item, zone) =>
  `${item.freeShip ? 'Free' : item.kind === 'painting' ? 'Insured, tracked' : 'Tracked'} delivery to ${ZONES[zone].name}`;

export const fee = (productPence) => Math.round(productPence * FEE_RATE);

// ---------------- What is being bought ----------------
// SKUs: original VK-O-0001, card VK-C-0001, card set VK-S-0001 (number = database id).
const photoUrl = (origin, photos) => {
  try {
    const p = JSON.parse(photos || '[]').find((x) => x.kind !== 'back');
    return p && p.large ? `${origin}/img/${p.large}` : null;
  } catch {
    return null;
  }
};

// Returns { kind, id, sku, name, description, unit (pence), maxQty, ship, freeShip, image, back } or { error, status }.
export async function findItem(env, sku, origin) {
  const m = /^[A-Z]{1,4}-([OCS])-(\d{1,8})$/.exec(String(sku || ''));
  if (!m) return { status: 404, error: 'Unknown item' };
  const id = Number(m[2]);
  if (m[1] === 'O') {
    const p = await env.DB.prepare('SELECT * FROM paintings WHERE id = ?').bind(id).first();
    if (!p || p.status === 'draft') return { status: 404, error: 'Unknown item' };
    if (p.status !== 'available') return { status: 409, error: 'This painting has already been sold.' };
    if (!(p.price > 0)) return { status: 409, error: 'This painting has no price yet. Please write to me about it.' };
    const size = p.width_cm && p.height_cm ? `${p.width_cm} × ${p.height_cm} cm` : '';
    return {
      kind: 'painting', id, sku: paintingSku(id), name: `${p.title || 'Painting'} (original)`,
      description: [p.panels > 1 ? `${p.panels} canvases, each ${size}` : size, `${p.medium} on ${String(p.support).toLowerCase()}`].filter(Boolean).join(', '),
      unit: p.price * 100, maxQty: 1, ship: sizeClass(p), freeShip: p.free_shipping === 1, image: photoUrl(origin, p.photos), back: 'p-' + (p.slug || p.id), // the site's address of a painting is #p-<slug>
    };
  }
  if (m[1] === 'C') {
    const c = await env.DB.prepare(
      "SELECT c.*, p.title, p.photos, p.slug, p.status AS pstatus FROM products c JOIN paintings p ON p.id = c.painting_id WHERE c.id = ? AND c.kind = 'card'"
    ).bind(id).first();
    if (!c || c.status !== 'available' || c.pstatus === 'draft' || !(c.price_p > 0)) return { status: 404, error: 'Unknown item' };
    const left = Math.max(0, c.stock - c.sold);
    if (!left) return { status: 409, error: 'Sorry, this card is sold out.' };
    return {
      kind: 'card', id, sku: c.sku || cardSku(id), name: `Greeting card: ${c.title || 'painting'}`, description: c.format || 'Greeting card',
      unit: c.price_p, maxQty: Math.min(left, 20), ship: 'card', image: photoUrl(origin, c.photos), back: 'cards',
    };
  }
  // Postcard sets live in the card_sets table (added by the card sets feature); without it there are none.
  const s = await env.DB.prepare("SELECT * FROM card_sets WHERE id = ?").bind(id).first().catch(() => null);
  if (!s || s.status !== 'available' || !(s.price_p > 0)) return { status: 404, error: 'Unknown item' };
  const left = Math.max(0, s.stock - s.sold);
  if (!left) return { status: 409, error: 'Sorry, this set is sold out.' };
  return {
    kind: 'set', id, sku: s.sku || sku, name: s.title || 'Postcard set', description: s.card_count ? `${s.card_count} postcards in a gift box` : 'Postcards in a gift box',
    unit: s.price_p, maxQty: Math.min(left, 10), ship: 'set', image: photoUrl(origin, s.photos), back: 's-' + s.id,
  };
}

// Delivery for one order: one parcel for a painting; cards and sets: first item full price, each extra +50%.
// A painting marked «Доставка бесплатная» in the admin ships free everywhere.
export function shippingFor(item, zone, qty) {
  if (item.freeShip) return 0;
  const base = SHIPPING[zone][item.ship];
  return qty > 1 ? base + Math.round(base * 0.5) * (qty - 1) : base;
}

export const holdUntil = (min = HOLD_MIN) => new Date(Date.now() + min * 60000);

// Makes a pending order and holds the item for this buyer until `until`.
// The same buyer coming back (Back button, or a second try with Apple Pay) sends their hold token:
// their earlier unpaid attempt is closed at once instead of holding the painting.
// One original = one buyer: INSERT ... WHERE NOT EXISTS refuses while someone else is paying,
// and keeps two buyers from slipping in at the same moment.
// Returns { orderId, token, until } or { error }.
export async function reserveOrder(env, { item, qty, zone, product, shipping, appFee, hold, until, extra = {} }) {
  hold = typeof hold === 'string' && /^[a-f0-9]{32}$/.test(hold) ? hold : null;
  if (hold) {
    const prev = await env.DB.prepare("SELECT id, session_id, payment_intent FROM orders WHERE sku = ? AND hold_token = ? AND status = 'pending'").bind(item.sku, hold).first();
    if (prev) {
      if (prev.session_id) await stripe(env, 'POST', `checkout/sessions/${prev.session_id}/expire`, {}, { account: env.STRIPE_CONNECT_ACCOUNT_ID }).catch(() => {});
      else if (prev.payment_intent) await stripe(env, 'POST', `payment_intents/${prev.payment_intent}/cancel`, {}, { account: env.STRIPE_CONNECT_ACCOUNT_ID }).catch(() => {});
      // If that earlier payment did go through after all, the webhook still marks it paid (it accepts 'expired').
      await env.DB.prepare("UPDATE orders SET status = 'expired', updated_at = datetime('now') WHERE id = ? AND status = 'pending'").bind(prev.id).run();
    }
  }
  const token = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const now = new Date().toISOString();
  const ins = await env.DB.prepare(
    `INSERT INTO orders (sku, kind, item_id, item_name, qty, zone, currency, product_p, shipping_p, fee_p, livemode, expires_at, hold_token, email, name, phone, address)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?14, ?15, ?16, ?17, ?18
     WHERE ?2 != 'painting' OR NOT EXISTS (
       SELECT 1 FROM orders WHERE sku = ?1 AND (status = 'processing' OR (status = 'pending' AND expires_at > ?13)))
     RETURNING id`
  ).bind(item.sku, item.kind, item.id, item.name, qty, zone, CURRENCY, product, shipping, appFee, testMode(env) ? 0 : 1, until.toISOString(), now, token,
    extra.email || null, extra.name || null, extra.phone || null, extra.address || null).first();
  if (!ins) return { error: 'Someone is buying this painting right now. If they don’t finish, it will be available again in about 30 minutes.' };
  return { orderId: ins.id, token, until };
}

// Which delivery zone a country (ISO code, e.g. "FR") belongs to; null = we do not deliver there.
export const zoneOfCountry = (cc) => Object.keys(ZONES).find((z) => SHIPPING[z] && ZONES[z].countries.includes(String(cc || '').toUpperCase())) || null;

// Apple Pay / Google Pay need the site's domain registered on the account that takes the money.
// With direct charges that is the artist's connected account, and Stripe allows this only through
// the API (not the Dashboard), so the site registers its own domain the first time the button is needed.
// Each address needs its own entry (valentynaksendz-site.pages.dev, the real domain, www.<domain>).
const registered = new Set();
export async function ensureWalletDomain(env, host) {
  const key = `${testMode(env) ? 't' : 'l'}:${host}`;
  if (registered.has(key) || !/\./.test(host) || /^(localhost|127\.|\[)/.test(host)) return;
  const account = env.STRIPE_CONNECT_ACCOUNT_ID;
  try {
    const list = await stripe(env, 'GET', 'payment_method_domains', { domain_name: host, limit: 1 }, { account });
    const d = list.data && list.data[0];
    if (!d) await stripe(env, 'POST', 'payment_method_domains', { domain_name: host }, { account, idem: `pmd-${key}` });
    else if (!d.enabled) await stripe(env, 'POST', `payment_method_domains/${d.id}`, { enabled: 'true' }, { account });
    else if (d.apple_pay && d.apple_pay.status !== 'active') await stripe(env, 'POST', `payment_method_domains/${d.id}/validate`, {}, { account });
    registered.add(key);
  } catch (e) {
    console.log('payment method domain', host, e.status, e.message);
  }
}

// ---------------- Stripe ----------------
// Form encoding Stripe expects: a[b][0][c]=x
function encode(obj, prefix, out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') encode(v, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(v)}`);
  }
  return out.join('&');
}

// account: the connected account for calls on the artist's account; null for platform calls.
export async function stripe(env, method, path, params, { account, idem } = {}) {
  const headers = { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, 'stripe-version': STRIPE_VERSION };
  if (account) headers['stripe-account'] = account;
  if (idem) headers['idempotency-key'] = idem;
  let url = 'https://api.stripe.com/v1/' + path;
  let body;
  if (method === 'GET') { if (params) url += '?' + encode(params); }
  else { headers['content-type'] = 'application/x-www-form-urlencoded'; body = encode(params || {}); }
  const res = await fetch(url, { method, headers, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error((data.error && data.error.message) || `Stripe ${res.status}`);
    e.status = res.status;
    throw e;
  }
  return data;
}

// Checks the Stripe-Signature header (HMAC-SHA256 of "timestamp.body"), 5-minute tolerance.
export async function verifySignature(body, header, secret) {
  if (!header || !secret) return false;
  const parts = {};
  const v1 = [];
  for (const kv of header.split(',')) {
    const [k, v] = kv.split('=');
    if (k === 't') parts.t = v;
    if (k === 'v1') v1.push(v);
  }
  if (!parts.t || !v1.length || Math.abs(Date.now() / 1000 - Number(parts.t)) > 300) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${parts.t}.${body}`)));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
  return v1.some((s) => s.length === hex.length && timingSafeEqual(s, hex));
}
function timingSafeEqual(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export const testMode = (env) => String(env.STRIPE_SECRET_KEY || '').startsWith('sk_test_');
export const configured = (env) => !!(env.STRIPE_SECRET_KEY && env.STRIPE_CONNECT_ACCOUNT_ID);
