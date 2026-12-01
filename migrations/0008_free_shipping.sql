-- Per-painting "free delivery" switch (admin: «Доставка бесплатная»). 1 = checkout adds £0 delivery.
-- lib/schema.js adds it automatically to an existing table, so running this by hand is optional.
ALTER TABLE paintings ADD COLUMN free_shipping INTEGER NOT NULL DEFAULT 0;
