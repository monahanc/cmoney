import { Hono } from 'hono';
import { z } from 'zod';
import type {
  AccountType,
  CategoryKind,
  InvestmentActivityType,
  TagDto,
  TransactionDto,
} from '../../../shared/types.js';
import { getDb, type DbInstance } from '../db/database.js';
import { linkTransferPair, unlinkTransferPair } from '../services/transfers.js';

const createTxSchema = z.object({
  accountId: z.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  payee: z.string().trim().min(1).max(200),
  categoryId: z.number().int().positive().nullable().optional(),
  amountCents: z.number().int(),
  isReviewed: z.boolean().default(true),
  isExcluded: z.boolean().default(false),
  isTransfer: z.boolean().default(false),
  notes: z.string().max(2000).nullable().optional(),
  tagIds: z.array(z.number().int().positive()).optional(),
});

const updateTxSchema = z.object({
  accountId: z.number().int().positive().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  payee: z.string().trim().min(1).max(200).optional(),
  categoryId: z.number().int().positive().nullable().optional(),
  amountCents: z.number().int().optional(),
  isReviewed: z.boolean().optional(),
  isExcluded: z.boolean().optional(),
  isTransfer: z.boolean().optional(),
  notes: z.string().max(2000).nullable().optional(),
  tagIds: z.array(z.number().int().positive()).optional(),
});

const bulkSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(500),
  action: z.enum([
    'mark_reviewed',
    'mark_unreviewed',
    'set_category',
    'add_tag',
    'remove_tag',
    'set_excluded',
    'delete',
  ]),
  categoryId: z.number().int().positive().nullable().optional(),
  tagId: z.number().int().positive().optional(),
  isExcluded: z.boolean().optional(),
});

interface TxQueryRow {
  id: number;
  account_id: number;
  account_name: string;
  account_type: AccountType;
  date: string;
  payee: string;
  original_payee: string;
  category_id: number | null;
  category_name: string | null;
  category_full_name: string | null;
  category_color: string | null;
  category_kind: CategoryKind | null;
  amount_cents: number;
  is_reviewed: number;
  is_excluded: number;
  is_transfer: number;
  transfer_pair_id: number | null;
  peer_account_id: number | null;
  peer_account_name: string | null;
  peer_date: string | null;
  peer_amount_cents: number | null;
  notes: string | null;
  import_batch_id: number | null;
  import_source: string | null;
  activity_type: InvestmentActivityType | null;
  symbol: string | null;
  quantity: number | null;
  unit_price: number | null;
  fees_cents: number | null;
  settlement_date: string | null;
}

function hydrateTransactions(db: DbInstance, rows: TxQueryRow[]): TransactionDto[] {
  if (rows.length === 0) return [];

  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const tagRows = db
    .prepare(
      `SELECT tt.transaction_id, t.id, t.name, t.color
       FROM transaction_tags tt
       JOIN tags t ON t.id = tt.tag_id
       WHERE tt.transaction_id IN (${placeholders})
       ORDER BY t.name ASC`,
    )
    .all(...ids) as Array<{ transaction_id: number; id: number; name: string; color: string }>;

  const tagsByTx = new Map<number, TagDto[]>();
  for (const tr of tagRows) {
    const list = tagsByTx.get(tr.transaction_id) ?? [];
    list.push({ id: tr.id, name: tr.name, color: tr.color });
    tagsByTx.set(tr.transaction_id, list);
  }

  return rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    accountName: r.account_name,
    accountType: r.account_type,
    date: r.date,
    payee: r.payee,
    originalPayee: r.original_payee,
    categoryId: r.category_id,
    categoryName: r.category_name,
    categoryFullName: r.category_full_name,
    categoryColor: r.category_color,
    categoryKind: r.category_kind,
    amountCents: r.amount_cents,
    isReviewed: Boolean(r.is_reviewed),
    isExcluded: Boolean(r.is_excluded),
    isTransfer: Boolean(r.is_transfer),
    transferPairId: r.transfer_pair_id,
    transferPeer:
      r.transfer_pair_id && r.peer_account_id && r.peer_account_name && r.peer_date !== null && r.peer_amount_cents !== null
        ? {
            id: r.transfer_pair_id,
            accountId: r.peer_account_id,
            accountName: r.peer_account_name,
            date: r.peer_date,
            amountCents: r.peer_amount_cents,
          }
        : null,
    notes: r.notes,
    importBatchId: r.import_batch_id,
    importSource: r.import_source,
    activityType: r.activity_type ?? null,
    symbol: r.symbol ?? null,
    quantity: r.quantity ?? null,
    unitPrice: r.unit_price ?? null,
    feesCents: r.fees_cents ?? null,
    settlementDate: r.settlement_date ?? null,
    tags: tagsByTx.get(r.id) ?? [],
  }));
}

function getTransactionById(db: DbInstance, id: number): TransactionDto | null {
  const row = db
    .prepare(
      `SELECT
        t.*,
        a.name AS account_name,
        a.account_type,
        c.name AS category_name,
        c.full_name AS category_full_name,
        c.color AS category_color,
        c.kind AS category_kind,
        p.account_id AS peer_account_id,
        pa.name AS peer_account_name,
        p.date AS peer_date,
        p.amount_cents AS peer_amount_cents
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN categories c ON c.id = t.category_id
       LEFT JOIN transactions p ON p.id = t.transfer_pair_id
       LEFT JOIN accounts pa ON pa.id = p.account_id
       WHERE t.id = ?`,
    )
    .get(id) as TxQueryRow | undefined;

  if (!row) return null;
  return hydrateTransactions(db, [row])[0];
}

export const transactionsRouter = new Hono();

transactionsRouter.get('/', (c) => {
  const db = getDb();
  const q = (c.req.query('q') ?? '').trim();
  const accountId = c.req.query('accountId');
  const categoryId = c.req.query('categoryId');
  const tagId = c.req.query('tagId');
  const startDate = c.req.query('startDate');
  const endDate = c.req.query('endDate');
  const status = c.req.query('status') ?? 'all';
  const scope = c.req.query('scope') ?? 'all'; // all | banking | investments
  const sort = c.req.query('sort') ?? 'date_desc';
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 75) || 75));
  const offset = Math.max(0, Number(c.req.query('offset') ?? 0) || 0);

  const conditions: string[] = [];
  const params: unknown[] = [];

  if (q) {
    const like = `%${q}%`;
    conditions.push(`(t.payee LIKE ? OR t.original_payee LIKE ? OR COALESCE(t.notes, '') LIKE ? OR a.name LIKE ? OR COALESCE(c.full_name, '') LIKE ? OR COALESCE(t.symbol, '') LIKE ?)`);
    params.push(like, like, like, like, like, like);
  }

  if (scope === 'banking') {
    conditions.push(`a.account_type != 'investment'`);
  } else if (scope === 'investments') {
    conditions.push(`a.account_type = 'investment'`);
  }

  if (accountId && Number.isInteger(Number(accountId))) {
    conditions.push('t.account_id = ?');
    params.push(Number(accountId));
  }

  if (categoryId && Number.isInteger(Number(categoryId))) {
    const catIdNum = Number(categoryId);
    // Include both the selected category AND any direct child categories
    conditions.push('(t.category_id = ? OR c.parent_id = ?)');
    params.push(catIdNum, catIdNum);
  }

  if (tagId && Number.isInteger(Number(tagId))) {
    conditions.push(
      'EXISTS (SELECT 1 FROM transaction_tags tt WHERE tt.transaction_id = t.id AND tt.tag_id = ?)',
    );
    params.push(Number(tagId));
  }

  if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
    conditions.push('t.date >= ?');
    params.push(startDate);
  }

  if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    conditions.push('t.date <= ?');
    params.push(endDate);
  }

  switch (status) {
    case 'unreviewed':
      conditions.push('t.is_reviewed = 0');
      break;
    case 'reviewed':
      conditions.push('t.is_reviewed = 1');
      break;
    case 'uncategorized':
      conditions.push(`(t.category_id IS NULL OR c.full_name = 'Uncategorized')`);
      break;
    case 'excluded':
      conditions.push('t.is_excluded = 1');
      break;
    case 'transfers':
      conditions.push('t.is_transfer = 1');
      break;
    case 'spending':
      conditions.push('t.is_excluded = 0 AND t.is_transfer = 0 AND t.amount_cents < 0');
      break;
    case 'income':
      conditions.push('t.is_excluded = 0 AND t.is_transfer = 0 AND t.amount_cents > 0');
      break;
    default:
      break;
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  let orderBy = 't.date DESC, t.id DESC';
  switch (sort) {
    case 'date_asc':
      orderBy = 't.date ASC, t.id ASC';
      break;
    case 'amount_asc':
      orderBy = 't.amount_cents ASC, t.date DESC';
      break;
    case 'amount_desc':
      orderBy = 't.amount_cents DESC, t.date DESC';
      break;
    case 'payee_asc':
      orderBy = 'LOWER(t.payee) ASC, t.date DESC';
      break;
  }

  const meta = db
    .prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(t.amount_cents), 0) AS sum_cents
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN categories c ON c.id = t.category_id
       ${whereSql}`,
    )
    .get(...params) as { total: number; sum_cents: number };

  const rows = db
    .prepare(
      `SELECT
        t.*,
        a.name AS account_name,
        a.account_type,
        c.name AS category_name,
        c.full_name AS category_full_name,
        c.color AS category_color,
        c.kind AS category_kind,
        p.account_id AS peer_account_id,
        pa.name AS peer_account_name,
        p.date AS peer_date,
        p.amount_cents AS peer_amount_cents
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN categories c ON c.id = t.category_id
       LEFT JOIN transactions p ON p.id = t.transfer_pair_id
       LEFT JOIN accounts pa ON pa.id = p.account_id
       ${whereSql}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as TxQueryRow[];

  return c.json({
    transactions: hydrateTransactions(db, rows),
    total: meta.total,
    limit,
    offset,
    sumCents: meta.sum_cents,
  });
});

transactionsRouter.post('/', async (c) => {
  const body = await c.req.json();
  const parsed = createTxSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }

  const db = getDb();
  const data = parsed.data;
  const account = db.prepare('SELECT id FROM accounts WHERE id = ?').get(data.accountId);
  if (!account) {
    return c.json({ error: 'Account not found' }, 404);
  }

  let categoryId = data.categoryId ?? null;
  if (categoryId === null) {
    const uncat = db
      .prepare(`SELECT id FROM categories WHERE full_name = 'Uncategorized'`)
      .get() as { id: number } | undefined;
    categoryId = uncat?.id ?? null;
  }

  let isTransfer = data.isTransfer;
  let isExcluded = data.isExcluded;
  if (categoryId !== null) {
    const cat = db.prepare('SELECT kind FROM categories WHERE id = ?').get(categoryId) as
      | { kind: CategoryKind }
      | undefined;
    if (cat?.kind === 'transfer') {
      isTransfer = true;
      isExcluded = true;
    }
  }

  let newId = 0;
  const run = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO transactions (
          account_id, date, payee, original_payee, category_id, amount_cents,
          is_reviewed, is_excluded, is_transfer, notes, import_source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual')`,
      )
      .run(
        data.accountId,
        data.date,
        data.payee,
        data.payee,
        categoryId,
        data.amountCents,
        data.isReviewed ? 1 : 0,
        isExcluded ? 1 : 0,
        isTransfer ? 1 : 0,
        data.notes ?? null,
      );
    newId = Number(info.lastInsertRowid);
    if (data.tagIds && data.tagIds.length > 0) {
      const stmt = db.prepare(
        'INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)',
      );
      for (const tagId of data.tagIds) {
        stmt.run(newId, tagId);
      }
    }
  });
  run();

  return c.json({ transaction: getTransactionById(db, newId) }, 201);
});

transactionsRouter.patch('/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid transaction ID' }, 400);
  }
  const body = await c.req.json();
  const parsed = updateTxSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as
    | {
        id: number;
        account_id: number;
        date: string;
        payee: string;
        category_id: number | null;
        amount_cents: number;
        is_reviewed: number;
        is_excluded: number;
        is_transfer: number;
        notes: string | null;
      }
    | undefined;

  if (!existing) {
    return c.json({ error: 'Transaction not found' }, 404);
  }

  const d = parsed.data;
  const nextCategoryId = d.categoryId !== undefined ? d.categoryId : existing.category_id;
  let nextTransfer = d.isTransfer !== undefined ? (d.isTransfer ? 1 : 0) : existing.is_transfer;
  let nextExcluded = d.isExcluded !== undefined ? (d.isExcluded ? 1 : 0) : existing.is_excluded;

  if (d.categoryId !== undefined && d.categoryId !== null) {
    const cat = db.prepare('SELECT kind FROM categories WHERE id = ?').get(d.categoryId) as
      | { kind: CategoryKind }
      | undefined;
    if (cat?.kind === 'transfer') {
      nextTransfer = 1;
      if (d.isExcluded === undefined) nextExcluded = 1;
    } else if (d.isTransfer === undefined && existing.is_transfer === 1) {
      nextTransfer = 0;
    }
  }

  const run = db.transaction(() => {
    db.prepare(
      `UPDATE transactions
       SET account_id = ?, date = ?, payee = ?, category_id = ?, amount_cents = ?,
           is_reviewed = ?, is_excluded = ?, is_transfer = ?, notes = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(
      d.accountId ?? existing.account_id,
      d.date ?? existing.date,
      d.payee ?? existing.payee,
      nextCategoryId,
      d.amountCents ?? existing.amount_cents,
      d.isReviewed !== undefined ? (d.isReviewed ? 1 : 0) : existing.is_reviewed,
      nextExcluded,
      nextTransfer,
      d.notes !== undefined ? d.notes : existing.notes,
      id,
    );

    if (d.tagIds !== undefined) {
      db.prepare('DELETE FROM transaction_tags WHERE transaction_id = ?').run(id);
      const insertTag = db.prepare(
        'INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)',
      );
      for (const tagId of d.tagIds) {
        insertTag.run(id, tagId);
      }
    }
  });
  run();

  return c.json({ transaction: getTransactionById(db, id) });
});

transactionsRouter.delete('/:id', (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid transaction ID' }, 400);
  }
  const db = getDb();
  unlinkTransferPair(db, id);
  const res = db.prepare('DELETE FROM transactions WHERE id = ?').run(id);
  if (res.changes === 0) {
    return c.json({ error: 'Transaction not found' }, 404);
  }
  return c.json({ deleted: true });
});

transactionsRouter.post('/bulk', async (c) => {
  const body = await c.req.json();
  const parsed = bulkSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }
  const db = getDb();
  const { ids, action, categoryId, tagId, isExcluded } = parsed.data;
  const placeholders = ids.map(() => '?').join(',');

  let affected = 0;
  const run = db.transaction(() => {
    switch (action) {
      case 'mark_reviewed':
        affected = db
          .prepare(
            `UPDATE transactions SET is_reviewed = 1, updated_at = datetime('now') WHERE id IN (${placeholders})`,
          )
          .run(...ids).changes;
        break;
      case 'mark_unreviewed':
        affected = db
          .prepare(
            `UPDATE transactions SET is_reviewed = 0, updated_at = datetime('now') WHERE id IN (${placeholders})`,
          )
          .run(...ids).changes;
        break;
      case 'set_category': {
        let isTransfer: number | null = null;
        if (categoryId) {
          const cat = db.prepare('SELECT kind FROM categories WHERE id = ?').get(categoryId) as
            | { kind: CategoryKind }
            | undefined;
          if (cat?.kind === 'transfer') isTransfer = 1;
        }
        affected = db
          .prepare(
            `UPDATE transactions
             SET category_id = ?,
                 is_transfer = COALESCE(?, is_transfer),
                 is_excluded = CASE WHEN ? = 1 THEN 1 ELSE is_excluded END,
                 updated_at = datetime('now')
             WHERE id IN (${placeholders})`,
          )
          .run(categoryId ?? null, isTransfer, isTransfer, ...ids).changes;
        break;
      }
      case 'add_tag':
        if (tagId) {
          const stmt = db.prepare(
            'INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)',
          );
          for (const id of ids) {
            affected += stmt.run(id, tagId).changes;
          }
        }
        break;
      case 'remove_tag':
        if (tagId) {
          affected = db
            .prepare(
              `DELETE FROM transaction_tags WHERE tag_id = ? AND transaction_id IN (${placeholders})`,
            )
            .run(tagId, ...ids).changes;
        }
        break;
      case 'set_excluded':
        affected = db
          .prepare(
            `UPDATE transactions SET is_excluded = ?, updated_at = datetime('now') WHERE id IN (${placeholders})`,
          )
          .run(isExcluded ? 1 : 0, ...ids).changes;
        break;
      case 'delete':
        for (const id of ids) unlinkTransferPair(db, id);
        affected = db
          .prepare(`DELETE FROM transactions WHERE id IN (${placeholders})`)
          .run(...ids).changes;
        break;
    }
  });
  run();

  return c.json({ affected });
});

transactionsRouter.post('/:id/link-transfer', async (c) => {
  const id = Number(c.req.param('id'));
  const body = await c.req.json();
  const parsed = z.object({ peerTransactionId: z.number().int().positive() }).safeParse(body);
  if (!Number.isInteger(id) || id <= 0 || !parsed.success) {
    return c.json({ error: 'Invalid transaction IDs' }, 400);
  }
  const db = getDb();
  try {
    linkTransferPair(db, id, parsed.data.peerTransactionId);
    return c.json({ transaction: getTransactionById(db, id) });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Failed to link transfer' }, 400);
  }
});

transactionsRouter.post('/:id/unlink-transfer', (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid transaction ID' }, 400);
  }
  const db = getDb();
  unlinkTransferPair(db, id);
  return c.json({ transaction: getTransactionById(db, id) });
});

transactionsRouter.get('/:id/transfer-candidates', (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid transaction ID' }, 400);
  }
  const db = getDb();
  const tx = db
    .prepare('SELECT id, account_id, date, amount_cents FROM transactions WHERE id = ?')
    .get(id) as { id: number; account_id: number; date: string; amount_cents: number } | undefined;
  if (!tx) {
    return c.json({ error: 'Transaction not found' }, 404);
  }

  const rows = db
    .prepare(
      `SELECT t.id, t.account_id AS accountId, a.name AS accountName, t.date, t.payee, t.amount_cents AS amountCents
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       WHERE t.id != ?
         AND t.account_id != ?
         AND t.amount_cents = ?
         AND t.transfer_pair_id IS NULL
         AND ABS(julianday(t.date) - julianday(?)) <= 10
       ORDER BY ABS(julianday(t.date) - julianday(?)) ASC
       LIMIT 10`,
    )
    .all(tx.id, tx.account_id, -tx.amount_cents, tx.date, tx.date);

  return c.json({ candidates: rows });
});
