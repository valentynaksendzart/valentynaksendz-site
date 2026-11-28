import { json, rowToSet, cleanSet, setSku } from '../../../../lib/util.js';
import { ensureSchema } from '../../../../lib/schema.js';

// All postcard sets, for the admin home.
export const onRequestGet = async ({ env }) => {
  await ensureSchema(env);
  const { results } = await env.DB.prepare('SELECT * FROM card_sets ORDER BY sort ASC, id DESC').all();
  return json({ sets: results.map(rowToSet) });
};

// Creates an empty draft set and gives it its SKU (VK-S-0001). Everything else is filled in later.
export const onRequestPost = async ({ env, request }) => {
  await ensureSchema(env);
  const f = cleanSet((await request.json().catch(() => ({}))) || {});
  const row = await env.DB.prepare("INSERT INTO card_sets (title, theme, status) VALUES (?, ?, 'draft') RETURNING id")
    .bind(f.title ?? '', f.theme ?? 'mix').first();
  const s = await env.DB.prepare('UPDATE card_sets SET sku = ? WHERE id = ? RETURNING *').bind(setSku(row.id), row.id).first();
  return json({ set: rowToSet(s) }, 201);
};
