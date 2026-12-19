import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { commitImport, previewImport } from '../services/import-service.js';
import { applyRulesToExisting } from '../services/rules.js';
import { parseSimplifiDate, simplifiCsvImporter } from './simplifi.js';

const SAMPLE_CSV = `Date,Account,Reviewed,Payee,Category,Exclusion,Amount
"Dec 12, 2026",Credit Card - 1234,no,Corner Market,Groceries,no, -42.15
"Dec 12, 2026",Credit Card - 1234,no,City Parking,Auto & Transport:Parking,no, -10.00
"Dec 12, 2026",Credit Card - 1234,no,City Parking,Auto & Transport:Parking,no, -10.00
"Dec 10, 2026",Checking - 9876,no,Employer Payroll,Personal Income,yes, 3200.00
"Dec 10, 2026",Checking - 9876,no,Autopay Visa,Credit Card - 1234,yes, -500.00
"Dec 10, 2026",Credit Card - 1234,no,Payment Thank You,Checking - 9876,yes, 500.00
"Dec 09, 2026",Savings - 4321,yes,Interest Paid,Personal Income:Interest Earned,yes, 25.50
`;

describe('simplifiCsvImporter', () => {
  it('parses Simplifi date formats to ISO YYYY-MM-DD', () => {
    expect(parseSimplifiDate('Dec 12, 2026')).toBe('2026-12-12');
    expect(parseSimplifiDate('Jan 5, 2024')).toBe('2024-01-05');
    expect(parseSimplifiDate('2025-07-04')).toBe('2025-07-04');
  });

  it('detects Simplifi CSV headers and parses rows accurately', () => {
    expect(simplifiCsvImporter.detect(SAMPLE_CSV, 'export.csv')).toBe(true);
    const res = simplifiCsvImporter.parse(SAMPLE_CSV);
    expect(res.warnings).toHaveLength(0);
    expect(res.transactions).toHaveLength(7);

    const parking = res.transactions.filter((t) => t.payee === 'City Parking');
    expect(parking).toHaveLength(2);
    expect(parking[0].dedupHash).not.toBe(parking[1].dedupHash);

    const payroll = res.transactions.find((t) => t.payee === 'Employer Payroll')!;
    expect(payroll.amountCents).toBe(320000);
    expect(payroll.isExcluded).toBe(false);
    expect(payroll.isTransfer).toBe(false);

    const autopay = res.transactions.find((t) => t.payee === 'Autopay Visa')!;
    expect(autopay.isTransfer).toBe(true);
    expect(autopay.isExcluded).toBe(true);
    expect(autopay.categoryFullName).toBe('Transfer:Credit Card Payment');
  });

  it('commits import, deduplicates re-imports, merges transfers, and applies rules', () => {
    const db = openDatabase(':memory:');

    const preview1 = previewImport(db, {
      content: SAMPLE_CSV,
      filename: 'sample.csv',
    });
    expect(preview1.rowsTotal).toBe(7);
    expect(preview1.rowsNew).toBe(7);
    expect(preview1.rowsDuplicate).toBe(0);

    const result1 = commitImport(db, {
      content: SAMPLE_CSV,
      filename: 'sample.csv',
    });
    expect(result1.batch.rowsImported).toBe(7);
    expect(result1.batch.rowsSkipped).toBe(0);
    expect(result1.accountsCreated).toBe(3);
    expect(result1.transfersMatched).toBe(1);

    // Re-importing skips all 7 rows cleanly (including both legs of the merged transfer!)
    const result2 = commitImport(db, {
      content: SAMPLE_CSV,
      filename: 'sample.csv',
    });
    expect(result2.batch.rowsImported).toBe(0);
    expect(result2.batch.rowsSkipped).toBe(7);

    // Test categorization rule creation & application
    const groceriesAcc = db
      .prepare(`SELECT id FROM ledger_accounts WHERE full_name = 'Groceries'`)
      .get() as { id: number };
    db.prepare(
      `INSERT INTO categorization_rules (name, priority, enabled, match_field, match_type, match_value, set_payee, set_offset_account_id)
       VALUES ('Clean Parking', 10, 1, 'payee', 'contains', 'City Parking', 'Downtown Parking', ?)`,
    ).run(groceriesAcc.id);

    const dry = applyRulesToExisting(db, { dryRun: true });
    expect(dry.matchedCount).toBe(2);
    expect(dry.updatedCount).toBe(2);

    const applied = applyRulesToExisting(db, { dryRun: false });
    expect(applied.matchedCount).toBe(2);
    expect(applied.updatedCount).toBe(2);

    const updatedPayees = db
      .prepare(`SELECT description FROM journal_entries WHERE original_description = 'City Parking'`)
      .all() as Array<{ description: string }>;
    expect(updatedPayees.every((p) => p.description === 'Downtown Parking')).toBe(true);

    db.close();
  });
});
