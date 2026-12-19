import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { commitImport, previewImport } from './import-service.js';

describe('cross-source and edit-resilient transaction deduplication', () => {
  it('deduplicates Simplifi transactions against later U.S. Bank CSV imports despite payee rewrites, date shifts, and manual edits', () => {
    const db = openDatabase(':memory:');

    const simplifiCsv = `Date,Account,Payee,Category,Tags,Notes,Amount,State
11/20/2026,Credit Card - 4321,Payment Thank You,Transfer:Credit Card Payment,,,250.00,Cleared
11/23/2026,Credit Card - 4321,Beverages & More,Dining & Drinks,,,-37.56,Cleared
12/10/2026,Credit Card - 4321,Burger Joint Downtown,Dining & Drinks,,,-10.49,Cleared
12/12/2026,Credit Card - 4321,Target,Shopping,,,-42.15,Cleared
12/12/2026,Credit Card - 4321,Cloud Host,Utilities,,,-5.00,Cleared
`;

    const first = commitImport(db, {
      content: simplifiCsv,
      filename: 'simplifi-export.csv',
    });
    expect(first.batch.rowsImported).toBe(5);

    // Simulate manual user edits to category, payee, and notes on existing transactions
    const diningCat = db
      .prepare(`SELECT id FROM categories WHERE full_name = 'Dining & Drinks'`)
      .get() as { id: number };
    db.prepare(
      `UPDATE transactions SET payee = 'My Custom Target Label', category_id = ?, notes = 'Manually categorized'
       WHERE original_payee = 'Target'`,
    ).run(diningCat.id);

    // Now import a direct U.S. Bank Credit Card CSV covering the overlapping window + new charges:
    // - 11/20 PAYMENT   THANK YOU: same day, multi-space payee -> duplicate
    // - 11/23 SP BEVMO ...: same day, completely rewritten payee -> duplicate
    // - 12/14 BURGER JOINT DOWNTOWN ...: +4 day posting shift -> duplicate
    // - 12/14 TARGET T-0321 ...: +2 day posting shift + user edited payee/category -> duplicate
    // - 12/14 CLOUD HOST #1 (-5.00): matches existing 12/12 -5.00 -> duplicate
    // - 12/14 CLOUD HOST #2 (-5.00): second identical charge -> NEW (1-to-1 matching!)
    // - 12/16 ONLINE RETAILER (-50.29): brand new charge -> NEW
    const usbankCreditCsv = `"Date","Transaction","Name","Memo","Amount"
"2026-11-20","CREDIT","PAYMENT   THANK YOU","WEB AUTOMTC; 00300; ; ; ; ;","250.00"
"2026-11-23","DEBIT","SP BEVMO               187-77723866  CA","24000000000000000000001; 05921; ; ; ; ;","-37.56"
"2026-12-14","DEBIT","BURGER JOINT DOWNTOWN  MAIN ST       CA","24000000000000000000002; 05814; ; ; ; ;","-10.49"
"2026-12-14","DEBIT","TARGET T-0321          MAIN ST       CA","24000000000000000000003; 05310; ; ; ; ;","-42.15"
"2026-12-14","DEBIT","CLOUD HOST *AAA111     WWW.CLOUD.CO  CA","24000000000000000000004; 04816; ; ; ; ;","-5.00"
"2026-12-14","DEBIT","CLOUD HOST *BBB222     WWW.CLOUD.CO  CA","24000000000000000000005; 04816; ; ; ; ;","-5.00"
"2026-12-16","DEBIT","ONLINE RETAILER*XYZ    Example.com   WA","24000000000000000000006; 05942; ; ; ; ;","-50.29"
`;

    const preview = previewImport(db, {
      content: usbankCreditCsv,
      filename: 'Credit Card - 4321_11-19-2026_12-23-2026.csv',
    });
    expect(preview.accountsDetected).toEqual(['Credit Card - 4321']);
    expect(preview.rowsDuplicate).toBe(5);
    expect(preview.rowsNew).toBe(2);

    const committed = commitImport(db, {
      content: usbankCreditCsv,
      filename: 'Credit Card - 4321_11-19-2026_12-23-2026.csv',
    });
    expect(committed.batch.rowsImported).toBe(2);
    expect(committed.batch.rowsSkipped).toBe(5);

    // Manual edit on Target row is preserved untouched
    const targetRow = db
      .prepare(`SELECT payee, category_id, notes FROM transactions WHERE original_payee = 'Target'`)
      .get() as { payee: string; category_id: number; notes: string };
    expect(targetRow).toEqual({
      payee: 'My Custom Target Label',
      category_id: diningCat.id,
      notes: 'Manually categorized',
    });

    // Re-importing the exact same bank CSV skips all 7 rows
    const reimport = commitImport(db, {
      content: usbankCreditCsv,
      filename: 'Credit Card - 4321_11-19-2026_12-23-2026.csv',
    });
    expect(reimport.batch.rowsImported).toBe(0);
    expect(reimport.batch.rowsSkipped).toBe(7);

    // A later bank CSV from the SAME importer with another -5.00 charge 2 days later is NOT falsely skipped
    const nextExportCsv = `"Date","Transaction","Name","Memo","Amount"
"2026-12-16","DEBIT","CLOUD HOST *CCC333     WWW.CLOUD.CO  CA","24000000000000000000007; 04816; ; ; ; ;","-5.00"
`;
    const nextRes = commitImport(db, {
      content: nextExportCsv,
      filename: 'Credit Card - 4321_12-15-2026_12-23-2026.csv',
    });
    expect(nextRes.batch.rowsImported).toBe(1);
    expect(nextRes.batch.rowsSkipped).toBe(0);

    db.close();
  });

  it('deduplicates same-source re-imports when filename/accountId override changes and deduplicates manual entries', () => {
    const db = openDatabase(':memory:');
    const accRes = db
      .prepare(
        `INSERT INTO accounts (name, institution, account_type, mask) VALUES ('My Checking', 'U.S. Bank', 'checking', '8888')`,
      )
      .run();
    const accountId = Number(accRes.lastInsertRowid);

    // Manually entered transaction (import_source = NULL, dedup_hash = NULL)
    const uncat = db
      .prepare(`SELECT id FROM categories WHERE full_name = 'Uncategorized'`)
      .get() as { id: number };
    db.prepare(
      `INSERT INTO transactions (account_id, date, payee, original_payee, category_id, amount_cents)
       VALUES (?, '2026-12-10', 'Local Bakery', 'Local Bakery', ?, -1425)`,
    ).run(accountId, uncat.id);

    const bankCsv = `"Date","Transaction","Name","Memo","Amount"
"2026-12-10","DEBIT","LOCAL BAKERY #12","Download from usbank.com.","-14.25"
"2026-12-11","DEBIT","CORNER MARKET","Download from usbank.com.","-28.50"
`;

    // Import #1 via filename auto-match (no accountId override)
    const r1 = commitImport(db, {
      content: bankCsv,
      filename: 'Checking - 8888_12-01-2026_12-15-2026.csv',
    });
    expect(r1.batch.rowsImported).toBe(1); // Local Bakery skipped via manual-entry cross-source match
    expect(r1.batch.rowsSkipped).toBe(1);

    // Import #2 of the same CSV using explicit accountId override and a generic filename (different dedup_hash!)
    const r2 = commitImport(db, {
      content: bankCsv,
      filename: 'export.csv',
      accountId,
    });
    expect(r2.batch.rowsImported).toBe(0);
    expect(r2.batch.rowsSkipped).toBe(2);

    db.close();
  });
});
