import type { DbInstance } from '../db/database.js';
import type { RuleDto, RuleMatchField, RuleMatchType } from '../../../shared/types.js';

export interface RuleCandidate {
  accountId: number | null;
  accountName: string;
  payee: string;
  originalPayee: string;
  notes: string | null;
  amountCents: number;
}

export interface RuleEvalResult {
  matchedRuleIds: number[];
  matchedRuleNames: string[];
  payee?: string;
  categoryId?: number;
  isExcluded?: boolean;
  tagIds: number[];
}

interface RuleRow {
  id: number;
  name: string;
  priority: number;
  enabled: number;
  match_field: RuleMatchField;
  match_type: RuleMatchType;
  match_value: string;
  account_id: number | null;
  account_name: string | null;
  min_amount_cents: number | null;
  max_amount_cents: number | null;
  set_payee: string | null;
  set_category_id: number | null;
  set_category_full_name: string | null;
  set_excluded: number | null;
  set_tag_id: number | null;
  set_tag_name: string | null;
}

function mapRuleRow(row: RuleRow): RuleDto {
  return {
    id: row.id,
    name: row.name,
    priority: row.priority,
    enabled: Boolean(row.enabled),
    matchField: row.match_field,
    matchType: row.match_type,
    matchValue: row.match_value,
    accountId: row.account_id,
    accountName: row.account_name,
    minAmountCents: row.min_amount_cents,
    maxAmountCents: row.max_amount_cents,
    setPayee: row.set_payee,
    setCategoryId: row.set_category_id,
    setCategoryFullName: row.set_category_full_name,
    setExcluded: row.set_excluded === null ? null : Boolean(row.set_excluded),
    setTagId: row.set_tag_id,
    setTagName: row.set_tag_name,
  };
}

export function listRules(db: DbInstance, onlyEnabled = false): RuleDto[] {
  const where = onlyEnabled ? 'WHERE r.enabled = 1' : '';
  const rows = db
    .prepare(
      `SELECT r.*,
              a.name AS account_name,
              c.full_name AS set_category_full_name,
              t.name AS set_tag_name
       FROM categorization_rules r
       LEFT JOIN accounts a ON a.id = r.account_id
       LEFT JOIN categories c ON c.id = r.set_category_id
       LEFT JOIN tags t ON t.id = r.set_tag_id
       ${where}
       ORDER BY r.priority ASC, r.id ASC`,
    )
    .all() as RuleRow[];
  return rows.map(mapRuleRow);
}

export function getEnabledRules(db: DbInstance): RuleDto[] {
  return listRules(db, true);
}

export function ruleMatchesCandidate(rule: RuleDto, candidate: RuleCandidate): boolean {
  if (rule.accountId !== null && candidate.accountId !== rule.accountId) {
    return false;
  }
  if (rule.minAmountCents !== null && candidate.amountCents < rule.minAmountCents) {
    return false;
  }
  if (rule.maxAmountCents !== null && candidate.amountCents > rule.maxAmountCents) {
    return false;
  }

  let target = '';
  switch (rule.matchField) {
    case 'payee':
      target = candidate.payee;
      break;
    case 'original_payee':
      target = candidate.originalPayee;
      break;
    case 'account':
      target = candidate.accountName;
      break;
    case 'notes':
      target = candidate.notes ?? '';
      break;
  }

  const needle = rule.matchValue.trim();
  if (!needle) return false;

  const targetLower = target.toLowerCase();
  const needleLower = needle.toLowerCase();

  switch (rule.matchType) {
    case 'contains':
      return targetLower.includes(needleLower);
    case 'starts_with':
      return targetLower.startsWith(needleLower);
    case 'exact':
      return targetLower === needleLower;
    case 'regex':
      try {
        return new RegExp(needle, 'i').test(target);
      } catch {
        return false;
      }
    default:
      return false;
  }
}

export function evaluateRules(rules: RuleDto[], candidate: RuleCandidate): RuleEvalResult {
  const result: RuleEvalResult = {
    matchedRuleIds: [],
    matchedRuleNames: [],
    tagIds: [],
  };

  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (!ruleMatchesCandidate(rule, candidate)) continue;

    result.matchedRuleIds.push(rule.id);
    result.matchedRuleNames.push(rule.name);

    if (rule.setPayee && result.payee === undefined) {
      result.payee = rule.setPayee;
    }
    if (rule.setCategoryId !== null && result.categoryId === undefined) {
      result.categoryId = rule.setCategoryId;
    }
    if (rule.setExcluded !== null && result.isExcluded === undefined) {
      result.isExcluded = rule.setExcluded;
    }
    if (rule.setTagId !== null && !result.tagIds.includes(rule.setTagId)) {
      result.tagIds.push(rule.setTagId);
    }
  }

  return result;
}

export function applyRulesToExisting(
  db: DbInstance,
  options: {
    ruleId?: number;
    onlyUncategorized?: boolean;
    onlyUnreviewed?: boolean;
    dryRun?: boolean;
  } = {},
): {
  matchedCount: number;
  updatedCount: number;
  sampleMatches: Array<{
    transactionId: number;
    date: string;
    payee: string;
    amountCents: number;
    ruleNames: string[];
    newCategory: string | null;
    newPayee: string | null;
  }>;
} {
  const allRules = getEnabledRules(db);
  const rules = options.ruleId ? allRules.filter((r) => r.id === options.ruleId) : allRules;

  if (rules.length === 0) {
    return { matchedCount: 0, updatedCount: 0, sampleMatches: [] };
  }

  const categoryNameById = new Map<number, string>();
  for (const r of rules) {
    if (r.setCategoryId !== null && r.setCategoryFullName) {
      categoryNameById.set(r.setCategoryId, r.setCategoryFullName);
    }
  }

  const conditions: string[] = [];
  if (options.onlyUncategorized) {
    conditions.push(`(t.category_id IS NULL OR c.full_name = 'Uncategorized')`);
  }
  if (options.onlyUnreviewed) {
    conditions.push(`t.is_reviewed = 0`);
  }
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const txRows = db
    .prepare(
      `SELECT t.id, t.date, t.payee, t.original_payee, t.account_id, a.name AS account_name,
              t.notes, t.amount_cents, t.category_id, t.is_excluded
       FROM transactions t
       JOIN accounts a ON a.id = t.account_id
       LEFT JOIN categories c ON c.id = t.category_id
       ${whereClause}
       ORDER BY t.date DESC, t.id DESC`,
    )
    .all() as Array<{
    id: number;
    date: string;
    payee: string;
    original_payee: string;
    account_id: number;
    account_name: string;
    notes: string | null;
    amount_cents: number;
    category_id: number | null;
    is_excluded: number;
  }>;

  const updateTx = db.prepare(`
    UPDATE transactions
    SET payee = ?,
        category_id = ?,
        is_excluded = ?,
        is_transfer = CASE WHEN ? IN (SELECT id FROM categories WHERE kind = 'transfer') THEN 1 ELSE is_transfer END,
        updated_at = datetime('now')
    WHERE id = ?
  `);
  const insertTag = db.prepare(`
    INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)
  `);

  let matchedCount = 0;
  let updatedCount = 0;
  const sampleMatches: Array<{
    transactionId: number;
    date: string;
    payee: string;
    amountCents: number;
    ruleNames: string[];
    newCategory: string | null;
    newPayee: string | null;
  }> = [];

  const run = db.transaction(() => {
    for (const tx of txRows) {
      const evalRes = evaluateRules(rules, {
        accountId: tx.account_id,
        accountName: tx.account_name,
        payee: tx.payee,
        originalPayee: tx.original_payee,
        notes: tx.notes,
        amountCents: tx.amount_cents,
      });

      if (evalRes.matchedRuleIds.length === 0) continue;
      matchedCount++;

      const nextPayee = evalRes.payee ?? tx.payee;
      const nextCategoryId = evalRes.categoryId ?? tx.category_id;
      const nextExcluded =
        evalRes.isExcluded === undefined ? tx.is_excluded : evalRes.isExcluded ? 1 : 0;

      if (sampleMatches.length < 30) {
        sampleMatches.push({
          transactionId: tx.id,
          date: tx.date,
          payee: tx.payee,
          amountCents: tx.amount_cents,
          ruleNames: evalRes.matchedRuleNames,
          newCategory:
            evalRes.categoryId !== undefined
              ? (categoryNameById.get(evalRes.categoryId) ?? null)
              : null,
          newPayee: evalRes.payee ?? null,
        });
      }

      if (!options.dryRun) {
        const changed =
          nextPayee !== tx.payee ||
          nextCategoryId !== tx.category_id ||
          nextExcluded !== tx.is_excluded;
        let touched = false;
        if (changed) {
          updateTx.run(nextPayee, nextCategoryId, nextExcluded, nextCategoryId, tx.id);
          touched = true;
        }
        for (const tagId of evalRes.tagIds) {
          const info = insertTag.run(tx.id, tagId);
          if (info.changes > 0) touched = true;
        }
        if (touched) updatedCount++;
      }
    }
  });

  run();
  return { matchedCount, updatedCount, sampleMatches };
}
