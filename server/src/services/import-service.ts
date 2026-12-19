import {
  pickColorForName,
  type ImportBatch,
  type ImportPreview,
  type ImportResult,
  type LedgerAccountClass,
  type LedgerAccountSubtype,
} from '../../../shared/types.js';
import {
  ensureLedgerOffsetAccount,
  getSystemLedgerAccounts,
  type DbInstance,
} from '../db/database.js';
import { mapLegacyAccountTypeToClass } from '../db/migration-double-entry.js';
import { detectImporter, getImporter } from '../importers/registry.js';
import { computeDedupHash, type ParsedTransaction, type TransactionImporter } from '../importers/types.js';
import {
  findDuplicateMatches,
  type ExistingTxForDedup,
  type IncomingTxForDedup,
} from './import-dedup.js';
import { evaluateRules, getEnabledRules } from './rules.js';
import { autoMergeTransfers } from './transfers.js';

interface ExistingAccountRow {
  id: number;
  name: string;
  full_name: string;
  institution: string | null;
  account_class: LedgerAccountClass;
  subtype: LedgerAccountSubtype;
  mask: string | null;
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

function loadBalanceSheetAccounts(db: DbInstance): ExistingAccountRow[] {
  return db
    .prepare(
      `SELECT id, name, full_name, institution, account_class, subtype, mask
       FROM ledger_accounts
       WHERE account_class IN ('asset', 'liability')`,
    )
    .all() as ExistingAccountRow[];
}

function matchExistingAccount(
  existingAccounts: ExistingAccountRow[],
  overrideAccount: ExistingAccountRow | undefined,
  name: string,
  subtype: string,
  institution: string | null,
  mask: string | null,
): ExistingAccountRow | undefined {
  if (overrideAccount) return overrideAccount;
  const lower = name.toLowerCase();
  const byName = existingAccounts.find(
    (a) => a.name.toLowerCase() === lower || a.full_name.toLowerCase() === lower,
  );
  if (byName) return byName;
  if (mask) {
    const byMaskAndType = existingAccounts.find(
      (a) =>
        a.mask === mask &&
        (a.subtype === subtype ||
          (institution && a.institution?.toLowerCase() === institution.toLowerCase())),
    );
    if (byMaskAndType) return byMaskAndType;
  }
  return undefined;
}

function loadExistingSplitsForDedup(db: DbInstance): ExistingTxForDedup[] {
  const rows = db
    .prepare(
      `SELECT
         s.id,
         s.account_id AS accountId,
         e.date,
         s.amount_cents AS amountCents,
         e.description AS payee,
         e.original_description AS originalPayee,
         s.import_source AS importSource,
         s.dedup_hash AS dedupHash
       FROM splits s
       JOIN journal_entries e ON e.id = s.entry_id
       JOIN ledger_accounts a ON a.id = s.account_id
       WHERE a.account_class IN ('asset', 'liability')`,
    )
    .all() as ExistingTxForDedup[];

  const byId = new Map<number, ExistingTxForDedup>(rows.map((r) => [r.id, r]));
  const aliases = db
    .prepare(`SELECT dedup_hash, split_id, import_source FROM split_dedup_aliases`)
    .all() as Array<{ dedup_hash: string; split_id: number; import_source: string }>;

  for (const a of aliases) {
    const row = byId.get(a.split_id);
    if (!row) continue;
    if (!row.aliasHashes) row.aliasHashes = [];
    row.aliasHashes.push(a.dedup_hash);
    if (!row.claimedSources) row.claimedSources = new Set<string>();
    row.claimedSources.add(a.import_source);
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

export function previewImport(
  db: DbInstance,
  params: { content: string; filename: string; importerId?: string; accountId?: number },
): ImportPreview {
  const importer = resolveImporter(params.content, params.importerId, params.filename);
  const existingAccounts = loadBalanceSheetAccounts(db);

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

  const existingSplits = loadExistingSplitsForDedup(db);
  const prepared = prepareIncomingForDedup(
    parsed.transactions,
    importer.id,
    existingAccounts,
    overrideAccount,
  );
  const duplicateMatches = findDuplicateMatches(
    prepared.map((p) => p.dedupInput),
    existingSplits,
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
      categoryFullName: tx.isTransfer ? 'Equity:Imbalance (Transfer)' : tx.categoryFullName,
      amountCents: tx.amountCents,
      isReviewed: tx.isReviewed,
      isExcluded: tx.isExcluded,
      isTransfer: tx.isTransfer,
      isDuplicate,
    };
  });

  return {
    importerId: importer.id,
    importerLabel: importer.label,
    rowsTotal: parsed.transactions.length,
    rowsNew,
    rowsDuplicate,
    dateRange: { min: minDate, max: maxDate },
    accountsDetected: Array.from(accountsDetectedSet).sort(),
    newAccounts: Array.from(newAccountsSet).sort(),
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
  const existingAccounts = loadBalanceSheetAccounts(db);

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

  const existingSplits = loadExistingSplitsForDedup(db);
  const prepared = prepareIncomingForDedup(
    parsed.transactions,
    importer.id,
    existingAccounts,
    overrideAccount,
  );
  const duplicateMatches = findDuplicateMatches(
    prepared.map((p) => p.dedupInput),
    existingSplits,
  );

  const rules = params.applyRules === false ? [] : getEnabledRules(db);
  const sys = getSystemLedgerAccounts(db);

  let accountsCreated = 0;
  let categoriesCreated = 0;
  let rowsImported = 0;
  let rowsSkipped = 0;
  let rulesApplied = 0;

  const insertAccount = db.prepare(`
    INSERT INTO ledger_accounts (name, parent_id, full_name, account_class, subtype, institution, mask, color)
    VALUES (@name, NULL, @name, @accountClass, @subtype, @institution, @mask, @color)
  `);
  const insertBatch = db.prepare(`
    INSERT INTO import_batches (source_type, filename, rows_total, rows_imported, rows_skipped)
    VALUES (?, ?, ?, 0, 0)
  `);
  const updateBatch = db.prepare(`
    UPDATE import_batches SET rows_imported = ?, rows_skipped = ? WHERE id = ?
  `);
  const insertDedupAlias = db.prepare(`
    INSERT OR IGNORE INTO split_dedup_aliases (dedup_hash, split_id, import_source)
    VALUES (?, ?, ?)
  `);
  const insertEntry = db.prepare(`
    INSERT INTO journal_entries (date, description, original_description, notes, is_reviewed)
    VALUES (@date, @description, @originalDescription, @notes, @isReviewed)
  `);
  const insertSplit = db.prepare(`
    INSERT INTO splits (
      entry_id, account_id, amount_cents, memo, import_batch_id, import_source, dedup_hash,
      activity_type, symbol, quantity, unit_price, fees_cents, settlement_date
    ) VALUES (
      @entryId, @accountId, @amountCents, @memo, @importBatchId, @importSource, @dedupHash,
      @activityType, @symbol, @quantity, @unitPrice, @feesCents, @settlementDate
    )
  `);
  const insertEntryTag = db.prepare(`
    INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)
  `);

  let batchId = 0;

  const runTransaction = db.transaction(() => {
    const batchRes = insertBatch.run(importer.id, params.filename, parsed.transactions.length);
    batchId = Number(batchRes.lastInsertRowid);

    for (let index = 0; index < prepared.length; index++) {
      const { tx, matchedAccount, effectiveHash } = prepared[index];
      const matchedSplitId = duplicateMatches.get(index);
      if (matchedSplitId !== undefined) {
        insertDedupAlias.run(effectiveHash, matchedSplitId, importer.id);
        rowsSkipped++;
        continue;
      }

      const acctKey = tx.accountName.toLowerCase();
      let accountId = matchedAccount?.id ?? overrideAccount?.id ?? accountIdByLower.get(acctKey);
      const resolvedAccountName = matchedAccount?.name ?? overrideAccount?.name ?? tx.accountName;
      if (!accountId) {
        const accountClass = mapLegacyAccountTypeToClass(tx.inferredAccountType);
        const res = insertAccount.run({
          name: tx.accountName,
          accountClass,
          subtype: tx.inferredAccountType,
          institution: tx.inferredInstitution,
          mask: tx.inferredMask,
          color:
            accountClass === 'liability'
              ? '#e11d48'
              : tx.inferredAccountType === 'investment'
                ? '#7c3aed'
                : pickColorForName(tx.accountName),
        });
        accountId = Number(res.lastInsertRowid);
        accountIdByLower.set(acctKey, accountId);
        existingAccounts.push({
          id: accountId,
          name: tx.accountName,
          full_name: tx.accountName,
          institution: tx.inferredInstitution,
          account_class: accountClass,
          subtype: tx.inferredAccountType as LedgerAccountSubtype,
          mask: tx.inferredMask,
        });
        accountsCreated++;
      }

      // Resolve offset ledger account (transfers/uncategorized route to Equity:Imbalance for auto-merge or triage)
      let offsetAccountId = sys.imbalanceId;
      if (!tx.isTransfer && !tx.isExcluded) {
        const offsetRes = ensureLedgerOffsetAccount(db, tx.categoryFullName, tx.inferredCategoryKind);
        offsetAccountId = offsetRes.id;
        categoriesCreated += offsetRes.createdCount;
      } else if (
        tx.categoryFullName === 'Investment:Buy' ||
        tx.categoryFullName === 'Investment:Sell' ||
        tx.categoryFullName === 'Investment:Reinvest' ||
        tx.categoryFullName === 'Investment:Other'
      ) {
        offsetAccountId = sys.investmentTradeId;
      }

      let finalDescription = tx.payee;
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
          if (applied.payee) finalDescription = applied.payee;
          if (applied.offsetAccountId !== undefined && applied.offsetAccountId !== accountId) {
            offsetAccountId = applied.offsetAccountId;
          }
          tagIds = applied.tagIds;
        }
      }

      const entryRes = insertEntry.run({
        date: tx.date,
        description: finalDescription,
        originalDescription: tx.originalPayee,
        notes: tx.notes,
        isReviewed: tx.isReviewed ? 1 : 0,
      });
      const entryId = Number(entryRes.lastInsertRowid);

      // Bank/brokerage account split (Debit = +, Credit = -)
      insertSplit.run({
        entryId,
        accountId,
        amountCents: tx.amountCents,
        memo: null,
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

      // Balancing offset split (-amountCents)
      insertSplit.run({
        entryId,
        accountId: offsetAccountId,
        amountCents: -tx.amountCents,
        memo: null,
        importBatchId: null,
        importSource: null,
        dedupHash: null,
        activityType: null,
        symbol: null,
        quantity: null,
        unitPrice: null,
        feesCents: null,
        settlementDate: null,
      });

      for (const tagId of tagIds) {
        insertEntryTag.run(entryId, tagId);
      }

      rowsImported++;
    }

    updateBatch.run(rowsImported, rowsSkipped, batchId);
  });

  runTransaction();

  const transfersMatched = autoMergeTransfers(db);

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
