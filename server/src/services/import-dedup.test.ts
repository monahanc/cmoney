import { describe, expect, it } from 'vitest';
import { getSystemLedgerAccounts, openDatabase } from '../db/database.js';
import { commitImport, previewImport } from './import-service.js';
import { createJournalEntry, reassignEntryOffsetAccount } from './ledger.js';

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

    // Simulate manual user edits to offset account, description, and notes
    const diningAcc = db
      .prepare(`SELECT id FROM ledger_accounts WHERE full_name = 'Dining & Drinks'`)
      .get() as { id: number };
    const targetEntry = db
      .prepare(`SELECT id FROM journal_entries WHERE original_description = 'Target'`)
      .get() as { id: number };
    db.prepare(
      `UPDATE journal_entries SET description = 'My Custom Target Label', notes = 'Manually categorized' WHERE id = ?`,
    ).run(targetEntry.id);
    reassignEntryOffsetAccount(db, targetEntry.id, diningAcc.id);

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

    // Manual edit on Target entry is preserved untouched
    const targetRow = db
      .prepare(
        `SELECT e.description, e.notes, so.account_id AS offset_id
         FROM journal_entries e
         JOIN splits so ON so.entry_id = e.id AND so.amount_cents > 0
         WHERE e.id = ?`,
      )
      .get(targetEntry.id) as { description: string; notes: string; offset_id: number };
    expect(targetRow).toEqual({
      description: 'My Custom Target Label',
      notes: 'Manually categorized',
      offset_id: diningAcc.id,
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
        `INSERT INTO ledger_accounts (name, full_name, account_class, subtype, institution, mask)
         VALUES ('My Checking', 'My Checking', 'asset', 'checking', 'U.S. Bank', '8888')`,
      )
      .run();
    const accountId = Number(accRes.lastInsertRowid);
    const sys = getSystemLedgerAccounts(db);

    createJournalEntry(db, {
      date: '2026-12-10',
      description: 'Local Bakery',
      splits: [
        { accountId, amountCents: -1425 },
        { accountId: sys.imbalanceId, amountCents: 1425 },
      ],
    });

    const bankCsv = `"Date","Transaction","Name","Memo","Amount"
"2026-12-10","DEBIT","LOCAL BAKERY #12","Download from usbank.com.","-14.25"
"2026-12-11","DEBIT","CORNER MARKET","Download from usbank.com.","-28.50"
`;

    const r1 = commitImport(db, {
      content: bankCsv,
      filename: 'Checking - 8888_12-01-2026_12-15-2026.csv',
    });
    expect(r1.batch.rowsImported).toBe(1);
    expect(r1.batch.rowsSkipped).toBe(1);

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
