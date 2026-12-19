import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { commitImport, previewImport } from '../services/import-service.js';
import { detectImporter } from './registry.js';

const CHASE_SAMPLE = `Transaction Date,Post Date,Description,Category,Type,Amount,Memo
12/09/2026,12/11/2026,CORNER MARKET #101,Groceries,Sale,-12.50,
12/04/2026,12/06/2026,LOCAL PIZZA,Food & Drink,Sale,-18.00,
11/29/2026,11/30/2026,STATEMENT CREDIT,Fees & Adjustments,Adjustment,50.00,
11/20/2026,11/20/2026,AUTOMATIC PAYMENT - THANK YOU,,Payment,250.00,
`;

describe('Chase Credit Card CSV importer', () => {
  it('auto-detects Chase CSV header and filename', () => {
    expect(detectImporter(CHASE_SAMPLE, 'Chase6844_Activity_20261213.csv')?.id).toBe(
      'chase_credit_csv',
    );
  });

  it('routes into an explicit target account, maps categories & payments, and deduplicates cleanly', () => {
    const db = openDatabase(':memory:');
    const accInfo = db
      .prepare(
        `INSERT INTO ledger_accounts (name, full_name, account_class, subtype, institution, mask)
         VALUES ('United Explorer', 'United Explorer', 'liability', 'credit_card', 'Chase', '6844')`,
      )
      .run();
    const accountId = Number(accInfo.lastInsertRowid);

    const previewAuto = previewImport(db, {
      content: CHASE_SAMPLE,
      filename: 'Chase6844_Activity_20261213.csv',
    });
    expect(previewAuto.accountsDetected).toEqual(['United Explorer']);
    expect(previewAuto.newAccounts).toEqual([]);
    expect(previewAuto.rowsNew).toBe(4);

    const commit1 = commitImport(db, {
      content: CHASE_SAMPLE,
      filename: 'renamed-export.csv',
      accountId,
    });
    expect(commit1.accountsCreated).toBe(0);
    expect(commit1.batch.rowsImported).toBe(4);

    // Food & Drink mapped to Dining & Drinks expense offset split
    const pizza = db
      .prepare(
        `SELECT ao.full_name, sb.amount_cents
         FROM journal_entries e
         JOIN splits sb ON sb.entry_id = e.id AND sb.account_id = ?
         JOIN splits so ON so.entry_id = e.id AND so.id != sb.id
         JOIN ledger_accounts ao ON ao.id = so.account_id
         WHERE e.description = 'LOCAL PIZZA'`,
      )
      .get(accountId) as { full_name: string; amount_cents: number };
    expect(pizza.full_name).toBe('Dining & Drinks');
    expect(pizza.amount_cents).toBe(-1800);

    // Unmatched CC payment routes to Equity:Imbalance until paired with checking leg
    const payment = db
      .prepare(
        `SELECT ao.full_name, sb.amount_cents
         FROM journal_entries e
         JOIN splits sb ON sb.entry_id = e.id AND sb.account_id = ?
         JOIN splits so ON so.entry_id = e.id AND so.id != sb.id
         JOIN ledger_accounts ao ON ao.id = so.account_id
         WHERE e.description LIKE 'AUTOMATIC PAYMENT%'`,
      )
      .get(accountId) as { full_name: string; amount_cents: number };
    expect(payment.full_name).toBe('Equity:Imbalance');
    expect(payment.amount_cents).toBe(25000);

    // Re-importing into the same accountId skips all 4 rows cleanly
    const commit2 = commitImport(db, {
      content: CHASE_SAMPLE,
      filename: 'another-name.csv',
      accountId,
    });
    expect(commit2.batch.rowsImported).toBe(0);
    expect(commit2.batch.rowsSkipped).toBe(4);

    db.close();
  });
});
