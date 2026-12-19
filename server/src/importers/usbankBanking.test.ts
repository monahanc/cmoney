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

  it('imports Checking, Savings, and Credit Card accounts, strips boilerplate memos, and links transfers', () => {
    const db = openDatabase(':memory:');
    db.prepare(
      `INSERT INTO accounts (name, institution, account_type, mask) VALUES
       ('U.S. Bank Checking - 1234', 'U.S. Bank', 'checking', '1234'),
       ('U.S. Bank Savings - 5678', 'U.S. Bank', 'savings', '5678'),
       ('U.S. Bank Cash+ - 9012', 'U.S. Bank', 'credit_card', '9012')`,
    ).run();

    // Auto-matches existing accounts by mask from filename (ignoring date years like 2026)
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
    // Checking -> Savings $500 transfer pairs automatically
    expect(savingsRes.transfersMatched).toBe(1);

    const creditRes = commitImport(db, {
      content: USBANK_CREDIT_SAMPLE,
      filename: 'Credit Card - 9012_2026-12-01_2026-12-19.csv',
    });
    expect(creditRes.accountsCreated).toBe(0);
    expect(creditRes.batch.rowsImported).toBe(3);

    // Interest row classified as income and boilerplate memo stripped
    const interest = db
      .prepare(
        `SELECT c.full_name, t.amount_cents, t.notes, t.is_excluded
         FROM transactions t JOIN categories c ON c.id = t.category_id
         WHERE t.payee = 'INTEREST PAID THIS PERIOD' AND t.amount_cents = 42`,
      )
      .get() as { full_name: string; amount_cents: number; notes: string | null; is_excluded: number };
    expect(interest.full_name).toBe('Personal Income:Interest Earned');
    expect(interest.notes).toBeNull();
    expect(interest.is_excluded).toBe(0);

    // Meaningful suffix after boilerplate is preserved
    const transfer = db
      .prepare(
        `SELECT c.full_name, t.notes, t.is_transfer, t.is_excluded
         FROM transactions t JOIN categories c ON c.id = t.category_id
         WHERE t.payee = 'ONLINE BANKING TRANSFER TO SAVINGS'`,
      )
      .get() as { full_name: string; notes: string | null; is_transfer: number; is_excluded: number };
    expect(transfer.full_name).toBe('Transfer');
    expect(transfer.notes).toBe('Monthly save');
    expect(transfer.is_transfer).toBe(1);
    expect(transfer.is_excluded).toBe(1);

    // Credit card acquirer reference memo stripped & payment marked as transfer
    const purchase = db
      .prepare(
        `SELECT t.amount_cents, t.notes, t.is_transfer
         FROM transactions t WHERE t.payee LIKE 'ONLINE RETAILER%'`,
      )
      .get() as { amount_cents: number; notes: string | null; is_transfer: number };
    expect(purchase.amount_cents).toBe(-4875);
    expect(purchase.notes).toBeNull();
    expect(purchase.is_transfer).toBe(0);

    const ccPayment = db
      .prepare(
        `SELECT c.full_name, t.amount_cents, t.is_transfer, t.is_excluded
         FROM transactions t JOIN categories c ON c.id = t.category_id
         WHERE t.payee = 'AUTOMATIC PAYMENT - THANK YOU'`,
      )
      .get() as { full_name: string; amount_cents: number; is_transfer: number; is_excluded: number };
    expect(ccPayment.full_name).toBe('Transfer:Credit Card Payment');
    expect(ccPayment.amount_cents).toBe(32500);
    expect(ccPayment.is_transfer).toBe(1);
    expect(ccPayment.is_excluded).toBe(1);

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
        `INSERT INTO accounts (name, institution, account_type, mask) VALUES ('My U.S. Bank Card', 'U.S. Bank', 'credit_card', '9012')`,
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

  it('handles US-dated filenames, multi-space payment payees, card metadata memos, and auto-links U.S. Bank CC payments', () => {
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
      .prepare(`SELECT name, mask, account_type FROM accounts ORDER BY name`)
      .all() as Array<{ name: string; mask: string | null; account_type: string }>;
    expect(accounts).toEqual([
      { name: 'U.S. Bank Checking - 2025', mask: '2025', account_type: 'checking' },
      { name: 'U.S. Bank Credit Card - 4321', mask: '4321', account_type: 'credit_card' },
    ]);

    const rows = db
      .prepare(
        `SELECT t.payee, c.full_name, t.is_transfer, t.is_excluded, t.transfer_pair_id, t.notes
         FROM transactions t
         JOIN categories c ON c.id = t.category_id
         ORDER BY t.id`,
      )
      .all() as Array<{
      payee: string;
      full_name: string;
      is_transfer: number;
      is_excluded: number;
      transfer_pair_id: number | null;
      notes: string | null;
    }>;

    const usBankPmt = rows.find((r) => r.payee === 'WEB AUTHORIZED PMT U.S. BANK');
    const ccThankYou = rows.find((r) => r.payee === 'PAYMENT   THANK YOU');
    expect(usBankPmt?.full_name).toBe('Transfer:Credit Card Payment');
    expect(usBankPmt?.is_transfer).toBe(1);
    expect(usBankPmt?.transfer_pair_id).not.toBeNull();
    expect(ccThankYou?.full_name).toBe('Transfer:Credit Card Payment');
    expect(ccThankYou?.is_transfer).toBe(1);
    expect(ccThankYou?.notes).toBeNull();
    expect(ccThankYou?.transfer_pair_id).not.toBeNull();

    const citiPmt = rows.find((r) => r.payee === 'WEB AUTHORIZED PMT CITI AUTOPAY');
    expect(citiPmt?.full_name).toBe('Transfer:Credit Card Payment');
    expect(citiPmt?.is_transfer).toBe(1);

    const biltPmt = rows.find((r) => r.payee === 'WEB AUTHORIZED PMT BILT PAYMENT');
    expect(biltPmt?.full_name).toBe('Transfer:Credit Card Payment');
    expect(biltPmt?.is_transfer).toBe(1);

    const xfr = rows.find((r) => r.payee === 'BRANCH PHONE XFR DEP 4321');
    expect(xfr?.full_name).toBe('Transfer');
    expect(xfr?.is_transfer).toBe(1);

    db.close();
  });
});
