import {
  pickColorForName,
  type AccountType,
  type CategoryKind,
  type ImportBatch,
  type ImportPreview,
  type ImportResult,
} from '../../../shared/types.js';
import type { DbInstance } from '../db/database.js';
import { detectImporter, getImporter } from '../importers/registry.js';
import type { TransactionImporter } from '../importers/types.js';
import { evaluateRules, getEnabledRules } from './rules.js';
import { matchTransfers } from './transfers.js';

function resolveImporter(content: string, importerId?: string, filename?: string): TransactionImporter {
  if (importerId) {
    const found = getImporter(importerId);
    if (!found) {
      throw new Error(`Unknown importer "${importerId}".`);
    }
    return found;
  }
  const detected = detectImporter(content, filename);
  if (!detected) {
    throw new Error(
      'Could not automatically detect the CSV format. Please select an importer explicitly.',
    );
  }
  return detected;
}

export function ensureCategoryHierarchy(
  db: DbInstance,
  fullName: string,
  kind: CategoryKind,
): { id: number; createdCount: number } {
  const normalized = fullName.trim() || 'Uncategorized';
  const existing = db
    .prepare(`SELECT id FROM categories WHERE full_name = ?`)
    .get(normalized) as { id: number } | undefined;
  if (existing) {
    return { id: existing.id, createdCount: 0 };
  }

  const parts = normalized
    .split(':')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    return ensureCategoryHierarchy(db, 'Uncategorized', 'uncategorized');
  }

  let parentId: number | null = null;
  let runningFullName = '';
  let createdCount = 0;
  let lastId = 0;

  const insert = db.prepare(`
    INSERT INTO categories (name, parent_id, full_name, kind, color)
    VALUES (?, ?, ?, ?, ?)
  `);
  const find = db.prepare(`SELECT id FROM categories WHERE full_name = ?`);

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    runningFullName = i === 0 ? part : `${runningFullName}:${part}`;
    const found = find.get(runningFullName) as { id: number } | undefined;
    if (found) {
      parentId = found.id;
      lastId = found.id;
    } else {
      const color = pickColorForName(parts[0]);
      const res = insert.run(part, parentId, runningFullName, kind, color);
      lastId = Number(res.lastInsertRowid);
      parentId = lastId;
      createdCount++;
    }
  }

  return { id: lastId, createdCount };
}

export function previewImport(
  db: DbInstance,
  params: { content: string; filename: string; importerId?: string },
): ImportPreview {
  const importer = resolveImporter(params.content, params.importerId, params.filename);
  const existingAccounts = (
    db.prepare(`SELECT name FROM accounts`).all() as Array<{ name: string }>
  ).map((r) => r.name);
  const existingAccountLower = new Set(existingAccounts.map((a) => a.toLowerCase()));

  const parsed = importer.parse(params.content, { knownAccountNames: existingAccounts });

  const existingHashes = new Set<string>(
    (
      db
        .prepare(`SELECT dedup_hash FROM transactions WHERE dedup_hash IS NOT NULL`)
        .all() as Array<{ dedup_hash: string }>
    ).map((r) => r.dedup_hash),
  );

  const accountsDetectedSet = new Set<string>();
  let rowsNew = 0;
  let rowsDuplicate = 0;
  let minDate: string | null = null;
  let maxDate: string | null = null;

  const previewRows = parsed.transactions.map((tx) => {
    accountsDetectedSet.add(tx.accountName);
    if (!minDate || tx.date < minDate) minDate = tx.date;
    if (!maxDate || tx.date > maxDate) maxDate = tx.date;

    const isDuplicate = existingHashes.has(tx.dedupHash);
    if (isDuplicate) {
      rowsDuplicate++;
    } else {
      rowsNew++;
    }

    return {
      date: tx.date,
      accountName: tx.accountName,
      payee: tx.payee,
      categoryFullName: tx.categoryFullName,
      amountCents: tx.amountCents,
      isReviewed: tx.isReviewed,
      isExcluded: tx.isExcluded,
      isTransfer: tx.isTransfer,
      isDuplicate,
    };
  });

  const accountsDetected = Array.from(accountsDetectedSet).sort();
  const newAccounts = accountsDetected.filter(
    (name) => !existingAccountLower.has(name.toLowerCase()),
  );

  return {
    importerId: importer.id,
    importerLabel: importer.label,
    rowsTotal: parsed.transactions.length,
    rowsNew,
    rowsDuplicate,
    dateRange: { min: minDate, max: maxDate },
    accountsDetected,
    newAccounts,
    sampleRows: previewRows.slice(0, 25),
    warnings: parsed.warnings.slice(0, 50),
  };
}

export function commitImport(
  db: DbInstance,
  params: { content: string; filename: string; importerId?: string; applyRules?: boolean },
): ImportResult {
  const importer = resolveImporter(params.content, params.importerId, params.filename);
  const existingAccounts = db
    .prepare(`SELECT id, name FROM accounts`)
    .all() as Array<{ id: number; name: string }>;

  const accountIdByLower = new Map<string, number>(
    existingAccounts.map((a) => [a.name.toLowerCase(), a.id]),
  );

  const parsed = importer.parse(params.content, {
    knownAccountNames: existingAccounts.map((a) => a.name),
  });

  const rules = params.applyRules === false ? [] : getEnabledRules(db);

  let accountsCreated = 0;
  let categoriesCreated = 0;
  let rowsImported = 0;
  let rowsSkipped = 0;
  let rulesApplied = 0;

  const insertAccount = db.prepare(`
    INSERT INTO accounts (name, institution, account_type, mask)
    VALUES (@name, @institution, @accountType, @mask)
  `);
  const insertBatch = db.prepare(`
    INSERT INTO import_batches (source_type, filename, rows_total, rows_imported, rows_skipped)
    VALUES (?, ?, ?, 0, 0)
  `);
  const updateBatch = db.prepare(`
    UPDATE import_batches SET rows_imported = ?, rows_skipped = ? WHERE id = ?
  `);
  const checkHash = db.prepare(`SELECT id FROM transactions WHERE dedup_hash = ?`);
  const insertTx = db.prepare(`
    INSERT INTO transactions (
      account_id, date, payee, original_payee, category_id, amount_cents,
      is_reviewed, is_excluded, is_transfer, notes, import_batch_id, import_source, dedup_hash
    ) VALUES (
      @accountId, @date, @payee, @originalPayee, @categoryId, @amountCents,
      @isReviewed, @isExcluded, @isTransfer, @notes, @importBatchId, @importSource, @dedupHash
    )
  `);
  const insertTxTag = db.prepare(`
    INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)
  `);

  let batchId = 0;

  const runTransaction = db.transaction(() => {
    const batchRes = insertBatch.run(importer.id, params.filename, parsed.transactions.length);
    batchId = Number(batchRes.lastInsertRowid);

    for (const tx of parsed.transactions) {
      const existing = checkHash.get(tx.dedupHash);
      if (existing) {
        rowsSkipped++;
        continue;
      }

      const acctKey = tx.accountName.toLowerCase();
      let accountId = accountIdByLower.get(acctKey);
      if (!accountId) {
        const res = insertAccount.run({
          name: tx.accountName,
          institution: tx.inferredInstitution,
          accountType: tx.inferredAccountType as AccountType,
          mask: tx.inferredMask,
        });
        accountId = Number(res.lastInsertRowid);
        accountIdByLower.set(acctKey, accountId);
        accountsCreated++;
      }

      const catRes = ensureCategoryHierarchy(db, tx.categoryFullName, tx.inferredCategoryKind);
      categoriesCreated += catRes.createdCount;

      let finalPayee = tx.payee;
      let finalCategoryId = catRes.id;
      let finalExcluded = tx.isExcluded;
      let tagIds: number[] = [];

      if (rules.length > 0) {
        const applied = evaluateRules(rules, {
          accountId,
          accountName: tx.accountName,
          payee: tx.payee,
          originalPayee: tx.originalPayee,
          notes: tx.notes,
          amountCents: tx.amountCents,
        });
        if (applied.matchedRuleIds.length > 0) {
          rulesApplied++;
          if (applied.payee) finalPayee = applied.payee;
          if (applied.categoryId !== undefined) finalCategoryId = applied.categoryId;
          if (applied.isExcluded !== undefined) finalExcluded = applied.isExcluded;
          tagIds = applied.tagIds;
        }
      }

      const txRes = insertTx.run({
        accountId,
        date: tx.date,
        payee: finalPayee,
        originalPayee: tx.originalPayee,
        categoryId: finalCategoryId,
        amountCents: tx.amountCents,
        isReviewed: tx.isReviewed ? 1 : 0,
        isExcluded: finalExcluded ? 1 : 0,
        isTransfer: tx.isTransfer ? 1 : 0,
        notes: tx.notes,
        importBatchId: batchId,
        importSource: importer.id,
        dedupHash: tx.dedupHash,
      });

      const txId = Number(txRes.lastInsertRowid);
      for (const tagId of tagIds) {
        insertTxTag.run(txId, tagId);
      }

      rowsImported++;
    }

    updateBatch.run(rowsImported, rowsSkipped, batchId);
  });

  runTransaction();

  const transfersMatched = matchTransfers(db);

  const batchRow = db
    .prepare(
      `
      SELECT
        id,
        source_type AS sourceType,
        filename,
        rows_total AS rowsTotal,
        rows_imported AS rowsImported,
        rows_skipped AS rowsSkipped,
        created_at AS createdAt
      FROM import_batches
      WHERE id = ?
    `,
    )
    .get(batchId) as ImportBatch;

  return {
    batch: batchRow,
    accountsCreated,
    categoriesCreated,
    transfersMatched,
    rulesApplied,
    warnings: parsed.warnings.slice(0, 50),
  };
}
