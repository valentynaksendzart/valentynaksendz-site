-- Postcard sets: several cards in one gift box, sold as one product with its own SKU (VK-S-0001).
-- Mirrored in lib/schema.js, which creates it automatically.
CREATE TABLE IF NOT EXISTS card_sets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  sku         TEXT UNIQUE,
  title       TEXT NOT NULL DEFAULT '',
  theme       TEXT NOT NULL DEFAULT 'mix',
  card_count  INTEGER,
  cards       TEXT NOT NULL DEFAULT '[]',
  photos      TEXT NOT NULL DEFAULT '[]',
  description TEXT NOT NULL DEFAULT '',
  price_p     INTEGER,
  weight_g    INTEGER,
  ship        TEXT NOT NULL DEFAULT 'large_letter',
  stock       INTEGER NOT NULL DEFAULT 0,
  sold        INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','available')),
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
