import { Hono } from 'hono';
import { z } from 'zod';
import { getDb } from '../db/database.js';
import { applyRulesToExisting, listRules } from '../services/rules.js';

export const rulesRouter = new Hono();

const ruleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  priority: z.number().int().min(1).max(10000).default(100),
  enabled: z.boolean().default(true),
  matchField: z.enum(['payee', 'original_payee', 'account', 'notes']).default('payee'),
  matchType: z.enum(['contains', 'starts_with', 'exact', 'regex']).default('contains'),
  matchValue: z.string().trim().min(1).max(200),
  accountId: z.number().int().positive().nullable().optional(),
  minAmountCents: z.number().int().nullable().optional(),
  maxAmountCents: z.number().int().nullable().optional(),
  setPayee: z.string().trim().max(200).nullable().optional(),
  setCategoryId: z.number().int().positive().nullable().optional(),
  setExcluded: z.boolean().nullable().optional(),
  setTagId: z.number().int().positive().nullable().optional(),
});

rulesRouter.get('/', (c) => {
  const db = getDb();
  return c.json({ rules: listRules(db, false) });
});

rulesRouter.post('/', async (c) => {
  const parsed = ruleSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: 'Invalid rule payload', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;
  const db = getDb();

  const info = db
    .prepare(
      `INSERT INTO categorization_rules (
         name, priority, enabled, match_field, match_type, match_value,
         account_id, min_amount_cents, max_amount_cents,
         set_payee, set_category_id, set_excluded, set_tag_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      d.name,
      d.priority,
      d.enabled ? 1 : 0,
      d.matchField,
      d.matchType,
      d.matchValue,
      d.accountId ?? null,
      d.minAmountCents ?? null,
      d.maxAmountCents ?? null,
      d.setPayee || null,
      d.setCategoryId ?? null,
      d.setExcluded === undefined || d.setExcluded === null ? null : d.setExcluded ? 1 : 0,
      d.setTagId ?? null,
    );

  const created = listRules(db, false).find((r) => r.id === Number(info.lastInsertRowid));
  return c.json(created, 201);
});

rulesRouter.patch('/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const parsed = ruleSchema.partial().safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: 'Invalid rule update', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;
  const db = getDb();

  const sets: string[] = [];
  const params: unknown[] = [];

  if (d.name !== undefined) {
    sets.push('name = ?');
    params.push(d.name);
  }
  if (d.priority !== undefined) {
    sets.push('priority = ?');
    params.push(d.priority);
  }
  if (d.enabled !== undefined) {
    sets.push('enabled = ?');
    params.push(d.enabled ? 1 : 0);
  }
  if (d.matchField !== undefined) {
    sets.push('match_field = ?');
    params.push(d.matchField);
  }
  if (d.matchType !== undefined) {
    sets.push('match_type = ?');
    params.push(d.matchType);
  }
  if (d.matchValue !== undefined) {
    sets.push('match_value = ?');
    params.push(d.matchValue);
  }
  if (d.accountId !== undefined) {
    sets.push('account_id = ?');
    params.push(d.accountId);
  }
  if (d.minAmountCents !== undefined) {
    sets.push('min_amount_cents = ?');
    params.push(d.minAmountCents);
  }
  if (d.maxAmountCents !== undefined) {
    sets.push('max_amount_cents = ?');
    params.push(d.maxAmountCents);
  }
  if (d.setPayee !== undefined) {
    sets.push('set_payee = ?');
    params.push(d.setPayee || null);
  }
  if (d.setCategoryId !== undefined) {
    sets.push('set_category_id = ?');
    params.push(d.setCategoryId);
  }
  if (d.setExcluded !== undefined) {
    sets.push('set_excluded = ?');
    params.push(d.setExcluded === null ? null : d.setExcluded ? 1 : 0);
  }
  if (d.setTagId !== undefined) {
    sets.push('set_tag_id = ?');
    params.push(d.setTagId);
  }

  if (sets.length > 0) {
    sets.push(`updated_at = datetime('now')`);
    const info = db
      .prepare(`UPDATE categorization_rules SET ${sets.join(', ')} WHERE id = ?`)
      .run(...params, id);
    if (info.changes === 0) return c.json({ error: 'Rule not found' }, 404);
  }

  const updated = listRules(db, false).find((r) => r.id === id);
  if (!updated) return c.json({ error: 'Rule not found' }, 404);
  return c.json(updated);
});

rulesRouter.delete('/:id', (c) => {
  const id = Number(c.req.param('id'));
  const db = getDb();
  const info = db.prepare('DELETE FROM categorization_rules WHERE id = ?').run(id);
  if (info.changes === 0) return c.json({ error: 'Rule not found' }, 404);
  return c.json({ deleted: true });
});

const runRulesSchema = z.object({
  ruleId: z.number().int().positive().optional(),
  onlyUncategorized: z.boolean().default(false),
  onlyUnreviewed: z.boolean().default(false),
});

rulesRouter.post('/preview', async (c) => {
  const parsed = runRulesSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ error: 'Invalid preview options' }, 400);
  const db = getDb();
  const result = applyRulesToExisting(db, { ...parsed.data, dryRun: true });
  return c.json(result);
});

rulesRouter.post('/apply', async (c) => {
  const parsed = runRulesSchema.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ error: 'Invalid apply options' }, 400);
  const db = getDb();
  const result = applyRulesToExisting(db, { ...parsed.data, dryRun: false });
  return c.json(result);
});
