import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { commitImport, previewImport } from '../services/import-service.js';
import { detectImporter } from './registry.js';

const USBANK_CHECKING_SAMPLE = `Date,Transaction,Name,Memo,Amount
2026-11-19,CREDIT,INTEREST PAID THIS PERIOD,Download from usbank.com.,0.42
2026-11-18,DEBIT,CORNER GROCERY #204,Download from usbank.com.,-64.15
2026-11-15,DEBIT,ONLINE BANKING TRANSFER TO SAVINGS,Download from usbank.com. Monthly save,-500.00
2026-11-14,DEBIT,CHASE CREDIT CRD EPAY,Download from usbank.com.,-325.00
`;

const USBANK_SAVINGS_SAMPLE = `Date,Transaction,Name,Memo,Amount
2026-11-19,CREDIT,INTEREST PAID THIS PERIOD,Download from usbank.com.,12.85
2026-11-15,CREDIT,ONLINE BANKING TRANSFER FROM CHECKING,Download from usbank.com.,500.00
`;

const USBANK_CREDIT_SAMPLE = `Date,Transaction,Name,Memo,Amount
2026-12-16,DEBIT,ONLINE RETAILER*AB12CD34 Example.com WA,"24000000000000000000001; 05942; ; ; ; ;",-48.75
2026-12-12,DEBIT,LOCAL COFFEE SHOP,"24000000000000000000002; 05814; ; ; ; ;",-6.50
2026-12-10,CREDIT,AUTOMATIC PAYMENT - THANK YOU,"24000000000000000000003; 00000; ; ; ; ;",325.00
`;

const USBANK_TSV_SAMPLE = `Date\tTransaction\tName\tMemo\tAmount
2026-11-19\tCREDIT\tINTEREST PAID THIS PERIOD\tDownload from usbank.com.\t0.42
`;

describe('U.S. Bank Banking CSV importer (Checking, Savings & Credit Card)', () => {
  it('auto-detects U.S. Bank CSV and pasted TSV headers without colliding with Advisors', () => {
    expect(detectImporter(USBANK_CHECKING_SAMPLE, 'Checking - 1234_2026-11-01_2026-11-30.csv')?.id).toBe(
      'usbank_banking_csv',
    );
    expect(detectImporter(USBANK_SAVINGS_SAMPLE, 'Savings - 5678_2026-11-01_2026-11-30.csv')?.id).toBe(
      'usbank_banking_csv',
    );
    expect(detectImporter(USBANK_CREDIT_SAMPLE, 'Credit Card - 9012_2026-12-01_2026-12-19.csv')?.id).toBe(
      'usbank_banking_csv',
    );
    expect(detectImporter(USBANK_TSV_SAMPLE, 'pasted-activity.csv')?.id).toBe('usbank_banking_csv');
  });

  it('imports Checking, Savings, and Credit Card accounts, strips boilerplate memos, and merges transfers', () => {
    const db = openDatabase(':memory:');
    db.prepare(
      `INSERT INTO ledger_accounts (name, full_name, account_class, subtype, institution, mask) VALUES
       ('U.S. Bank Checking - 1234', 'U.S. Bank Checking - 1234', 'asset', 'checking', 'U.S. Bank', '1234'),
       ('U.S. Bank Savings - 5678', 'U.S. Bank Savings - 5678', 'asset', 'savings', 'U.S. Bank', '5678'),
       ('U.S. Bank Cash+ - 9012', 'U.S. Bank Cash+ - 9012', 'liability', 'credit_card', 'U.S. Bank', '9012')`,
    ).run();

    const previewChecking = previewImport(db, {
      content: USBANK_CHECKING_SAMPLE,
      filename: 'Checking - 1234_2026-11-01_2026-11-30.csv',
    });
    expect(previewChecking.accountsDetected).toEqual(['U.S. Bank Checking - 1234']);
    expect(previewChecking.newAccounts).toEqual([]);
    expect(previewChecking.rowsNew).toBe(4);

    const checkingRes = commitImport(db, {
      content: USBANK_CHECKING_SAMPLE,
      filename: 'Checking - 1234_2026-11-01_2026-11-30.csv',
    });
    expect(checkingRes.accountsCreated).toBe(0);
    expect(checkingRes.batch.rowsImported).toBe(4);

    const savingsRes = commitImport(db, {
      content: USBANK_SAVINGS_SAMPLE,
      filename: 'Savings - 5678_2026-11-01_2026-11-30.csv',
    });
    expect(savingsRes.accountsCreated).toBe(0);
    expect(savingsRes.batch.rowsImported).toBe(2);
    // Checking -> Savings $500 transfer merges into a single 2-split entry!
    expect(savingsRes.transfersMatched).toBe(1);

    const creditRes = commitImport(db, {
      content: USBANK_CREDIT_SAMPLE,
      filename: 'Credit Card - 9012_2026-12-01_2026-12-19.csv',
    });
    expect(creditRes.accountsCreated).toBe(0);
    expect(creditRes.batch.rowsImported).toBe(3);

    // Interest row classified as income offset and boilerplate memo stripped
    const interest = db
      .prepare(
        `SELECT ao.full_name, sb.amount_cents, e.notes
         FROM journal_entries e
         JOIN splits sb ON sb.entry_id = e.id AND sb.amount_cents = 42
         JOIN splits so ON so.entry_id = e.id AND so.id != sb.id
         JOIN ledger_accounts ao ON ao.id = so.account_id
         WHERE e.description = 'INTEREST PAID THIS PERIOD'`,
      )
      .get() as { full_name: string; amount_cents: number; notes: string | null };
    expect(interest.full_name).toBe('Personal Income:Interest Earned');
    expect(interest.notes).toBeNull();

    // Meaningful suffix after boilerplate is preserved & transfer merged between Checking and Savings
    const transferSplits = db
      .prepare(
        `SELECT a.name, s.amount_cents, e.notes
         FROM journal_entries e
         JOIN splits s ON s.entry_id = e.id
         JOIN ledger_accounts a ON a.id = s.account_id
         WHERE e.description = 'ONLINE BANKING TRANSFER TO SAVINGS'
         ORDER BY s.amount_cents ASC`,
      )
      .all() as Array<{ name: string; amount_cents: number; notes: string | null }>;
    expect(transferSplits).toEqual([
      { name: 'U.S. Bank Checking - 1234', amount_cents: -50000, notes: 'Monthly save' },
      { name: 'U.S. Bank Savings - 5678', amount_cents: 50000, notes: 'Monthly save' },
    ]);

    // Credit card acquirer reference memo stripped
    const purchase = db
      .prepare(
        `SELECT s.amount_cents, e.notes
         FROM journal_entries e
         JOIN splits s ON s.entry_id = e.id
         JOIN ledger_accounts a ON a.id = s.account_id
         WHERE e.description LIKE 'ONLINE RETAILER%' AND a.account_class = 'liability'`,
      )
      .get() as { amount_cents: number; notes: string | null };
    expect(purchase.amount_cents).toBe(-4875);
    expect(purchase.notes).toBeNull();

    // Re-importing skips all rows cleanly
    const dupRes = commitImport(db, {
      content: USBANK_CREDIT_SAMPLE,
      filename: 'Credit Card - 9012_2026-12-01_2026-12-19.csv',
    });
    expect(dupRes.batch.rowsImported).toBe(0);
    expect(dupRes.batch.rowsSkipped).toBe(3);

    db.close();
  });

  it('infers credit_card from acquirer-reference memos when filename is generic and supports target account override', () => {
    const db = openDatabase(':memory:');
    const preview = previewImport(db, {
      content: USBANK_CREDIT_SAMPLE,
      filename: 'pasted-activity.csv',
    });
    expect(preview.accountsDetected).toEqual(['U.S. Bank Credit Card']);

    const acc = db
      .prepare(
        `INSERT INTO ledger_accounts (name, full_name, account_class, subtype, institution, mask)
         VALUES ('My U.S. Bank Card', 'My U.S. Bank Card', 'liability', 'credit_card', 'U.S. Bank', '9012')`,
      )
      .run();
    const res = commitImport(db, {
      content: USBANK_CREDIT_SAMPLE,
      filename: 'pasted-activity.csv',
      accountId: Number(acc.lastInsertRowid),
    });
    expect(res.accountsCreated).toBe(0);
    expect(res.batch.rowsImported).toBe(3);

    db.close();
  });

  it('handles US-dated filenames, multi-space payment payees, card metadata memos, and auto-merges U.S. Bank CC payments', () => {
    const checkingCsv = `"Date","Transaction","Name","Memo","Amount"
"2026-11-20","DEBIT","WEB AUTHORIZED PMT U.S. BANK","Download from usbank.com.","-410.25"
"2026-11-22","DEBIT","WEB AUTHORIZED PMT CITI AUTOPAY","Download from usbank.com.","-120.00"
"2026-11-23","DEBIT","WEB AUTHORIZED PMT BILT PAYMENT","Download from usbank.com.","-850.00"
"2026-11-24","CREDIT","BRANCH PHONE XFR DEP 4321","Download from usbank.com.","1000.00"
`;
    const creditCsv = `"Date","Transaction","Name","Memo","Amount"
"2026-11-20","CREDIT","PAYMENT   THANK YOU","WEB AUTOMTC; 00300; ; ; ; ;","410.25"
"2026-11-21","DEBIT","SAMPLE GROCERY STORE","24000000000000000000009; 05411; ; ; ; ;","-52.10"
`;

    const db = openDatabase(':memory:');

    const checkingRes = commitImport(db, {
      content: checkingCsv,
      filename: 'Checking - 2025_11-19-2026_12-23-2026.csv',
    });
    expect(checkingRes.accountsCreated).toBe(1);
    expect(checkingRes.batch.rowsImported).toBe(4);

    const creditRes = commitImport(db, {
      content: creditCsv,
      filename: 'Credit Card - 4321_11-19-2026_12-23-2026.csv',
    });
    expect(creditRes.accountsCreated).toBe(1);
    expect(creditRes.batch.rowsImported).toBe(2);
    expect(creditRes.transfersMatched).toBe(1);

    const accounts = db
      .prepare(
        `SELECT name, mask, subtype FROM ledger_accounts
         WHERE account_class IN ('asset', 'liability') AND subtype != 'receivable'
         ORDER BY name`,
      )
      .all() as Array<{ name: string; mask: string | null; subtype: string }>;
    expect(accounts).toEqual([
      { name: 'U.S. Bank Checking - 2025', mask: '2025', subtype: 'checking' },
      { name: 'U.S. Bank Credit Card - 4321', mask: '4321', subtype: 'credit_card' },
    ]);

    // The $410.25 Checking payment and Credit Card payment merged into ONE balanced 2-split entry!
    const mergedSplits = db
      .prepare(
        `SELECT a.name, s.amount_cents, e.notes
         FROM journal_entries e
         JOIN splits s ON s.entry_id = e.id
         JOIN ledger_accounts a ON a.id = s.account_id
         WHERE e.description = 'WEB AUTHORIZED PMT U.S. BANK'
         ORDER BY s.amount_cents ASC`,
      )
      .all() as Array<{ name: string; amount_cents: number; notes: string | null }>;
    expect(mergedSplits).toEqual([
      { name: 'U.S. Bank Checking - 2025', amount_cents: -41025, notes: null },
      { name: 'U.S. Bank Credit Card - 4321', amount_cents: 41025, notes: null },
    ]);

    db.close();
  });
});
