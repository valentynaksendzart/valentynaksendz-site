-- Online orders paid through Stripe Checkout (one item per order: a painting, a card or a card set).
-- Mirrored in lib/schema.js, which creates it automatically. Amounts in pence (GBP).
CREATE TABLE IF NOT EXISTS orders (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id    TEXT UNIQUE,
  status        TEXT NOT NULL DEFAULT 'pending',
  sku           TEXT NOT NULL,
  kind          TEXT NOT NULL,
  item_id       INTEGER NOT NULL,
  item_name     TEXT NOT NULL DEFAULT '',
  qty           INTEGER NOT NULL DEFAULT 1,
  zone          TEXT NOT NULL DEFAULT '',
  currency      TEXT NOT NULL DEFAULT 'gbp',
  product_p     INTEGER NOT NULL DEFAULT 0,
  shipping_p    INTEGER NOT NULL DEFAULT 0,
  fee_p         INTEGER NOT NULL DEFAULT 0,
  total_p       INTEGER,
  refunded_p    INTEGER NOT NULL DEFAULT 0,
  email         TEXT,
  name          TEXT,
  phone         TEXT,
  address       TEXT,
  hold_token    TEXT,
  payment_intent TEXT,
  livemode      INTEGER NOT NULL DEFAULT 0,
  expires_at    TEXT,
  paid_at       TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS orders_sku ON orders(sku, status);
CREATE INDEX IF NOT EXISTS orders_pi ON orders(payment_intent);
