import { describe, expect, it } from 'vitest';
import { getSystemLedgerAccounts, openDatabase } from '../db/database.js';
import {
  createJournalEntry,
  hydrateJournalEntries,
  listLedgerAccounts,
  updateJournalEntry,
} from './ledger.js';

describe('Double-entry ledger & split transactions', () => {
  it('rejects unbalanced journal entries and supports 4-person reimbursable dinner splits', () => {
    const db = openDatabase(':memory:');
    const sys = getSystemLedgerAccounts(db);

    const cardId = Number(
      db
        .prepare(
          `INSERT INTO ledger_accounts (name, full_name, account_class, subtype)
           VALUES ('Credit Card - 1234', 'Credit Card - 1234', 'liability', 'credit_card')`,
        )
        .run().lastInsertRowid,
    );
    const checkingId = Number(
      db
        .prepare(
          `INSERT INTO ledger_accounts (name, full_name, account_class, subtype)
           VALUES ('Checking - 9999', 'Checking - 9999', 'asset', 'checking')`,
        )
        .run().lastInsertRowid,
    );
    const diningId = Number(
      db
        .prepare(
          `INSERT INTO ledger_accounts (name, full_name, account_class, subtype)
           VALUES ('Dining & Drinks', 'Dining & Drinks', 'expense', 'expense')`,
        )
        .run().lastInsertRowid,
    );

    // Rejects unbalanced splits
    expect(() =>
      createJournalEntry(db, {
        date: '2026-12-10',
        description: 'Unbalanced',
        splits: [
          { accountId: cardId, amountCents: -20000 },
          { accountId: diningId, amountCents: 15000 },
        ],
      }),
    ).toThrow(/out of balance/i);

    // 4-person dinner: $200 charged to card -> $50 Dining + $150 Assets:Reimbursable
    const dinner = createJournalEntry(db, {
      date: '2026-12-10',
      description: 'Group Dinner',
      splits: [
        { accountId: cardId, amountCents: -20000 },
        { accountId: diningId, amountCents: 5000, memo: 'My 1/4 share' },
        { accountId: sys.reimbursableId, amountCents: 15000, memo: '3 friends owed' },
      ],
    });
    expect(dinner.isSplit).toBe(true);
    expect(dinner.splits).toHaveLength(3);

    // Friends pay back $150 via Venmo into Checking -> clears Assets:Reimbursable to $0
    createJournalEntry(db, {
      date: '2026-12-11',
      description: 'Venmo from friends',
      splits: [
        { accountId: checkingId, amountCents: 15000 },
        { accountId: sys.reimbursableId, amountCents: -15000 },
      ],
    });

    // Also test direct reimbursement crediting Dining expense directly
    createJournalEntry(db, {
      date: '2026-12-12',
      description: 'Coffee run',
      splits: [
        { accountId: cardId, amountCents: -2000 },
        { accountId: diningId, amountCents: 2000 },
      ],
    });
    createJournalEntry(db, {
      date: '2026-12-12',
      description: 'Venmo coffee payback',
      splits: [
        { accountId: checkingId, amountCents: 1000 },
        { accountId: diningId, amountCents: -1000 },
      ],
    });

    const balances = new Map(listLedgerAccounts(db).map((a) => [a.id, a.balanceCents]));
    expect(balances.get(diningId)).toBe(6000); // $50 dinner + ($20 - $10) coffee = $60 net!
    expect(balances.get(sys.reimbursableId)).toBe(0); // Fully repaid!
    expect(balances.get(cardId)).toBe(-22000);
    expect(balances.get(checkingId)).toBe(16000);

    // Editing splits preserves entry integrity and updates running balance
    const updated = updateJournalEntry(db, dinner.id, {
      description: 'Group Dinner (Edited)',
      splits: [
        { accountId: cardId, amountCents: -20000 },
        { accountId: diningId, amountCents: 6000 },
        { accountId: sys.reimbursableId, amountCents: 14000 },
      ],
    });
    expect(updated?.description).toBe('Group Dinner (Edited)');
    const [reloaded] = hydrateJournalEntries(db, [dinner.id], cardId);
    expect(reloaded.runningBalanceCents).toBe(-20000);

    // Investment account uses latest holdings snapshot market value for balance_cents
    const brokerageId = Number(
      db
        .prepare(
          `INSERT INTO ledger_accounts (name, full_name, account_class, subtype)
           VALUES ('Brokerage', 'Brokerage', 'asset', 'investment')`,
        )
        .run().lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO investment_snapshots (account_id, as_of_date, source_type, filename, total_value_cents, holdings_count)
       VALUES (?, '2026-12-01', 'schwab_positions', 'old.csv', 10000000, 5),
              (?, '2026-12-19', 'schwab_positions', 'new.csv', 12500000, 6)`,
    ).run(brokerageId, brokerageId);

    const updatedBalances = new Map(listLedgerAccounts(db).map((a) => [a.id, a.balanceCents]));
    expect(updatedBalances.get(brokerageId)).toBe(12500000);

    db.close();
  });
});
