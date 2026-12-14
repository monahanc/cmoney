import { Hono } from 'hono';
import { z } from 'zod';
import { pickColorForName, type CategoryDto, type CategoryKind } from '../../../shared/types.js';
import { getDb } from '../db/database.js';

export const categoriesRouter = new Hono();

const categoryKinds = ['expense', 'income', 'transfer', 'uncategorized'] as const;

interface CategoryQueryRow {
  id: number;
  name: string;
  parent_id: number | null;
  full_name: string;
  kind: CategoryKind;
  color: string;
  transaction_count: number;
  total_spent_cents: number;
}

function listCategories(): CategoryDto[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT
         c.id,
         c.name,
         c.parent_id,
         c.full_name,
         c.kind,
         c.color,
         COUNT(t.id) AS transaction_count,
         COALESCE(SUM(CASE WHEN t.amount_cents < 0 THEN -t.amount_cents ELSE 0 END), 0) AS total_spent_cents
       FROM categories c
       LEFT JOIN transactions t ON t.category_id = c.id
       GROUP BY c.id
       ORDER BY c.full_name ASC`,
    )
    .all() as CategoryQueryRow[];

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    parentId: r.parent_id,
    fullName: r.full_name,
    kind: r.kind,
    color: r.color,
    transactionCount: r.transaction_count,
    totalSpentCents: r.total_spent_cents,
  }));
}

categoriesRouter.get('/', (c) => {
  return c.json({ categories: listCategories() });
});

const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  parentId: z.number().int().positive().nullable().optional(),
  kind: z.enum(categoryKinds).default('expense'),
  color: z.string().trim().min(4).max(20).optional(),
});

categoriesRouter.post('/', async (c) => {
  const parsed = createCategorySchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: 'Invalid category payload', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;
  const db = getDb();

  let fullName = d.name;
  let color = d.color || pickColorForName(d.name);
  let kind: CategoryKind = d.kind;

  if (d.parentId) {
    const parent = db
      .prepare('SELECT id, full_name, color, kind FROM categories WHERE id = ?')
      .get(d.parentId) as
      | { id: number; full_name: string; color: string; kind: CategoryKind }
      | undefined;
    if (!parent) return c.json({ error: 'Parent category not found' }, 404);
    fullName = `${parent.full_name}:${d.name}`;
    if (!d.color) color = parent.color;
    kind = parent.kind;
  }

  try {
    const info = db
      .prepare(
        'INSERT INTO categories (name, parent_id, full_name, kind, color) VALUES (?, ?, ?, ?, ?)',
      )
      .run(d.name, d.parentId ?? null, fullName, kind, color);
    const created = listCategories().find((cat) => cat.id === Number(info.lastInsertRowid));
    return c.json(created, 201);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Category already exists' },
      409,
    );
  }
});

const patchCategorySchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  parentId: z.number().int().positive().nullable().optional(),
  kind: z.enum(categoryKinds).optional(),
  color: z.string().trim().min(4).max(20).optional(),
});

categoriesRouter.patch('/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const parsed = patchCategorySchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: 'Invalid category update', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;
  const db = getDb();

  const existing = db.prepare('SELECT * FROM categories WHERE id = ?').get(id) as
    | { id: number; name: string; parent_id: number | null; full_name: string; kind: string; color: string }
    | undefined;
  if (!existing) return c.json({ error: 'Category not found' }, 404);

  const nextName = d.name ?? existing.name;
  const nextParentId = d.parentId === undefined ? existing.parent_id : d.parentId;
  if (nextParentId === id) {
    return c.json({ error: 'Category cannot be its own parent' }, 400);
  }

  let nextFullName = nextName;
  if (nextParentId !== null) {
    const parent = db.prepare('SELECT full_name FROM categories WHERE id = ?').get(nextParentId) as
      | { full_name: string }
      | undefined;
    if (!parent) return c.json({ error: 'Parent category not found' }, 404);
    nextFullName = `${parent.full_name}:${nextName}`;
  }

  const nextKind = d.kind ?? existing.kind;
  const nextColor = d.color ?? existing.color;

  try {
    const run = db.transaction(() => {
      db.prepare(
        'UPDATE categories SET name = ?, parent_id = ?, full_name = ?, kind = ?, color = ? WHERE id = ?',
      ).run(nextName, nextParentId, nextFullName, nextKind, nextColor, id);

      const children = db
        .prepare('SELECT id, name FROM categories WHERE parent_id = ?')
        .all(id) as { id: number; name: string }[];
      const updateChild = db.prepare(
        'UPDATE categories SET full_name = ?, kind = ?, color = ? WHERE id = ?',
      );
      for (const ch of children) {
        updateChild.run(`${nextFullName}:${ch.name}`, nextKind, nextColor, ch.id);
      }
    });
    run();
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Update failed' }, 409);
  }

  const updated = listCategories().find((cat) => cat.id === id);
  return c.json(updated);
});

categoriesRouter.delete('/:id', (c) => {
  const id = Number(c.req.param('id'));
  const db = getDb();
  const cat = db.prepare('SELECT full_name FROM categories WHERE id = ?').get(id) as
    | { full_name: string }
    | undefined;
  if (!cat) return c.json({ error: 'Category not found' }, 404);
  if (cat.full_name === 'Uncategorized' || cat.full_name === 'Transfer') {
    return c.json({ error: 'Core system categories cannot be deleted' }, 400);
  }
  const uncat = db
    .prepare(`SELECT id FROM categories WHERE full_name = 'Uncategorized'`)
    .get() as { id: number } | undefined;

  const run = db.transaction(() => {
    if (uncat) {
      db.prepare(
        'UPDATE transactions SET category_id = ? WHERE category_id = ? OR category_id IN (SELECT id FROM categories WHERE parent_id = ?)',
      ).run(uncat.id, id, id);
    }
    db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  });
  run();

  return c.json({ deleted: true });
});
