import type Database from 'better-sqlite3';
import { getSystemLedgerAccounts } from '../db/database.js';

function daysBetween(isoA: string, isoB: string): number {
  const a = Date.parse(`${isoA}T00:00:00Z`);
  const b = Date.parse(`${isoB}T00:00:00Z`);
  return Math.abs(Math.round((a - b) / 86_400_000));
}

interface UnmatchedLeg {
  entryId: number;
  date: string;
  description: string;
  notes: string | null;
  isReviewed: number;
  bankSplitId: number;
  imbalanceSplitId: number;
  accountId: number;
  accountSubtype: string;
  amountCents: number;
}

/**
 * Automatically merges opposite-sign, exact-amount balance-sheet entries whose offset is
 * currently `Equity:Imbalance` (e.g., Checking CC payment outflow + Credit Card payment inflow,
 * or Checking outflow + Brokerage deposit inflow) into a SINGLE balanced 2-split journal entry.
 *
 * Preserves BOTH splits' `dedup_hash`, `import_batch_id`, `import_source`, and investment
 * metadata so re-importing either institution's CSV skips duplicates cleanly.
 */
export function autoMergeTransfers(db: Database.Database, maxDayDiff = 3): number {
  const sys = getSystemLedgerAccounts(db);

  // Find all 2-split entries where one split is a real balance-sheet account and the other is Equity:Imbalance
  const legs = db
    .prepare(
      `
      SELECT
        e.id AS entryId,
        e.date,
        e.description,
        e.notes,
        e.is_reviewed AS isReviewed,
        s_bank.id AS bankSplitId,
        s_imb.id AS imbalanceSplitId,
        s_bank.account_id AS accountId,
        a_bank.subtype AS accountSubtype,
        s_bank.amount_cents AS amountCents
      FROM journal_entries e
      JOIN splits s_bank ON s_bank.entry_id = e.id
      JOIN ledger_accounts a_bank ON a_bank.id = s_bank.account_id
      JOIN splits s_imb ON s_imb.entry_id = e.id AND s_imb.id != s_bank.id
      WHERE a_bank.account_class IN ('asset', 'liability')
        AND s_imb.account_id = ?
        AND s_bank.amount_cents != 0
        AND (SELECT COUNT(*) FROM splits sx WHERE sx.entry_id = e.id) = 2
      ORDER BY e.date ASC, e.id ASC
      `,
    )
    .all(sys.imbalanceId) as UnmatchedLeg[];

  const outflows = legs.filter((l) => l.amountCents < 0);
  const inflows = legs.filter((l) => l.amountCents > 0);
  const usedInflowEntries = new Set<number>();

  let mergedCount = 0;

  const deleteSplit = db.prepare(`DELETE FROM splits WHERE id = ?`);
  const moveSplit = db.prepare(`UPDATE splits SET entry_id = ? WHERE id = ?`);
  const copyTags = db.prepare(`
    INSERT OR IGNORE INTO entry_tags (entry_id, tag_id)
    SELECT ?, tag_id FROM entry_tags WHERE entry_id = ?
  `);
  const updateEntry = db.prepare(`
    UPDATE journal_entries
    SET date = ?, notes = ?, is_reviewed = ?, updated_at = datetime('now')
    WHERE id = ?
  `);
  const deleteEntry = db.prepare(`DELETE FROM journal_entries WHERE id = ?`);

  const run = db.transaction(() => {
    for (const outLeg of outflows) {
      const targetAmount = Math.abs(outLeg.amountCents);
      let best: UnmatchedLeg | null = null;
      let bestDiff = Infinity;

      for (const inLeg of inflows) {
        if (usedInflowEntries.has(inLeg.entryId)) continue;
        if (inLeg.accountId === outLeg.accountId) continue;
        if (inLeg.amountCents !== targetAmount) continue;
        const diff = daysBetween(outLeg.date, inLeg.date);
        if (diff <= maxDayDiff && diff < bestDiff) {
          bestDiff = diff;
          best = inLeg;
        }
      }

      if (!best) continue;
      usedInflowEntries.add(best.entryId);

      // Merge `best` into `outLeg.entryId`:
      // 1. Delete `outLeg`'s imbalance split
      // 2. Move `best`'s real bank split onto `outLeg.entryId` (keeping its dedup_hash & import metadata!)
      // 3. Copy any tags from `best.entryId` onto `outLeg.entryId`
      // 4. Delete `best.entryId` (cascading `best`'s imbalance split)
      deleteSplit.run(outLeg.imbalanceSplitId);
      moveSplit.run(outLeg.entryId, best.bankSplitId);
      copyTags.run(outLeg.entryId, best.entryId);

      const earlierDate = outLeg.date <= best.date ? outLeg.date : best.date;
      const mergedNotes = [outLeg.notes, best.notes].filter(Boolean).join(' · ') || null;
      const mergedReviewed = outLeg.isReviewed || best.isReviewed ? 1 : 0;
      updateEntry.run(earlierDate, mergedNotes, mergedReviewed, outLeg.entryId);
      deleteEntry.run(best.entryId);

      mergedCount++;
    }
  });

  run();
  return mergedCount;
}

export const matchTransfers = autoMergeTransfers;
export const autoMatchTransfers = autoMergeTransfers;
