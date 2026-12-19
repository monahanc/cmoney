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
import { computeDedupHash, type ParsedTransaction, type TransactionImporter } from '../importers/types.js';
import {
  findDuplicateMatches,
  type ExistingTxForDedup,
  type IncomingTxForDedup,
} from './import-dedup.js';
import { evaluateRules, getEnabledRules } from './rules.js';
import { matchTransfers } from './transfers.js';

interface ExistingAccountRow {
  id: number;
  name: string;
  institution: string | null;
  account_type: AccountType;
  mask: string | null;
}

function matchExistingAccount(
  existingAccounts: ExistingAccountRow[],
  overrideAccount: ExistingAccountRow | undefined,
  name: string,
  accountType: AccountType,
  institution: string | null,
  mask: string | null,
): ExistingAccountRow | undefined {
  if (overrideAccount) return overrideAccount;
  const byName = existingAccounts.find((a) => a.name.toLowerCase() === name.toLowerCase());
  if (byName) return byName;
  if (mask) {
    const byMaskAndType = existingAccounts.find(
      (a) =>
        a.mask === mask &&
        (a.account_type === accountType ||
          (institution && a.institution?.toLowerCase() === institution.toLowerCase())),
    );
    if (byMaskAndType) return byMaskAndType;
  }
  return undefined;
}

function loadExistingTransactionsForDedup(db: DbInstance): ExistingTxForDedup[] {
  const rows = db
    .prepare(
      `SELECT
         id,
         account_id AS accountId,
         date,
         amount_cents AS amountCents,
         payee,
         original_payee AS originalPayee,
         import_source AS importSource,
         dedup_hash AS dedupHash
       FROM transactions`,
    )
    .all() as ExistingTxForDedup[];

  const hasAliasesTable = db
    .prepare(
      `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'transaction_dedup_aliases'`,
    )
    .get();
  if (!hasAliasesTable) {
    return rows;
  }

  const byId = new Map<number, ExistingTxForDedup>(rows.map((r) => [r.id, r]));
  const aliases = db
    .prepare(`SELECT dedup_hash, transaction_id, import_source FROM transaction_dedup_aliases`)
    .all() as Array<{ dedup_hash: string; transaction_id: number; import_source: string }>;

  for (const a of aliases) {
    const tx = byId.get(a.transaction_id);
    if (!tx) continue;
    if (!tx.aliasHashes) tx.aliasHashes = [];
    tx.aliasHashes.push(a.dedup_hash);
    if (!tx.claimedSources) tx.claimedSources = new Set<string>();
    tx.claimedSources.add(a.import_source);
  }

  return rows;
}

function prepareIncomingForDedup(
  transactions: ParsedTransaction[],
  importerId: string,
  existingAccounts: ExistingAccountRow[],
  overrideAccount: ExistingAccountRow | undefined,
): Array<{
  tx: ParsedTransaction;
  matchedAccount: ExistingAccountRow | undefined;
  effectiveHash: string;
  dedupInput: IncomingTxForDedup;
}> {
  const overrideOccMap = new Map<string, number>();

  return transactions.map((tx, index) => {
    const matchedAccount = matchExistingAccount(
      existingAccounts,
      overrideAccount,
      tx.accountName,
      tx.inferredAccountType,
      tx.inferredInstitution,
      tx.inferredMask,
    );

    let effectiveHash = tx.dedupHash;
    if (overrideAccount) {
      const baseKey = `${overrideAccount.id}|${tx.date}|${tx.amountCents}|${tx.originalPayee.toLowerCase()}`;
      const occ = overrideOccMap.get(baseKey) ?? 0;
      overrideOccMap.set(baseKey, occ + 1);
      effectiveHash = computeDedupHash(
        importerId,
        `acct-${overrideAccount.id}`,
        tx.date,
        tx.amountCents,
        tx.originalPayee,
        occ,
      );
    }

    return {
      tx,
      matchedAccount,
      effectiveHash,
      dedupInput: {
        index,
        accountId: matchedAccount?.id ?? null,
        date: tx.date,
        settlementDate: tx.settlementDate ?? null,
        amountCents: tx.amountCents,
        originalPayee: tx.originalPayee,
        effectiveHash,
        importSource: importerId,
      },
    };
  });
}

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
  params: { content: string; filename: string; importerId?: string; accountId?: number },
): ImportPreview {
  const importer = resolveImporter(params.content, params.importerId, params.filename);
  const existingAccounts = db
    .prepare(`SELECT id, name, institution, account_type, mask FROM accounts`)
    .all() as ExistingAccountRow[];

  const overrideAccount = params.accountId
    ? existingAccounts.find((a) => a.id === params.accountId)
    : undefined;
  if (params.accountId && !overrideAccount) {
    throw new Error(`Target account #${params.accountId} was not found.`);
  }

  const parsed = importer.parse(params.content, {
    knownAccountNames: existingAccounts.map((a) => a.name),
    filename: params.filename,
  });

  const existingTransactions = loadExistingTransactionsForDedup(db);
  const prepared = prepareIncomingForDedup(
    parsed.transactions,
    importer.id,
    existingAccounts,
    overrideAccount,
  );
  const duplicateMatches = findDuplicateMatches(
    prepared.map((p) => p.dedupInput),
    existingTransactions,
  );

  const accountsDetectedSet = new Set<string>();
  const newAccountsSet = new Set<string>();
  let rowsNew = 0;
  let rowsDuplicate = 0;
  let minDate: string | null = null;
  let maxDate: string | null = null;

  const previewRows = prepared.map(({ tx, matchedAccount }, index) => {
    const resolvedName = matchedAccount?.name ?? tx.accountName;
    accountsDetectedSet.add(resolvedName);
    if (!matchedAccount) newAccountsSet.add(resolvedName);
    if (!minDate || tx.date < minDate) minDate = tx.date;
    if (!maxDate || tx.date > maxDate) maxDate = tx.date;

    const isDuplicate = duplicateMatches.has(index);
    if (isDuplicate) {
      rowsDuplicate++;
    } else {
      rowsNew++;
    }

    return {
      date: tx.date,
      accountName: resolvedName,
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
  const newAccounts = Array.from(newAccountsSet).sort();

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
  params: {
    content: string;
    filename: string;
    importerId?: string;
    applyRules?: boolean;
    accountId?: number;
  },
): ImportResult {
  const importer = resolveImporter(params.content, params.importerId, params.filename);
  const existingAccounts = db
    .prepare(`SELECT id, name, institution, account_type, mask FROM accounts`)
    .all() as ExistingAccountRow[];

  const overrideAccount = params.accountId
    ? existingAccounts.find((a) => a.id === params.accountId)
    : undefined;
  if (params.accountId && !overrideAccount) {
    throw new Error(`Target account #${params.accountId} was not found.`);
  }

  const accountIdByLower = new Map<string, number>(
    existingAccounts.map((a) => [a.name.toLowerCase(), a.id]),
  );

  const parsed = importer.parse(params.content, {
    knownAccountNames: existingAccounts.map((a) => a.name),
    filename: params.filename,
  });

  db.exec(`
    CREATE TABLE IF NOT EXISTS transaction_dedup_aliases (
      dedup_hash TEXT PRIMARY KEY,
      transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      import_source TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_tx_dedup_aliases_tx ON transaction_dedup_aliases(transaction_id);
  `);

  const existingTransactions = loadExistingTransactionsForDedup(db);
  const prepared = prepareIncomingForDedup(
    parsed.transactions,
    importer.id,
    existingAccounts,
    overrideAccount,
  );
  const duplicateMatches = findDuplicateMatches(
    prepared.map((p) => p.dedupInput),
    existingTransactions,
  );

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
  const insertDedupAlias = db.prepare(`
    INSERT OR IGNORE INTO transaction_dedup_aliases (dedup_hash, transaction_id, import_source)
    VALUES (?, ?, ?)
  `);
  const insertTx = db.prepare(`
    INSERT INTO transactions (
      account_id, date, payee, original_payee, category_id, amount_cents,
      is_reviewed, is_excluded, is_transfer, notes, import_batch_id, import_source, dedup_hash,
      activity_type, symbol, quantity, unit_price, fees_cents, settlement_date
    ) VALUES (
      @accountId, @date, @payee, @originalPayee, @categoryId, @amountCents,
      @isReviewed, @isExcluded, @isTransfer, @notes, @importBatchId, @importSource, @dedupHash,
      @activityType, @symbol, @quantity, @unitPrice, @feesCents, @settlementDate
    )
  `);
  const insertTxTag = db.prepare(`
    INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)
  `);

  let batchId = 0;

  const runTransaction = db.transaction(() => {
    const batchRes = insertBatch.run(importer.id, params.filename, parsed.transactions.length);
    batchId = Number(batchRes.lastInsertRowid);

    for (let index = 0; index < prepared.length; index++) {
      const { tx, matchedAccount, effectiveHash } = prepared[index];
      const matchedTxId = duplicateMatches.get(index);
      if (matchedTxId !== undefined) {
        insertDedupAlias.run(effectiveHash, matchedTxId, importer.id);
        rowsSkipped++;
        continue;
      }

      const acctKey = tx.accountName.toLowerCase();
      let accountId = matchedAccount?.id ?? overrideAccount?.id ?? accountIdByLower.get(acctKey);
      const resolvedAccountName = matchedAccount?.name ?? overrideAccount?.name ?? tx.accountName;
      if (!accountId) {
        const res = insertAccount.run({
          name: tx.accountName,
          institution: tx.inferredInstitution,
          accountType: tx.inferredAccountType as AccountType,
          mask: tx.inferredMask,
        });
        accountId = Number(res.lastInsertRowid);
        accountIdByLower.set(acctKey, accountId);
        existingAccounts.push({
          id: accountId,
          name: tx.accountName,
          institution: tx.inferredInstitution,
          account_type: tx.inferredAccountType,
          mask: tx.inferredMask,
        });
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
          accountName: resolvedAccountName,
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
        dedupHash: effectiveHash,
        activityType: tx.activityType ?? null,
        symbol: tx.symbol ?? null,
        quantity: tx.quantity ?? null,
        unitPrice: tx.unitPrice ?? null,
        feesCents: tx.feesCents ?? null,
        settlementDate: tx.settlementDate ?? null,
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
