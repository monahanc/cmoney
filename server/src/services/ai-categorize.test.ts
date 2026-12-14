import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import {
  applyAiCategorization,
  buildCategorizationContext,
  normalizePayeeForMatching,
  previewAiCategorization,
  type GeminiBatchGenerator,
} from './ai-categorize.js';

function seedSyntheticLedger() {
  const db = openDatabase(':memory:');

  const checkingId = Number(
    db
      .prepare(`INSERT INTO accounts (name, institution, account_type) VALUES ('Main Checking', 'Test Bank', 'checking')`)
      .run().lastInsertRowid,
  );
  const cardId = Number(
    db
      .prepare(`INSERT INTO accounts (name, institution, account_type) VALUES ('Everyday Card', 'Test Bank', 'credit_card')`)
      .run().lastInsertRowid,
  );
  const investId = Number(
    db
      .prepare(`INSERT INTO accounts (name, institution, account_type) VALUES ('Brokerage', 'Test Broker', 'investment')`)
      .run().lastInsertRowid,
  );

  const groceriesId = Number(
    db
      .prepare(`INSERT INTO categories (name, full_name, kind, color) VALUES ('Groceries', 'Groceries', 'expense', '#059669')`)
      .run().lastInsertRowid,
  );
  const diningId = Number(
    db
      .prepare(`INSERT INTO categories (name, full_name, kind, color) VALUES ('Dining', 'Dining', 'expense', '#d97706')`)
      .run().lastInsertRowid,
  );
  const transferRow = db
    .prepare(`SELECT id FROM categories WHERE full_name = 'Transfer'`)
    .get() as { id: number };
  const uncatRow = db
    .prepare(`SELECT id FROM categories WHERE full_name = 'Uncategorized'`)
    .get() as { id: number };

  const insertTx = db.prepare(
    `INSERT INTO transactions (account_id, date, payee, original_payee, category_id, amount_cents, is_reviewed, is_excluded, is_transfer)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)`,
  );

  // Historical categorized banking transactions
  insertTx.run(cardId, '2026-10-01', 'Corner Market', 'CORNER MARKET #101', groceriesId, -4250, 1);
  insertTx.run(cardId, '2026-10-15', 'Corner Market', 'CORNER MARKET #205', groceriesId, -6120, 1);
  insertTx.run(cardId, '2026-10-20', 'Sunrise Cafe', 'SUNRISE CAFE', diningId, -1450, 1);

  // Uncategorized banking transactions (one with Uncategorized category, one with NULL category_id)
  const uncatMarketId = Number(
    insertTx.run(cardId, '2026-12-01', 'CORNER MARKET #999', 'CORNER MARKET #999', uncatRow.id, -5300, 0)
      .lastInsertRowid,
  );
  const uncatTransferId = Number(
    insertTx.run(checkingId, '2026-12-02', 'CARD AUTOPAY', 'CARD AUTOPAY', null, -25000, 0)
      .lastInsertRowid,
  );

  // Uncategorized investment transaction (must be ignored by banking categorization)
  insertTx.run(investId, '2026-12-03', 'BUY VTI', 'BUY VTI', uncatRow.id, -100000, 0);

  return {
    db,
    checkingId,
    cardId,
    groceriesId,
    diningId,
    transferId: transferRow.id,
    uncatMarketId,
    uncatTransferId,
  };
}

describe('AI categorization service', () => {
  it('normalizes payees and builds historical context excluding investment accounts', () => {
    expect(normalizePayeeForMatching('CORNER MARKET #999')).toBe('corner market');

    const { db, uncatMarketId } = seedSyntheticLedger();
    const ctx = buildCategorizationContext(db);

    // Only the 2 banking uncategorized rows (not the investment one)
    expect(ctx.uncategorized).toHaveLength(2);
    expect(ctx.historyCount).toBe(3);
    expect(ctx.categoryProfiles.map((p) => p.fullName)).toContain('Groceries');

    const marketItem = ctx.uncategorized.find((u) => u.row.id === uncatMarketId);
    expect(marketItem?.promptItem.exactMatches).toEqual([
      expect.stringContaining('Groceries'),
    ]);

    db.close();
  });

  it('previews suggestions via Gemini batch generator, validates category IDs, and batches large sets', async () => {
    const { db, cardId, groceriesId, transferId, uncatMarketId, uncatTransferId } =
      seedSyntheticLedger();

    // Add 55 extra uncategorized rows to trigger batching (50 + 7 = 57 total)
    const insertExtra = db.prepare(
      `INSERT INTO transactions (account_id, date, payee, original_payee, category_id, amount_cents)
       VALUES (?, '2026-11-15', ?, ?, NULL, -1000)`,
    );
    for (let i = 0; i < 55; i++) {
      insertExtra.run(cardId, `SAMPLE SHOP ${i}`, `SAMPLE SHOP ${i}`);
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
            categoryId: transferId,
            confidence: 'high',
            reason: 'Credit card autopayment transfer',
          };
        }
        // Return an invalid category ID for one row to test defensive filtering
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

  it('applies categories atomically, sets transfer flags, and updates remaining count', () => {
    const { db, groceriesId, transferId, uncatMarketId, uncatTransferId } = seedSyntheticLedger();

    const res = applyAiCategorization(
      db,
      [
        { transactionId: uncatMarketId, categoryId: groceriesId },
        { transactionId: uncatTransferId, categoryId: transferId },
      ],
      { markReviewed: true },
    );

    expect(res.updatedCount).toBe(2);
    expect(res.remainingUncategorizedCount).toBe(0);

    const marketRow = db
      .prepare('SELECT category_id, is_transfer, is_excluded, is_reviewed FROM transactions WHERE id = ?')
      .get(uncatMarketId) as {
      category_id: number;
      is_transfer: number;
      is_excluded: number;
      is_reviewed: number;
    };
    expect(marketRow).toEqual({
      category_id: groceriesId,
      is_transfer: 0,
      is_excluded: 0,
      is_reviewed: 1,
    });

    const transferTx = db
      .prepare('SELECT category_id, is_transfer, is_excluded, is_reviewed FROM transactions WHERE id = ?')
      .get(uncatTransferId) as {
      category_id: number;
      is_transfer: number;
      is_excluded: number;
      is_reviewed: number;
    };
    expect(transferTx).toEqual({
      category_id: transferId,
      is_transfer: 1,
      is_excluded: 1,
      is_reviewed: 1,
    });

    expect(() =>
      applyAiCategorization(db, [{ transactionId: uncatMarketId, categoryId: 999999 }]),
    ).toThrow(/Invalid/);

    db.close();
  });
});
