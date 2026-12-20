import type {
  InvestmentActivityType,
  JournalEntryDto,
  LedgerAccountClass,
  LedgerAccountDto,
  LedgerAccountSubtype,
  SplitDto,
  SplitInputDto,
  TagDto,
} from '../../../shared/types.js';
import type { DbInstance } from '../db/database.js';
import { getSystemLedgerAccounts } from '../db/database.js';

export function isBalanceSheetClass(cls: LedgerAccountClass): boolean {
  return cls === 'asset' || cls === 'liability';
}

export function validateBalancedSplits(splits: SplitInputDto[]): void {
  if (splits.length < 2) {
    throw new Error('A journal entry must have at least 2 splits.');
  }
  let sum = 0;
  for (const s of splits) {
    if (!Number.isInteger(s.accountId) || s.accountId <= 0) {
      throw new Error('Every split must specify a valid ledger account.');
    }
    if (!Number.isInteger(s.amountCents)) {
      throw new Error('Split amounts must be integer cents.');
    }
    sum += s.amountCents;
  }
  if (sum !== 0) {
    throw new Error(
      `Journal entry is out of balance by ${sum} cents. Splits must sum to 0.`,
    );
  }
}

export function listLedgerAccounts(db: DbInstance): LedgerAccountDto[] {
  const rows = db
    .prepare(
      `
      WITH latest_inv AS (
        SELECT
          snap.account_id,
          COALESCE(
            (
              SELECT SUM(
                CASE
                  WHEN q.symbol IS NOT NULL
                    AND h.asset_class != 'cash'
                    AND h.quantity > 0
                    AND substr(COALESCE(q.market_time, q.updated_at), 1, 10) >= snap.as_of_date
                  THEN CAST(ROUND(h.quantity * q.price * 100) AS INTEGER)
                  ELSE h.market_value_cents
                END
              )
              FROM investment_holdings h
              LEFT JOIN symbol_quotes q ON UPPER(q.symbol) = UPPER(h.symbol)
              WHERE h.snapshot_id = snap.id
            ),
            snap.total_value_cents
          ) AS total_value_cents,
          snap.as_of_date
        FROM investment_snapshots snap
        INNER JOIN (
          SELECT account_id, MAX(as_of_date) AS max_date
          FROM investment_snapshots
          GROUP BY account_id
        ) latest ON latest.account_id = snap.account_id AND latest.max_date = snap.as_of_date
        WHERE snap.id = (
          SELECT MAX(s2.id)
          FROM investment_snapshots s2
          WHERE s2.account_id = snap.account_id AND s2.as_of_date = snap.as_of_date
        )
      )
      SELECT
        a.id,
        a.name,
        a.parent_id,
        a.full_name,
        a.account_class,
        a.subtype,
        a.institution,
        a.mask,
        a.color,
        a.is_hidden,
        a.is_system,
        a.notes,
        CASE
          WHEN li.account_id IS NOT NULL THEN li.total_value_cents
          ELSE COALESCE(SUM(s.amount_cents), 0)
        END AS balance_cents,
        COUNT(s.id) AS split_count,
        COALESCE(MAX(e.date), li.as_of_date) AS last_entry_date
      FROM ledger_accounts a
      LEFT JOIN splits s ON s.account_id = a.id
      LEFT JOIN journal_entries e ON e.id = s.entry_id
      LEFT JOIN latest_inv li ON li.account_id = a.id
      GROUP BY a.id
      ORDER BY
        CASE a.account_class
          WHEN 'asset' THEN 1
          WHEN 'liability' THEN 2
          WHEN 'income' THEN 3
          WHEN 'expense' THEN 4
          WHEN 'equity' THEN 5
        END,
        a.full_name ASC
      `,
    )
    .all() as Array<{
    id: number;
    name: string;
    parent_id: number | null;
    full_name: string;
    account_class: LedgerAccountClass;
    subtype: LedgerAccountSubtype;
    institution: string | null;
    mask: string | null;
    color: string;
    is_hidden: number;
    is_system: number;
    notes: string | null;
    balance_cents: number;
    split_count: number;
    last_entry_date: string | null;
  }>;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    parentId: r.parent_id,
    fullName: r.full_name,
    accountClass: r.account_class,
    subtype: r.subtype,
    institution: r.institution,
    mask: r.mask,
    color: r.color,
    isHidden: r.is_hidden === 1,
    isSystem: r.is_system === 1,
    notes: r.notes,
    balanceCents: r.balance_cents,
    splitCount: r.split_count,
    lastEntryDate: r.last_entry_date,
  }));
}

export function hydrateJournalEntries(
  db: DbInstance,
  entryIds: number[],
  focusAccountId?: number | null,
): JournalEntryDto[] {
  if (entryIds.length === 0) return [];

  const placeholders = entryIds.map(() => '?').join(',');
  const entryRows = db
    .prepare(
      `SELECT id, date, description, original_description, notes, is_reviewed
       FROM journal_entries
       WHERE id IN (${placeholders})`,
    )
    .all(...entryIds) as Array<{
    id: number;
    date: string;
    description: string;
    original_description: string;
    notes: string | null;
    is_reviewed: number;
  }>;

  const entryById = new Map(entryRows.map((e) => [e.id, e]));

  const splitRows = db
    .prepare(
      `
      SELECT
        s.id,
        s.entry_id,
        s.account_id,
        a.name AS account_name,
        a.full_name AS account_full_name,
        a.account_class,
        a.subtype AS account_subtype,
        a.color AS account_color,
        s.amount_cents,
        s.memo,
        s.import_batch_id,
        s.import_source,
        s.activity_type,
        s.symbol,
        s.quantity,
        s.unit_price,
        s.fees_cents,
        s.settlement_date
      FROM splits s
      JOIN ledger_accounts a ON a.id = s.account_id
      WHERE s.entry_id IN (${placeholders})
      ORDER BY s.id ASC
      `,
    )
    .all(...entryIds) as Array<{
    id: number;
    entry_id: number;
    account_id: number;
    account_name: string;
    account_full_name: string;
    account_class: LedgerAccountClass;
    account_subtype: LedgerAccountSubtype;
    account_color: string;
    amount_cents: number;
    memo: string | null;
    import_batch_id: number | null;
    import_source: string | null;
    activity_type: InvestmentActivityType | null;
    symbol: string | null;
    quantity: number | null;
    unit_price: number | null;
    fees_cents: number | null;
    settlement_date: string | null;
  }>;

  const splitsByEntry = new Map<number, SplitDto[]>();
  for (const s of splitRows) {
    const dto: SplitDto = {
      id: s.id,
      entryId: s.entry_id,
      accountId: s.account_id,
      accountName: s.account_name,
      accountFullName: s.account_full_name,
      accountClass: s.account_class,
      accountSubtype: s.account_subtype,
      accountColor: s.account_color,
      amountCents: s.amount_cents,
      memo: s.memo,
      importBatchId: s.import_batch_id,
      importSource: s.import_source,
      activityType: s.activity_type,
      symbol: s.symbol,
      quantity: s.quantity,
      unitPrice: s.unit_price,
      feesCents: s.fees_cents,
      settlementDate: s.settlement_date,
    };
    const list = splitsByEntry.get(s.entry_id);
    if (list) list.push(dto);
    else splitsByEntry.set(s.entry_id, [dto]);
  }

  const tagRows = db
    .prepare(
      `
      SELECT et.entry_id, t.id, t.name, t.color
      FROM entry_tags et
      JOIN tags t ON t.id = et.tag_id
      WHERE et.entry_id IN (${placeholders})
      ORDER BY t.name ASC
      `,
    )
    .all(...entryIds) as Array<{ entry_id: number; id: number; name: string; color: string }>;

  const tagsByEntry = new Map<number, TagDto[]>();
  for (const tr of tagRows) {
    const list = tagsByEntry.get(tr.entry_id);
    const tag: TagDto = { id: tr.id, name: tr.name, color: tr.color };
    if (list) list.push(tag);
    else tagsByEntry.set(tr.entry_id, [tag]);
  }

  // Optional running balance calculation when viewing a single account register
  let runningBalanceByEntry: Map<number, number> | null = null;
  if (focusAccountId) {
    const allForAcct = db
      .prepare(
        `
        SELECT s.entry_id, SUM(s.amount_cents) AS delta
        FROM splits s
        JOIN journal_entries e ON e.id = s.entry_id
        WHERE s.account_id = ?
        GROUP BY s.entry_id
        ORDER BY e.date ASC, e.id ASC
        `,
      )
      .all(focusAccountId) as Array<{ entry_id: number; delta: number }>;

    runningBalanceByEntry = new Map<number, number>();
    let running = 0;
    for (const row of allForAcct) {
      running += row.delta;
      runningBalanceByEntry.set(row.entry_id, running);
    }
  }

  const results: JournalEntryDto[] = [];
  for (const entryId of entryIds) {
    const e = entryById.get(entryId);
    if (!e) continue;
    const splits = splitsByEntry.get(entryId) ?? [];
    if (splits.length === 0) continue;

    // Determine primary split for register display:
    // 1. Focus account split (if viewing a specific account register)
    // 2. First balance-sheet split (asset or liability), preferring imported split
    // 3. Fallback to first split
    let primarySplit: SplitDto | undefined;
    if (focusAccountId) {
      primarySplit = splits.find((s) => s.accountId === focusAccountId);
    }
    if (!primarySplit) {
      primarySplit =
        splits.find((s) => isBalanceSheetClass(s.accountClass) && s.importSource !== null) ??
        splits.find((s) => isBalanceSheetClass(s.accountClass)) ??
        splits[0];
    }

    const otherSplits = splits.filter((s) => s.id !== primarySplit!.id);
    const isSplit = splits.length > 2;
    const isImbalanced = splits.some((s) => s.accountSubtype === 'imbalance');
    const bsSplits = splits.filter((s) => isBalanceSheetClass(s.accountClass));
    const isTransfer =
      bsSplits.length >= 2 &&
      bsSplits.length === splits.length &&
      new Set(bsSplits.map((s) => s.accountId)).size >= 2;

    // Net amount for focused account (handles rare case of multiple splits on same account)
    const amountCents = focusAccountId
      ? splits
          .filter((s) => s.accountId === focusAccountId)
          .reduce((acc, s) => acc + s.amountCents, 0)
      : primarySplit.amountCents;

    const singleOffset = !isSplit && otherSplits.length === 1 ? otherSplits[0] : null;
    const invSplit = splits.find((s) => s.activityType !== null || s.symbol !== null) ?? primarySplit;

    results.push({
      id: e.id,
      date: e.date,
      description: e.description,
      originalDescription: e.original_description,
      notes: e.notes,
      isReviewed: e.is_reviewed === 1,
      tags: tagsByEntry.get(e.id) ?? [],
      splits,
      primaryAccountId: primarySplit.accountId,
      primaryAccountName: primarySplit.accountFullName,
      primaryAccountClass: primarySplit.accountClass,
      primaryAccountSubtype: primarySplit.accountSubtype,
      amountCents,
      debitCents: amountCents > 0 ? amountCents : 0,
      creditCents: amountCents < 0 ? -amountCents : 0,
      offsetAccountId: singleOffset ? singleOffset.accountId : null,
      offsetAccountName: singleOffset
        ? singleOffset.accountFullName
        : `Split (${otherSplits.length} accounts)`,
      offsetAccountClass: singleOffset ? singleOffset.accountClass : null,
      offsetAccountColor: singleOffset ? singleOffset.accountColor : '#6366f1',
      isSplit,
      isImbalanced,
      isTransfer,
      runningBalanceCents: runningBalanceByEntry ? (runningBalanceByEntry.get(e.id) ?? null) : null,
      activityType: invSplit.activityType,
      symbol: invSplit.symbol,
      quantity: invSplit.quantity,
      unitPrice: invSplit.unitPrice,
      feesCents: invSplit.feesCents,
      settlementDate: invSplit.settlementDate,
    });
  }

  return results;
}

export function createJournalEntry(
  db: DbInstance,
  input: {
    date: string;
    description: string;
    originalDescription?: string;
    notes?: string | null;
    isReviewed?: boolean;
    splits: SplitInputDto[];
    tagIds?: number[];
  },
): JournalEntryDto {
  validateBalancedSplits(input.splits);

  const insertEntry = db.prepare(`
    INSERT INTO journal_entries (date, description, original_description, notes, is_reviewed)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertSplit = db.prepare(`
    INSERT INTO splits (entry_id, account_id, amount_cents, memo)
    VALUES (?, ?, ?, ?)
  `);
  const insertTag = db.prepare(`
    INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)
  `);

  let entryId = 0;
  const run = db.transaction(() => {
    const res = insertEntry.run(
      input.date,
      input.description.trim(),
      (input.originalDescription ?? input.description).trim(),
      input.notes ?? null,
      input.isReviewed ? 1 : 0,
    );
    entryId = Number(res.lastInsertRowid);
    for (const s of input.splits) {
      insertSplit.run(entryId, s.accountId, s.amountCents, s.memo ?? null);
    }
    if (input.tagIds) {
      for (const tagId of input.tagIds) {
        insertTag.run(entryId, tagId);
      }
    }
  });

  run();
  return hydrateJournalEntries(db, [entryId])[0];
}

export function updateJournalEntry(
  db: DbInstance,
  entryId: number,
  input: {
    date?: string;
    description?: string;
    notes?: string | null;
    isReviewed?: boolean;
    splits?: SplitInputDto[];
    tagIds?: number[];
  },
): JournalEntryDto | null {
  const existing = db
    .prepare(`SELECT id FROM journal_entries WHERE id = ?`)
    .get(entryId) as { id: number } | undefined;
  if (!existing) return null;

  if (input.splits !== undefined) {
    validateBalancedSplits(input.splits);
  }

  const run = db.transaction(() => {
    const updates: string[] = [];
    const params: Record<string, unknown> = { id: entryId };

    if (input.date !== undefined) {
      updates.push('date = @date');
      params.date = input.date;
    }
    if (input.description !== undefined) {
      updates.push('description = @description');
      params.description = input.description.trim();
    }
    if (input.notes !== undefined) {
      updates.push('notes = @notes');
      params.notes = input.notes;
    }
    if (input.isReviewed !== undefined) {
      updates.push('is_reviewed = @isReviewed');
      params.isReviewed = input.isReviewed ? 1 : 0;
    }

    if (updates.length > 0) {
      updates.push(`updated_at = datetime('now')`);
      db.prepare(`UPDATE journal_entries SET ${updates.join(', ')} WHERE id = @id`).run(params);
    }

    if (input.splits !== undefined) {
      // Preserve import metadata (dedup_hash, import_batch_id, import_source, investment fields)
      // on splits that stay on the same account so editing/splitting a bank transaction never
      // breaks future import deduplication!
      const existingSplits = db
        .prepare(
          `SELECT id, account_id, amount_cents, import_batch_id, import_source, dedup_hash,
                  activity_type, symbol, quantity, unit_price, fees_cents, settlement_date
           FROM splits WHERE entry_id = ? ORDER BY id ASC`,
        )
        .all(entryId) as Array<{
        id: number;
        account_id: number;
        amount_cents: number;
        import_batch_id: number | null;
        import_source: string | null;
        dedup_hash: string | null;
        activity_type: string | null;
        symbol: string | null;
        quantity: number | null;
        unit_price: number | null;
        fees_cents: number | null;
        settlement_date: string | null;
      }>;

      const reusableByAccount = new Map<number, (typeof existingSplits)[number][]>();
      for (const es of existingSplits) {
        if (es.dedup_hash || es.import_source || es.activity_type) {
          const list = reusableByAccount.get(es.account_id);
          if (list) list.push(es);
          else reusableByAccount.set(es.account_id, [es]);
        }
      }

      const keptIds = new Set<number>();
      const updateSplitStmt = db.prepare(`
        UPDATE splits SET account_id = ?, amount_cents = ?, memo = ? WHERE id = ?
      `);
      const insertSplitStmt = db.prepare(`
        INSERT INTO splits (entry_id, account_id, amount_cents, memo)
        VALUES (?, ?, ?, ?)
      `);

      for (const ns of input.splits) {
        const pool = reusableByAccount.get(ns.accountId);
        const reused = pool?.shift();
        if (reused) {
          updateSplitStmt.run(ns.accountId, ns.amountCents, ns.memo ?? null, reused.id);
          keptIds.add(reused.id);
        } else {
          const res = insertSplitStmt.run(entryId, ns.accountId, ns.amountCents, ns.memo ?? null);
          keptIds.add(Number(res.lastInsertRowid));
        }
      }

      for (const es of existingSplits) {
        if (!keptIds.has(es.id)) {
          db.prepare(`DELETE FROM splits WHERE id = ?`).run(es.id);
        }
      }
    }

    if (input.tagIds !== undefined) {
      db.prepare(`DELETE FROM entry_tags WHERE entry_id = ?`).run(entryId);
      const insertTag = db.prepare(`INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)`);
      for (const tagId of input.tagIds) {
        insertTag.run(entryId, tagId);
      }
    }
  });

  run();
  return hydrateJournalEntries(db, [entryId])[0] ?? null;
}

/**
 * Reassigns the offset (non-bank) account of a 2-split journal entry.
 * Used by rules, AI categorization, and bulk category assignment.
 */
export function reassignEntryOffsetAccount(
  db: DbInstance,
  entryId: number,
  newOffsetAccountId: number,
): boolean {
  const splits = db
    .prepare(
      `SELECT s.id, s.account_id, s.import_source, a.account_class, a.subtype
       FROM splits s
       JOIN ledger_accounts a ON a.id = s.account_id
       WHERE s.entry_id = ?
       ORDER BY s.id ASC`,
    )
    .all(entryId) as Array<{
    id: number;
    account_id: number;
    import_source: string | null;
    account_class: LedgerAccountClass;
    subtype: LedgerAccountSubtype;
  }>;

  if (splits.length !== 2) return false;

  // Prefer replacing an imbalance split, then a non-balance-sheet split, then the non-imported split
  const target =
    splits.find((s) => s.subtype === 'imbalance') ??
    splits.find((s) => !isBalanceSheetClass(s.account_class)) ??
    splits.find((s) => s.import_source === null) ??
    splits[1];

  const other = splits.find((s) => s.id !== target.id);
  if (other && other.account_id === newOffsetAccountId) {
    // Prevent self-looping both splits onto the exact same account
    return false;
  }

  db.prepare(`UPDATE splits SET account_id = ? WHERE id = ?`).run(newOffsetAccountId, target.id);
  db.prepare(`UPDATE journal_entries SET updated_at = datetime('now') WHERE id = ?`).run(entryId);
  return true;
}

export function getImbalanceAccountId(db: DbInstance): number {
  return getSystemLedgerAccounts(db).imbalanceId;
}
