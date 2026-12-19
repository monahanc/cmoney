import { describe, expect, it } from 'vitest';
import { getSystemLedgerAccounts, openDatabase } from '../db/database.js';
import {
  applyAiCategorization,
  buildCategorizationContext,
  normalizePayeeForMatching,
  previewAiCategorization,
  type GeminiBatchGenerator,
} from './ai-categorize.js';
import { createJournalEntry } from './ledger.js';

function seedSyntheticLedger() {
  const db = openDatabase(':memory:');
  const sys = getSystemLedgerAccounts(db);

  const checkingId = Number(
    db
      .prepare(
        `INSERT INTO ledger_accounts (name, full_name, account_class, subtype, institution)
         VALUES ('Main Checking', 'Main Checking', 'asset', 'checking', 'Test Bank')`,
      )
      .run().lastInsertRowid,
  );
  const cardId = Number(
    db
      .prepare(
        `INSERT INTO ledger_accounts (name, full_name, account_class, subtype, institution)
         VALUES ('Everyday Card', 'Everyday Card', 'liability', 'credit_card', 'Test Bank')`,
      )
      .run().lastInsertRowid,
  );
  const investId = Number(
    db
      .prepare(
        `INSERT INTO ledger_accounts (name, full_name, account_class, subtype, institution)
         VALUES ('Brokerage', 'Brokerage', 'asset', 'investment', 'Test Broker')`,
      )
      .run().lastInsertRowid,
  );

  const groceriesId = Number(
    db
      .prepare(
        `INSERT INTO ledger_accounts (name, full_name, account_class, subtype, color)
         VALUES ('Groceries', 'Groceries', 'expense', 'expense', '#059669')`,
      )
      .run().lastInsertRowid,
  );
  const diningId = Number(
    db
      .prepare(
        `INSERT INTO ledger_accounts (name, full_name, account_class, subtype, color)
         VALUES ('Dining', 'Dining', 'expense', 'expense', '#d97706')`,
      )
      .run().lastInsertRowid,
  );

  const addEntry = (
    accountId: number,
    date: string,
    description: string,
    originalDescription: string,
    offsetAccountId: number,
    amountCents: number,
    isReviewed: boolean,
  ) =>
    createJournalEntry(db, {
      date,
      description,
      originalDescription,
      isReviewed,
      splits: [
        { accountId, amountCents },
        { accountId: offsetAccountId, amountCents: -amountCents },
      ],
    }).id;

  // Historical categorized banking entries
  addEntry(cardId, '2026-10-01', 'Corner Market', 'CORNER MARKET #101', groceriesId, -4250, true);
  addEntry(cardId, '2026-10-15', 'Corner Market', 'CORNER MARKET #205', groceriesId, -6120, true);
  addEntry(cardId, '2026-10-20', 'Sunrise Cafe', 'SUNRISE CAFE', diningId, -1450, true);

  // Imbalanced (uncategorized) banking entries
  const uncatMarketId = addEntry(
    cardId,
    '2026-12-01',
    'CORNER MARKET #999',
    'CORNER MARKET #999',
    sys.imbalanceId,
    -5300,
    false,
  );
  const uncatTransferId = addEntry(
    checkingId,
    '2026-12-02',
    'CARD AUTOPAY',
    'CARD AUTOPAY',
    sys.imbalanceId,
    -25000,
    false,
  );

  // Imbalanced investment entry (must be ignored by banking categorization)
  addEntry(investId, '2026-12-03', 'BUY VTI', 'BUY VTI', sys.imbalanceId, -100000, false);

  return {
    db,
    sys,
    checkingId,
    cardId,
    groceriesId,
    diningId,
    uncatMarketId,
    uncatTransferId,
  };
}

describe('AI categorization service', () => {
  it('normalizes payees and builds historical context excluding investment accounts', () => {
    expect(normalizePayeeForMatching('CORNER MARKET #999')).toBe('corner market');

    const { db, uncatMarketId } = seedSyntheticLedger();
    const ctx = buildCategorizationContext(db);

    expect(ctx.uncategorized).toHaveLength(2);
    expect(ctx.historyCount).toBe(3);
    expect(ctx.categoryProfiles.map((p) => p.fullName)).toContain('Groceries');

    const marketItem = ctx.uncategorized.find((u) => u.row.id === uncatMarketId);
    expect(marketItem?.promptItem.exactMatches).toEqual([
      expect.stringContaining('Groceries'),
    ]);

    db.close();
  });

  it('previews suggestions via Gemini batch generator, validates account IDs, and batches large sets', async () => {
    const { db, sys, cardId, groceriesId, uncatMarketId, uncatTransferId } =
      seedSyntheticLedger();

    // Add 55 extra imbalanced entries to trigger batching (50 + 7 = 57 total)
    for (let i = 0; i < 55; i++) {
      createJournalEntry(db, {
        date: '2026-11-15',
        description: `SAMPLE SHOP ${i}`,
        splits: [
          { accountId: cardId, amountCents: -1000 },
          { accountId: sys.imbalanceId, amountCents: 1000 },
        ],
      });
    }

    let batchCalls = 0;
    const mockGenerator: GeminiBatchGenerator = async ({ prompt }) => {
      batchCalls += 1;
      const lines = prompt.split('\n');
      const items = JSON.parse(lines[lines.length - 1]) as Array<{ id: number }>;
      return items.map((item) => {
        if (item.id === uncatMarketId) {
          return {
            transactionId: item.id,
            categoryId: groceriesId,
            confidence: 'high',
            reason: 'Matches past Corner Market groceries purchases',
          };
        }
        if (item.id === uncatTransferId) {
          return {
            transactionId: item.id,
            categoryId: cardId,
            confidence: 'high',
            reason: 'Credit card autopayment transfer to Everyday Card',
          };
        }
        if (item.id === items[items.length - 1].id && batchCalls === 2) {
          return {
            transactionId: item.id,
            categoryId: 999999,
            confidence: 'low',
            reason: 'Invalid ID test',
          };
        }
        return {
          transactionId: item.id,
          categoryId: groceriesId,
          confidence: 'medium',
          reason: 'Synthetic sample match',
        };
      });
    };

    const preview = await previewAiCategorization(db, {}, mockGenerator);
    expect(batchCalls).toBe(2);
    expect(preview.totalUncategorized).toBe(57);
    expect(preview.suggestions).toHaveLength(56);
    expect(preview.skippedCount).toBe(1);
    expect(preview.warnings.length).toBeGreaterThan(0);

    const marketSuggestion = preview.suggestions.find((s) => s.transactionId === uncatMarketId);
    expect(marketSuggestion?.categoryFullName).toBe('Groceries');
    expect(marketSuggestion?.confidence).toBe('high');

    db.close();
  });

  it('applies offset accounts atomically and updates remaining imbalanced count', () => {
    const { db, groceriesId, cardId, uncatMarketId, uncatTransferId } = seedSyntheticLedger();

    const res = applyAiCategorization(
      db,
      [
        { transactionId: uncatMarketId, categoryId: groceriesId },
        { transactionId: uncatTransferId, categoryId: cardId },
      ],
      { markReviewed: true },
    );

    expect(res.updatedCount).toBe(2);
    expect(res.remainingUncategorizedCount).toBe(0);

    const marketOffset = db
      .prepare(
        `SELECT s.account_id, e.is_reviewed
         FROM splits s JOIN journal_entries e ON e.id = s.entry_id
         WHERE s.entry_id = ? AND s.amount_cents > 0`,
      )
      .get(uncatMarketId) as { account_id: number; is_reviewed: number };
    expect(marketOffset).toEqual({ account_id: groceriesId, is_reviewed: 1 });

    const transferOffset = db
      .prepare(
        `SELECT s.account_id, e.is_reviewed
         FROM splits s JOIN journal_entries e ON e.id = s.entry_id
         WHERE s.entry_id = ? AND s.amount_cents > 0`,
      )
      .get(uncatTransferId) as { account_id: number; is_reviewed: number };
    expect(transferOffset).toEqual({ account_id: cardId, is_reviewed: 1 });

    expect(() =>
      applyAiCategorization(db, [{ transactionId: uncatMarketId, categoryId: 999999 }]),
    ).toThrow(/Invalid/);

    db.close();
  });
});
