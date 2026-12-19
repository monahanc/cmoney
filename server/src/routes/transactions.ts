import { Hono } from 'hono';
import { z } from 'zod';
import { getDb, getSystemLedgerAccounts } from '../db/database.js';
import {
  createJournalEntry,
  hydrateJournalEntries,
  reassignEntryOffsetAccount,
  updateJournalEntry,
} from '../services/ledger.js';

export const transactionsRouter = new Hono();

const splitInputSchema = z.object({
  accountId: z.number().int().positive(),
  amountCents: z.number().int(),
  memo: z.string().trim().max(500).nullable().optional(),
});

const createEntrySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().trim().min(1).max(240),
  notes: z.string().trim().max(1000).nullable().optional(),
  isReviewed: z.boolean().optional(),
  splits: z.array(splitInputSchema).min(2),
  tagIds: z.array(z.number().int().positive()).optional(),
});

const updateEntrySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  description: z.string().trim().min(1).max(240).optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  isReviewed: z.boolean().optional(),
  splits: z.array(splitInputSchema).min(2).optional(),
  tagIds: z.array(z.number().int().positive()).optional(),
});

const bulkSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(500),
  action: z.enum([
    'mark_reviewed',
    'mark_unreviewed',
    'set_offset_account',
    'add_tag',
    'remove_tag',
    'delete',
  ]),
  offsetAccountId: z.number().int().positive().optional(),
  tagId: z.number().int().positive().optional(),
});

transactionsRouter.get('/', (c) => {
  const db = getDb();
  const q = c.req.query('q')?.trim() || '';
  const accountIdParam = c.req.query('accountId');
  const offsetAccountIdParam = c.req.query('offsetAccountId') ?? c.req.query('categoryId');
  const tagIdParam = c.req.query('tagId');
  const startDate = c.req.query('startDate')?.trim() || '';
  const endDate = c.req.query('endDate')?.trim() || '';
  const status = c.req.query('status')?.trim() || 'all';
  const scope = c.req.query('scope')?.trim() || (accountIdParam ? 'all' : 'banking');
  const sort = c.req.query('sort')?.trim() || 'date_desc';
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 75) || 75, 1), 250);
  const offset = Math.max(Number(c.req.query('offset') ?? 0) || 0, 0);

  const focusAccountId = accountIdParam ? Number(accountIdParam) : null;
  const offsetAccountId = offsetAccountIdParam ? Number(offsetAccountIdParam) : null;

  const where: string[] = [];
  const params: Record<string, unknown> = {};

  if (focusAccountId && Number.isInteger(focusAccountId) && focusAccountId > 0) {
    where.push(`EXISTS (SELECT 1 FROM splits s WHERE s.entry_id = e.id AND s.account_id = @focusAccountId)`);
    params.focusAccountId = focusAccountId;
  }

  if (offsetAccountId && Number.isInteger(offsetAccountId) && offsetAccountId > 0) {
    // Include sub-accounts of the selected account
    const targetAcc = db
      .prepare(`SELECT full_name FROM ledger_accounts WHERE id = ?`)
      .get(offsetAccountId) as { full_name: string } | undefined;
    if (targetAcc) {
      where.push(`EXISTS (
        SELECT 1 FROM splits s
        JOIN ledger_accounts a ON a.id = s.account_id
        WHERE s.entry_id = e.id
          AND (a.id = @offsetAccountId OR a.full_name LIKE @offsetPrefix)
      )`);
      params.offsetAccountId = offsetAccountId;
      params.offsetPrefix = `${targetAcc.full_name}:%`;
    }
  }

  if (tagIdParam && Number.isInteger(Number(tagIdParam))) {
    where.push(`EXISTS (SELECT 1 FROM entry_tags et WHERE et.entry_id = e.id AND et.tag_id = @tagId)`);
    params.tagId = Number(tagIdParam);
  }

  if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
    where.push(`e.date >= @startDate`);
    params.startDate = startDate;
  }
  if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    where.push(`e.date <= @endDate`);
    params.endDate = endDate;
  }

  if (q) {
    where.push(`(
      LOWER(e.description) LIKE @q
      OR LOWER(e.original_description) LIKE @q
      OR LOWER(COALESCE(e.notes, '')) LIKE @q
      OR EXISTS (
        SELECT 1 FROM splits s
        JOIN ledger_accounts a ON a.id = s.account_id
        WHERE s.entry_id = e.id
          AND (LOWER(a.full_name) LIKE @q OR LOWER(COALESCE(s.memo, '')) LIKE @q OR LOWER(COALESCE(s.symbol, '')) LIKE @q)
      )
    )`);
    params.q = `%${q.toLowerCase()}%`;
  }

  // Scope filter (banking vs investments vs all)
  if (scope === 'banking') {
    where.push(`EXISTS (
      SELECT 1 FROM splits s
      JOIN ledger_accounts a ON a.id = s.account_id
      WHERE s.entry_id = e.id
        AND a.account_class IN ('asset', 'liability')
        AND a.subtype != 'investment'
    )`);
  } else if (scope === 'investments') {
    where.push(`EXISTS (
      SELECT 1 FROM splits s
      JOIN ledger_accounts a ON a.id = s.account_id
      WHERE s.entry_id = e.id
        AND a.subtype = 'investment'
    )`);
  }

  // Status filter
  const sys = getSystemLedgerAccounts(db);
  if (status === 'unreviewed') {
    where.push(`e.is_reviewed = 0`);
  } else if (status === 'reviewed') {
    where.push(`e.is_reviewed = 1`);
  } else if (status === 'imbalanced' || status === 'uncategorized') {
    where.push(`EXISTS (SELECT 1 FROM splits s WHERE s.entry_id = e.id AND s.account_id = @imbalanceId)`);
    params.imbalanceId = sys.imbalanceId;
  } else if (status === 'splits') {
    where.push(`(SELECT COUNT(*) FROM splits s WHERE s.entry_id = e.id) > 2`);
  } else if (status === 'spending') {
    where.push(`EXISTS (
      SELECT 1 FROM splits s
      JOIN ledger_accounts a ON a.id = s.account_id
      WHERE s.entry_id = e.id AND a.account_class = 'expense'
    )`);
  } else if (status === 'income') {
    where.push(`EXISTS (
      SELECT 1 FROM splits s
      JOIN ledger_accounts a ON a.id = s.account_id
      WHERE s.entry_id = e.id AND a.account_class = 'income'
    )`);
  } else if (status === 'transfers') {
    where.push(`(
      SELECT COUNT(DISTINCT s.account_id) FROM splits s
      JOIN ledger_accounts a ON a.id = s.account_id
      WHERE s.entry_id = e.id AND a.account_class IN ('asset', 'liability')
    ) >= 2 AND NOT EXISTS (
      SELECT 1 FROM splits s
      JOIN ledger_accounts a ON a.id = s.account_id
      WHERE s.entry_id = e.id AND a.account_class NOT IN ('asset', 'liability')
    )`);
  }

  const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  // Primary amount expression for sorting & summary
  const amountExpr = focusAccountId
    ? `COALESCE((SELECT SUM(s.amount_cents) FROM splits s WHERE s.entry_id = e.id AND s.account_id = @focusAccountId), 0)`
    : `COALESCE((
        SELECT s.amount_cents FROM splits s
        JOIN ledger_accounts a ON a.id = s.account_id
        WHERE s.entry_id = e.id AND a.account_class IN ('asset', 'liability')
        ORDER BY (s.import_source IS NOT NULL) DESC, s.id ASC
        LIMIT 1
      ), 0)`;

  let orderBy = `e.date DESC, e.id DESC`;
  if (sort === 'date_asc') orderBy = `e.date ASC, e.id ASC`;
  else if (sort === 'amount_asc') orderBy = `${amountExpr} ASC, e.date DESC`;
  else if (sort === 'amount_desc') orderBy = `${amountExpr} DESC, e.date DESC`;
  else if (sort === 'payee_asc') orderBy = `LOWER(e.description) ASC, e.date DESC`;

  const countRow = db
    .prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(${amountExpr}), 0) AS sum_cents FROM journal_entries e ${whereClause}`)
    .get(params) as { total: number; sum_cents: number };

  const idRows = db
    .prepare(
      `SELECT e.id FROM journal_entries e ${whereClause} ORDER BY ${orderBy} LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit, offset }) as Array<{ id: number }>;

  const entries = hydrateJournalEntries(
    db,
    idRows.map((r) => r.id),
    focusAccountId,
  );

  return c.json({
    entries,
    total: countRow.total,
    limit,
    offset,
    sumCents: countRow.sum_cents,
  });
});

transactionsRouter.get('/:id', (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid entry ID' }, 400);
  }
  const db = getDb();
  const [entry] = hydrateJournalEntries(db, [id]);
  if (!entry) return c.json({ error: 'Journal entry not found' }, 404);
  return c.json(entry);
});

transactionsRouter.post('/', async (c) => {
  const parsed = createEntrySchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }
  const db = getDb();
  try {
    const created = createJournalEntry(db, parsed.data);
    return c.json(created, 201);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Failed to create entry' }, 400);
  }
});

transactionsRouter.patch('/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid entry ID' }, 400);
  }
  const parsed = updateEntrySchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }
  const db = getDb();
  try {
    const updated = updateJournalEntry(db, id, parsed.data);
    if (!updated) return c.json({ error: 'Journal entry not found' }, 404);
    return c.json(updated);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Failed to update entry' }, 400);
  }
});

transactionsRouter.delete('/:id', (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid entry ID' }, 400);
  }
  const db = getDb();
  const info = db.prepare(`DELETE FROM journal_entries WHERE id = ?`).run(id);
  if (info.changes === 0) return c.json({ error: 'Journal entry not found' }, 404);
  return c.json({ deleted: true });
});

transactionsRouter.post('/bulk', async (c) => {
  const parsed = bulkSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }
  const db = getDb();
  const { ids, action, offsetAccountId, tagId } = parsed.data;
  const placeholders = ids.map(() => '?').join(',');

  let affected = 0;
  const run = db.transaction(() => {
    if (action === 'mark_reviewed') {
      affected = db
        .prepare(`UPDATE journal_entries SET is_reviewed = 1, updated_at = datetime('now') WHERE id IN (${placeholders})`)
        .run(...ids).changes;
    } else if (action === 'mark_unreviewed') {
      affected = db
        .prepare(`UPDATE journal_entries SET is_reviewed = 0, updated_at = datetime('now') WHERE id IN (${placeholders})`)
        .run(...ids).changes;
    } else if (action === 'set_offset_account') {
      if (!offsetAccountId) {
        throw new Error('offsetAccountId is required');
      }
      for (const entryId of ids) {
        if (reassignEntryOffsetAccount(db, entryId, offsetAccountId)) {
          affected++;
        }
      }
    } else if (action === 'add_tag') {
      if (!tagId) throw new Error('tagId is required');
      const stmt = db.prepare(`INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)`);
      for (const entryId of ids) {
        affected += stmt.run(entryId, tagId).changes;
      }
    } else if (action === 'remove_tag') {
      if (!tagId) throw new Error('tagId is required');
      affected = db
        .prepare(`DELETE FROM entry_tags WHERE tag_id = ? AND entry_id IN (${placeholders})`)
        .run(tagId, ...ids).changes;
    } else if (action === 'delete') {
      affected = db
        .prepare(`DELETE FROM journal_entries WHERE id IN (${placeholders})`)
        .run(...ids).changes;
    }
  });

  try {
    run();
    return c.json({ affected });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Bulk action failed' }, 400);
  }
});
