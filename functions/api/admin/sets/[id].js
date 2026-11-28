import { json, err, rowToSet, cleanSet } from '../../../../lib/util.js';
import { ensureSchema } from '../../../../lib/schema.js';

const load = (env, id) => env.DB.prepare('SELECT * FROM card_sets WHERE id = ?').bind(id).first();

export const onRequestGet = async ({ env, params }) => {
  await ensureSchema(env);
  const s = await load(env, params.id);
  return s ? json({ set: rowToSet(s) }) : err(404, 'Набор не найден');
};

export const onRequestPut = async ({ env, params, request }) => {
  await ensureSchema(env);
  const old = await load(env, params.id);
  if (!old) return err(404, 'Набор не найден');
  const body = await request.json().catch(() => null);
  if (!body) return err(400, 'Пустой запрос');
  const f = cleanSet(body);
  const keys = Object.keys(f);
  if (keys.length) {
    const sql = `UPDATE card_sets SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`;
    await env.DB.prepare(sql).bind(...keys.map((k) => f[k]), params.id).run();
  }
  // Remove files of box photos that were taken off the set.
  if ('photos' in f) {
    const keep = new Set(JSON.parse(f.photos).flatMap((p) => [p.orig, p.large, p.thumb]));
    const gone = JSON.parse(old.photos || '[]').flatMap((p) => [p.orig, p.large, p.thumb]).filter((k) => k && !keep.has(k));
    if (gone.length) await env.PHOTOS.delete(gone);
  }
  return json({ set: rowToSet(await load(env, params.id)) });
};

// Deletes the set and its box photos.
export const onRequestDelete = async ({ env, params }) => {
  const s = await load(env, params.id);
  if (s) {
    const keys = rowToSet(s).photos.flatMap((p) => [p.orig, p.large, p.thumb]).filter(Boolean);
    if (keys.length) await env.PHOTOS.delete(keys).catch(() => {});
    await env.DB.prepare('DELETE FROM card_sets WHERE id = ?').bind(params.id).run();
  }
  return json({ ok: true });
};
