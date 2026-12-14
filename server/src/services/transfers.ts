import type Database from 'better-sqlite3';

function daysBetween(isoA: string, isoB: string): number {
  const a = Date.parse(`${isoA}T00:00:00Z`);
  const b = Date.parse(`${isoB}T00:00:00Z`);
  return Math.abs(Math.round((a - b) / 86_400_000));
}

/**
 * Automatically links unmatched opposite-sign transfer transactions across different
 * accounts when their absolute amounts are equal and their dates are within maxDayDiff days.
 */
export function autoMatchTransfers(db: Database.Database, maxDayDiff = 3): number {
  const candidates = db
    .prepare(
      `SELECT t.id, t.account_id, t.date, t.amount_cents, t.is_transfer, c.kind AS category_kind
       FROM transactions t
       LEFT JOIN categories c ON c.id = t.category_id
       WHERE t.transfer_pair_id IS NULL
         AND t.amount_cents != 0
         AND (t.is_transfer = 1 OR c.kind = 'transfer')
       ORDER BY t.date ASC, t.id ASC`,
    )
    .all() as {
    id: number;
    account_id: number;
    date: string;
    amount_cents: number;
    is_transfer: number;
    category_kind: string | null;
  }[];

  const outflows = candidates.filter((t) => t.amount_cents < 0);
  const inflows = candidates.filter((t) => t.amount_cents > 0);
  const usedInflows = new Set<number>();

  const linkStmt = db.prepare(`
    UPDATE transactions
    SET transfer_pair_id = ?, is_transfer = 1, is_excluded = 1, updated_at = datetime('now')
    WHERE id = ?
  `);

  let matchedPairs = 0;

  const run = db.transaction(() => {
    for (const outTx of outflows) {
      const targetAmount = Math.abs(outTx.amount_cents);
      let bestMatch: (typeof inflows)[number] | null = null;
      let bestDiff = Infinity;

      for (const inTx of inflows) {
        if (usedInflows.has(inTx.id)) continue;
        if (inTx.account_id === outTx.account_id) continue;
        if (inTx.amount_cents !== targetAmount) continue;
        const diff = daysBetween(outTx.date, inTx.date);
        if (diff <= maxDayDiff && diff < bestDiff) {
          bestDiff = diff;
          bestMatch = inTx;
        }
      }

      if (bestMatch) {
        usedInflows.add(bestMatch.id);
        linkStmt.run(bestMatch.id, outTx.id);
        linkStmt.run(outTx.id, bestMatch.id);
        matchedPairs++;
      }
    }

    // Pass 2: Link unmatched investment deposits/withdrawals to opposite-sign banking transactions
    // (e.g. Checking "Natl Fin Svc Llc" outflow <-> U.S. Bancorp Advisors "Deposit" inflow)
    const invTransferCat = db
      .prepare(`SELECT id FROM categories WHERE full_name = 'Transfer:Investment Transfer'`)
      .get() as { id: number } | undefined;

    const invTransfers = db
      .prepare(
        `SELECT t.id, t.account_id, t.date, t.amount_cents
         FROM transactions t
         JOIN accounts a ON a.id = t.account_id
         WHERE a.account_type = 'investment'
           AND t.transfer_pair_id IS NULL
           AND t.is_transfer = 1
           AND t.amount_cents != 0
         ORDER BY t.date ASC, t.id ASC`,
      )
      .all() as Array<{ id: number; account_id: number; date: string; amount_cents: number }>;

    const bankCandidates = db
      .prepare(
        `SELECT t.id, t.account_id, t.date, t.amount_cents, c.full_name AS category_full_name
         FROM transactions t
         JOIN accounts a ON a.id = t.account_id
         LEFT JOIN categories c ON c.id = t.category_id
         WHERE a.account_type != 'investment'
           AND t.transfer_pair_id IS NULL
           AND t.amount_cents != 0
         ORDER BY t.date ASC, t.id ASC`,
      )
      .all() as Array<{
      id: number;
      account_id: number;
      date: string;
      amount_cents: number;
      category_full_name: string | null;
    }>;

    const usedBankIds = new Set<number>();
    const linkBankWithCat = db.prepare(`
      UPDATE transactions
      SET transfer_pair_id = ?,
          is_transfer = 1,
          is_excluded = 1,
          category_id = COALESCE(?, category_id),
          updated_at = datetime('now')
      WHERE id = ?
    `);

    for (const invTx of invTransfers) {
      let bestBank: (typeof bankCandidates)[number] | null = null;
      let bestDiff = Infinity;

      for (const bTx of bankCandidates) {
        if (usedBankIds.has(bTx.id)) continue;
        if (bTx.amount_cents !== -invTx.amount_cents) continue;
        const diff = daysBetween(invTx.date, bTx.date);
        if (diff <= maxDayDiff && diff < bestDiff) {
          bestDiff = diff;
          bestBank = bTx;
        }
      }

      if (bestBank) {
        usedBankIds.add(bestBank.id);
        const shouldSetCat =
          !bestBank.category_full_name ||
          bestBank.category_full_name === 'Uncategorized' ||
          bestBank.category_full_name === 'Personal Income';
        linkStmt.run(bestBank.id, invTx.id);
        linkBankWithCat.run(
          invTx.id,
          shouldSetCat && invTransferCat ? invTransferCat.id : null,
          bestBank.id,
        );
        matchedPairs++;
      }
    }
  });

  run();
  return matchedPairs;
}

export const matchTransfers = autoMatchTransfers;

export function linkTransferPair(
  db: Database.Database,
  txIdA: number,
  txIdB: number,
): void {
  if (txIdA === txIdB) {
    throw new Error('Cannot link a transaction to itself.');
  }

  const run = db.transaction(() => {
    const a = db
      .prepare('SELECT id, account_id, transfer_pair_id FROM transactions WHERE id = ?')
      .get(txIdA) as { id: number; account_id: number; transfer_pair_id: number | null } | undefined;
    const b = db
      .prepare('SELECT id, account_id, transfer_pair_id FROM transactions WHERE id = ?')
      .get(txIdB) as { id: number; account_id: number; transfer_pair_id: number | null } | undefined;

    if (!a || !b) {
      throw new Error('One or both transactions were not found.');
    }

    // Clear any prior links first
    if (a.transfer_pair_id) {
      db.prepare('UPDATE transactions SET transfer_pair_id = NULL WHERE id = ?').run(
        a.transfer_pair_id,
      );
    }
    if (b.transfer_pair_id) {
      db.prepare('UPDATE transactions SET transfer_pair_id = NULL WHERE id = ?').run(
        b.transfer_pair_id,
      );
    }

    const linkStmt = db.prepare(`
      UPDATE transactions
      SET transfer_pair_id = ?, is_transfer = 1, is_excluded = 1, updated_at = datetime('now')
      WHERE id = ?
    `);
    linkStmt.run(b.id, a.id);
    linkStmt.run(a.id, b.id);
  });

  run();
}

export function unlinkTransferPair(db: Database.Database, txId: number): void {
  const run = db.transaction(() => {
    const row = db
      .prepare('SELECT transfer_pair_id FROM transactions WHERE id = ?')
      .get(txId) as { transfer_pair_id: number | null } | undefined;
    if (!row) return;
    db.prepare(`UPDATE transactions SET transfer_pair_id = NULL, updated_at = datetime('now') WHERE id = ?`).run(
      txId,
    );
    if (row.transfer_pair_id) {
      db.prepare(`UPDATE transactions SET transfer_pair_id = NULL, updated_at = datetime('now') WHERE id = ?`).run(
        row.transfer_pair_id,
      );
    }
  });
  run();
}
