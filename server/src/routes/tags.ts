import { Hono } from 'hono';
import { z } from 'zod';
import type { TagDto } from '../../../shared/types.js';
import { getDb } from '../db/database.js';

export const tagsRouter = new Hono();

function listTags(): TagDto[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT t.id, t.name, t.color, COUNT(tt.transaction_id) AS transaction_count
       FROM tags t
       LEFT JOIN transaction_tags tt ON tt.tag_id = t.id
       GROUP BY t.id
       ORDER BY LOWER(t.name) ASC`,
    )
    .all() as { id: number; name: string; color: string; transaction_count: number }[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    color: r.color,
    transactionCount: r.transaction_count,
  }));
}

tagsRouter.get('/', (c) => {
  return c.json({ tags: listTags() });
});

const tagSchema = z.object({
  name: z.string().trim().min(1).max(60),
  color: z.string().trim().min(4).max(20).default('#3b82f6'),
});

tagsRouter.post('/', async (c) => {
  const parsed = tagSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: 'Invalid tag payload', details: parsed.error.flatten() }, 400);
  }
  const db = getDb();
  try {
    const info = db
      .prepare('INSERT INTO tags (name, color) VALUES (?, ?)')
      .run(parsed.data.name, parsed.data.color);
    const created = listTags().find((t) => t.id === Number(info.lastInsertRowid));
    return c.json(created, 201);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Tag already exists' }, 409);
  }
});

tagsRouter.patch('/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const parsed = tagSchema.partial().safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: 'Invalid tag update' }, 400);
  }
  const db = getDb();
  const sets: string[] = [];
  const params: unknown[] = [];
  if (parsed.data.name !== undefined) {
    sets.push('name = ?');
    params.push(parsed.data.name);
  }
  if (parsed.data.color !== undefined) {
    sets.push('color = ?');
    params.push(parsed.data.color);
  }
  if (sets.length > 0) {
    try {
      const info = db
        .prepare(`UPDATE tags SET ${sets.join(', ')} WHERE id = ?`)
        .run(...params, id);
      if (info.changes === 0) return c.json({ error: 'Tag not found' }, 404);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Update failed' }, 409);
    }
  }
  const updated = listTags().find((t) => t.id === id);
  if (!updated) return c.json({ error: 'Tag not found' }, 404);
  return c.json(updated);
});

tagsRouter.delete('/:id', (c) => {
  const id = Number(c.req.param('id'));
  const db = getDb();
  const info = db.prepare('DELETE FROM tags WHERE id = ?').run(id);
  if (info.changes === 0) return c.json({ error: 'Tag not found' }, 404);
  return c.json({ deleted: true });
});
