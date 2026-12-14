import { Hono } from 'hono';
import { z } from 'zod';
import type { AccountDto, AccountType } from '../../../shared/types.js';
import { getDb } from '../db/database.js';
import { autoMatchTransfers } from '../services/transfers.js';

export const accountsRouter = new Hono();

const accountTypes = [
  'checking',
  'savings',
  'credit_card',
  'investment',
  'cash',
  'loan',
  'other',
] as const;

interface AccountQueryRow {
  id: number;
  name: string;
  institution: string | null;
  account_type: AccountType;
  mask: string | null;
  opening_balance_cents: number;
  balance_cents: number;
  transaction_count: number;
  last_transaction_date: string | null;
  is_hidden: number;
  notes: string | null;
}

export function listAccountsWithBalances(): AccountDto[] {
  const db = getDb();
  const rows = db
    .prepare(
      `WITH latest_inv AS (
         SELECT s.account_id, s.total_value_cents, s.as_of_date
         FROM investment_snapshots s
         INNER JOIN (
           SELECT account_id, MAX(as_of_date) AS max_date
           FROM investment_snapshots
           GROUP BY account_id
         ) latest ON latest.account_id = s.account_id AND latest.max_date = s.as_of_date
         WHERE s.id = (
           SELECT MAX(s2.id)
           FROM investment_snapshots s2
           WHERE s2.account_id = s.account_id AND s2.as_of_date = s.as_of_date
         )
       )
       SELECT
         a.id,
         a.name,
         a.institution,
         a.account_type,
         a.mask,
         a.opening_balance_cents,
         CASE
           WHEN li.account_id IS NOT NULL THEN li.total_value_cents
           ELSE a.opening_balance_cents + COALESCE(SUM(t.amount_cents), 0)
         END AS balance_cents,
         COUNT(t.id) AS transaction_count,
         COALESCE(MAX(t.date), li.as_of_date) AS last_transaction_date,
         a.is_hidden,
         a.notes
       FROM accounts a
       LEFT JOIN transactions t ON t.account_id = a.id
       LEFT JOIN latest_inv li ON li.account_id = a.id
       GROUP BY a.id
       ORDER BY a.is_hidden ASC, a.account_type ASC, a.name ASC`,
    )
    .all() as AccountQueryRow[];

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    institution: r.institution,
    accountType: r.account_type,
    mask: r.mask,
    openingBalanceCents: r.opening_balance_cents,
    balanceCents: r.balance_cents,
    transactionCount: r.transaction_count,
    lastTransactionDate: r.last_transaction_date,
    isHidden: Boolean(r.is_hidden),
    notes: r.notes,
  }));
}

accountsRouter.get('/', (c) => {
  return c.json({ accounts: listAccountsWithBalances() });
});

const createAccountSchema = z.object({
  name: z.string().trim().min(1).max(120),
  institution: z.string().trim().max(120).nullable().optional(),
  accountType: z.enum(accountTypes).default('checking'),
  mask: z.string().trim().max(12).nullable().optional(),
  openingBalanceCents: z.number().int().default(0),
  notes: z.string().max(1000).nullable().optional(),
});

accountsRouter.post('/', async (c) => {
  const parsed = createAccountSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: 'Invalid account payload', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;
  const db = getDb();
  try {
    const info = db
      .prepare(
        `INSERT INTO accounts (name, institution, account_type, mask, opening_balance_cents, notes)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        d.name,
        d.institution ?? null,
        d.accountType,
        d.mask ?? null,
        d.openingBalanceCents,
        d.notes ?? null,
      );
    const created = listAccountsWithBalances().find((a) => a.id === Number(info.lastInsertRowid));
    return c.json(created, 201);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Account name already exists' },
      409,
    );
  }
});

const patchAccountSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  institution: z.string().trim().max(120).nullable().optional(),
  accountType: z.enum(accountTypes).optional(),
  mask: z.string().trim().max(12).nullable().optional(),
  openingBalanceCents: z.number().int().optional(),
  isHidden: z.boolean().optional(),
  notes: z.string().max(1000).nullable().optional(),
});

accountsRouter.patch('/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const parsed = patchAccountSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: 'Invalid account update', details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;
  const db = getDb();

  const sets: string[] = [];
  const params: unknown[] = [];

  if (d.name !== undefined) {
    sets.push('name = ?');
    params.push(d.name);
  }
  if (d.institution !== undefined) {
    sets.push('institution = ?');
    params.push(d.institution);
  }
  if (d.accountType !== undefined) {
    sets.push('account_type = ?');
    params.push(d.accountType);
  }
  if (d.mask !== undefined) {
    sets.push('mask = ?');
    params.push(d.mask);
  }
  if (d.openingBalanceCents !== undefined) {
    sets.push('opening_balance_cents = ?');
    params.push(d.openingBalanceCents);
  }
  if (d.isHidden !== undefined) {
    sets.push('is_hidden = ?');
    params.push(d.isHidden ? 1 : 0);
  }
  if (d.notes !== undefined) {
    sets.push('notes = ?');
    params.push(d.notes);
  }

  if (sets.length > 0) {
    sets.push(`updated_at = datetime('now')`);
    try {
      const info = db
        .prepare(`UPDATE accounts SET ${sets.join(', ')} WHERE id = ?`)
        .run(...params, id);
      if (info.changes === 0) return c.json({ error: 'Account not found' }, 404);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Update failed' }, 409);
    }
  }

  const updated = listAccountsWithBalances().find((a) => a.id === id);
  if (!updated) return c.json({ error: 'Account not found' }, 404);
  return c.json(updated);
});

const calibrateSchema = z.object({
  currentBalanceCents: z.number().int(),
});

accountsRouter.post('/:id/calibrate-balance', async (c) => {
  const id = Number(c.req.param('id'));
  const parsed = calibrateSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: 'currentBalanceCents must be an integer' }, 400);
  }
  const db = getDb();
  const txSum = db
    .prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM transactions WHERE account_id = ?')
    .get(id) as { total: number };
  const openingBalance = parsed.data.currentBalanceCents - txSum.total;
  const info = db
    .prepare(`UPDATE accounts SET opening_balance_cents = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(openingBalance, id);
  if (info.changes === 0) return c.json({ error: 'Account not found' }, 404);

  const updated = listAccountsWithBalances().find((a) => a.id === id);
  return c.json(updated);
});

accountsRouter.post('/match-transfers', (c) => {
  const db = getDb();
  const matchedPairs = autoMatchTransfers(db, 3);
  return c.json({ matchedPairs });
});
