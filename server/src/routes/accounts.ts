import { Hono } from 'hono';
import { z } from 'zod';
import { pickColorForName } from '../../../shared/types.js';
import { getDb, getSystemLedgerAccounts } from '../db/database.js';
import { createJournalEntry, listLedgerAccounts } from '../services/ledger.js';
import { autoMergeTransfers } from '../services/transfers.js';

export const accountsRouter = new Hono();

const accountClassEnum = z.enum(['asset', 'liability', 'income', 'expense', 'equity']);
const accountSubtypeEnum = z.enum([
  'checking',
  'savings',
  'credit_card',
  'investment',
  'cash',
  'receivable',
  'loan',
  'income',
  'expense',
  'opening_balances',
  'imbalance',
  'investment_trade',
  'other',
]);

const createAccountSchema = z.object({
  name: z.string().trim().min(1).max(120),
  parentId: z.number().int().positive().nullable().optional(),
  accountClass: accountClassEnum.default('asset'),
  subtype: accountSubtypeEnum.optional(),
  institution: z.string().trim().max(120).nullable().optional(),
  mask: z.string().trim().max(16).nullable().optional(),
  color: z.string().trim().max(24).optional(),
  openingBalanceCents: z.number().int().default(0),
  notes: z.string().trim().max(500).nullable().optional(),
});

const updateAccountSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  parentId: z.number().int().positive().nullable().optional(),
  accountClass: accountClassEnum.optional(),
  subtype: accountSubtypeEnum.optional(),
  institution: z.string().trim().max(120).nullable().optional(),
  mask: z.string().trim().max(16).nullable().optional(),
  color: z.string().trim().max(24).optional(),
  isHidden: z.boolean().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

accountsRouter.get('/', (c) => {
  const db = getDb();
  return c.json({ accounts: listLedgerAccounts(db) });
});

accountsRouter.post('/', async (c) => {
  const body = await c.req.json();
  const parsed = createAccountSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }

  const db = getDb();
  const data = parsed.data;
  const subtype =
    data.subtype ??
    (data.accountClass === 'income'
      ? 'income'
      : data.accountClass === 'expense'
        ? 'expense'
        : data.accountClass === 'liability'
          ? 'credit_card'
          : data.accountClass === 'equity'
            ? 'other'
            : 'checking');

  let fullName = data.name;
  if (data.parentId) {
    const parent = db
      .prepare(`SELECT full_name FROM ledger_accounts WHERE id = ?`)
      .get(data.parentId) as { full_name: string } | undefined;
    if (!parent) {
      return c.json({ error: 'Parent account not found' }, 400);
    }
    fullName = `${parent.full_name}:${data.name}`;
  }

  const color = data.color || pickColorForName(fullName);

  try {
    const info = db
      .prepare(
        `INSERT INTO ledger_accounts (
           name, parent_id, full_name, account_class, subtype, institution, mask, color, notes
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        data.name,
        data.parentId ?? null,
        fullName,
        data.accountClass,
        subtype,
        data.institution ?? null,
        data.mask ?? null,
        color,
        data.notes ?? null,
      );

    const newId = Number(info.lastInsertRowid);

    if (data.openingBalanceCents !== 0) {
      const sys = getSystemLedgerAccounts(db);
      createJournalEntry(db, {
        date: new Date().toISOString().slice(0, 10),
        description: 'Opening Balance',
        notes: 'Account opening balance',
        isReviewed: true,
        splits: [
          { accountId: newId, amountCents: data.openingBalanceCents },
          { accountId: sys.openingBalancesId, amountCents: -data.openingBalanceCents },
        ],
      });
    }

    const created = listLedgerAccounts(db).find((a) => a.id === newId);
    return c.json(created, 201);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Failed to create account' },
      409,
    );
  }
});

accountsRouter.patch('/:id', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid account ID' }, 400);
  }

  const parsed = updateAccountSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: parsed.error.flatten() }, 400);
  }

  const db = getDb();
  const existing = db
    .prepare(`SELECT id, name, parent_id, full_name, is_system FROM ledger_accounts WHERE id = ?`)
    .get(id) as
    | { id: number; name: string; parent_id: number | null; full_name: string; is_system: number }
    | undefined;
  if (!existing) {
    return c.json({ error: 'Account not found' }, 404);
  }

  const data = parsed.data;
  const nextName = data.name ?? existing.name;
  const nextParentId = data.parentId !== undefined ? data.parentId : existing.parent_id;

  if (nextParentId === id) {
    return c.json({ error: 'An account cannot be its own parent' }, 400);
  }

  let nextFullName = nextName;
  if (nextParentId) {
    const parent = db
      .prepare(`SELECT full_name FROM ledger_accounts WHERE id = ?`)
      .get(nextParentId) as { full_name: string } | undefined;
    if (!parent) {
      return c.json({ error: 'Parent account not found' }, 400);
    }
    nextFullName = `${parent.full_name}:${nextName}`;
  }

  const sets: string[] = [];
  const params: Record<string, unknown> = { id };

  if (data.name !== undefined || data.parentId !== undefined) {
    sets.push('name = @name', 'parent_id = @parentId', 'full_name = @fullName');
    params.name = nextName;
    params.parentId = nextParentId;
    params.fullName = nextFullName;
  }
  if (data.accountClass !== undefined) {
    sets.push('account_class = @accountClass');
    params.accountClass = data.accountClass;
  }
  if (data.subtype !== undefined) {
    sets.push('subtype = @subtype');
    params.subtype = data.subtype;
  }
  if (data.institution !== undefined) {
    sets.push('institution = @institution');
    params.institution = data.institution;
  }
  if (data.mask !== undefined) {
    sets.push('mask = @mask');
    params.mask = data.mask;
  }
  if (data.color !== undefined) {
    sets.push('color = @color');
    params.color = data.color;
  }
  if (data.isHidden !== undefined) {
    sets.push('is_hidden = @isHidden');
    params.isHidden = data.isHidden ? 1 : 0;
  }
  if (data.notes !== undefined) {
    sets.push('notes = @notes');
    params.notes = data.notes;
  }

  if (sets.length > 0) {
    sets.push(`updated_at = datetime('now')`);
    try {
      const run = db.transaction(() => {
        db.prepare(`UPDATE ledger_accounts SET ${sets.join(', ')} WHERE id = @id`).run(params);

        // Cascade full_name prefix update to child accounts if renamed/reparented
        if (nextFullName !== existing.full_name) {
          const oldPrefix = `${existing.full_name}:`;
          const children = db
            .prepare(`SELECT id, full_name FROM ledger_accounts WHERE full_name LIKE ?`)
            .all(`${oldPrefix}%`) as Array<{ id: number; full_name: string }>;
          const updChild = db.prepare(`UPDATE ledger_accounts SET full_name = ? WHERE id = ?`);
          for (const ch of children) {
            updChild.run(`${nextFullName}:${ch.full_name.slice(oldPrefix.length)}`, ch.id);
          }
        }
      });
      run();
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to update account' },
        409,
      );
    }
  }

  const updated = listLedgerAccounts(db).find((a) => a.id === id);
  return c.json(updated);
});

accountsRouter.post('/:id/calibrate-balance', async (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid account ID' }, 400);
  }

  const parsed = z.object({ currentBalanceCents: z.number().int() }).safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: 'currentBalanceCents must be an integer' }, 400);
  }

  const db = getDb();
  const acc = listLedgerAccounts(db).find((a) => a.id === id);
  if (!acc) {
    return c.json({ error: 'Account not found' }, 404);
  }

  const delta = parsed.data.currentBalanceCents - acc.balanceCents;
  if (delta !== 0) {
    const sys = getSystemLedgerAccounts(db);
    createJournalEntry(db, {
      date: new Date().toISOString().slice(0, 10),
      description: 'Balance Adjustment',
      notes: 'Manual balance calibration',
      isReviewed: true,
      splits: [
        { accountId: id, amountCents: delta },
        { accountId: sys.openingBalancesId, amountCents: -delta },
      ],
    });
  }

  const updated = listLedgerAccounts(db).find((a) => a.id === id);
  return c.json(updated);
});

accountsRouter.post('/match-transfers', (c) => {
  const db = getDb();
  const matchedPairs = autoMergeTransfers(db);
  return c.json({ matchedPairs });
});

accountsRouter.delete('/:id', (c) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: 'Invalid account ID' }, 400);
  }
  const db = getDb();
  const existing = db
    .prepare(`SELECT id, is_system FROM ledger_accounts WHERE id = ?`)
    .get(id) as { id: number; is_system: number } | undefined;
  if (!existing) {
    return c.json({ error: 'Account not found' }, 404);
  }
  if (existing.is_system === 1) {
    return c.json({ error: 'System accounts cannot be deleted' }, 400);
  }

  const splitCount = (
    db.prepare(`SELECT COUNT(*) AS c FROM splits WHERE account_id = ?`).get(id) as { c: number }
  ).c;
  if (splitCount > 0) {
    return c.json(
      { error: `Cannot delete account with ${splitCount} existing splits. Reassign them first.` },
      409,
    );
  }

  const childCount = (
    db.prepare(`SELECT COUNT(*) AS c FROM ledger_accounts WHERE parent_id = ?`).get(id) as { c: number }
  ).c;
  if (childCount > 0) {
    return c.json({ error: 'Cannot delete account that has sub-accounts.' }, 409);
  }

  db.prepare(`DELETE FROM ledger_accounts WHERE id = ?`).run(id);
  return c.json({ deleted: true });
});
