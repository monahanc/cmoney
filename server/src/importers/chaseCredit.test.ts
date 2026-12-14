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
        `INSERT INTO accounts (name, institution, account_type, mask) VALUES ('United Explorer', 'Chase', 'credit_card', '6844')`,
      )
      .run();
    const accountId = Number(accInfo.lastInsertRowid);

    // Works both via auto-matching mask 6844 and via explicit accountId override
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

    // Food & Drink mapped to Dining & Drinks; Payment marked as transfer & excluded
    const pizza = db
      .prepare(
        `SELECT c.full_name, t.amount_cents, t.is_transfer FROM transactions t JOIN categories c ON c.id = t.category_id WHERE t.payee = 'LOCAL PIZZA'`,
      )
      .get() as { full_name: string; amount_cents: number; is_transfer: number };
    expect(pizza.full_name).toBe('Dining & Drinks');
    expect(pizza.amount_cents).toBe(-1800);
    expect(pizza.is_transfer).toBe(0);

    const payment = db
      .prepare(
        `SELECT c.full_name, t.is_transfer, t.is_excluded FROM transactions t JOIN categories c ON c.id = t.category_id WHERE t.payee LIKE 'AUTOMATIC PAYMENT%'`,
      )
      .get() as { full_name: string; is_transfer: number; is_excluded: number };
    expect(payment.full_name).toBe('Transfer:Credit Card Payment');
    expect(payment.is_transfer).toBe(1);
    expect(payment.is_excluded).toBe(1);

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
