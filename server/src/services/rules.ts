import type Database from 'better-sqlite3';
import type { RuleDto, RuleMatchField, RuleMatchType } from '../../../shared/types.js';
import { getSystemLedgerAccounts } from '../db/database.js';
import { reassignEntryOffsetAccount } from './ledger.js';

export interface RuleRecord {
  id: number;
  name: string;
  priority: number;
  enabled: number;
  match_field: RuleMatchField;
  match_type: RuleMatchType;
  match_value: string;
  account_id: number | null;
  min_amount_cents: number | null;
  max_amount_cents: number | null;
  set_payee: string | null;
  set_offset_account_id: number | null;
  set_tag_id: number | null;
}

export interface RuleCandidate {
  accountId: number;
  accountName?: string;
  payee: string;
  originalPayee: string;
  notes: string | null;
  amountCents: number;
}

export interface RuleApplicationResult {
  payee?: string;
  offsetAccountId?: number;
  tagIds: number[];
  matchedRuleIds: number[];
}

export function getEnabledRules(db: Database.Database): RuleRecord[] {
  return db
    .prepare(
      `SELECT id, name, priority, enabled, match_field, match_type, match_value,
              account_id, min_amount_cents, max_amount_cents,
              set_payee, set_offset_account_id, set_tag_id
       FROM categorization_rules
       WHERE enabled = 1
       ORDER BY priority ASC, id ASC`,
    )
    .all() as RuleRecord[];
}

export function doesRuleMatch(rule: RuleRecord, tx: RuleCandidate): boolean {
  if (rule.account_id !== null && rule.account_id !== tx.accountId) {
    return false;
  }

  const absAmount = Math.abs(tx.amountCents);
  if (rule.min_amount_cents !== null && absAmount < rule.min_amount_cents) {
    return false;
  }
  if (rule.max_amount_cents !== null && absAmount > rule.max_amount_cents) {
    return false;
  }

  let fieldValue = '';
  switch (rule.match_field) {
    case 'payee':
      fieldValue = tx.payee;
      break;
    case 'original_payee':
      fieldValue = tx.originalPayee;
      break;
    case 'account':
      fieldValue = tx.accountName ?? '';
      break;
    case 'notes':
      fieldValue = tx.notes ?? '';
      break;
  }

  const target = fieldValue.trim().toLowerCase();
  const pattern = rule.match_value.trim();
  if (!pattern) return false;

  switch (rule.match_type) {
    case 'contains':
      return target.includes(pattern.toLowerCase());
    case 'starts_with':
      return target.startsWith(pattern.toLowerCase());
    case 'exact':
      return target === pattern.toLowerCase();
    case 'regex':
      try {
        return new RegExp(pattern, 'i').test(fieldValue);
      } catch {
        return false;
      }
    default:
      return false;
  }
}

export function evaluateRules(rules: RuleRecord[], tx: RuleCandidate): RuleApplicationResult {
  const result: RuleApplicationResult = {
    tagIds: [],
    matchedRuleIds: [],
  };

  for (const rule of rules) {
    if (!doesRuleMatch(rule, tx)) continue;
    result.matchedRuleIds.push(rule.id);

    if (result.payee === undefined && rule.set_payee) {
      result.payee = rule.set_payee;
    }
    if (result.offsetAccountId === undefined && rule.set_offset_account_id !== null) {
      result.offsetAccountId = rule.set_offset_account_id;
    }
    if (rule.set_tag_id !== null && !result.tagIds.includes(rule.set_tag_id)) {
      result.tagIds.push(rule.set_tag_id);
    }
  }

  return result;
}

export function listRules(db: Database.Database, onlyEnabled = false): RuleDto[] {
  const rows = db
    .prepare(
      `SELECT
         r.id, r.name, r.priority, r.enabled, r.match_field, r.match_type, r.match_value,
         r.account_id, a.name AS account_name, r.min_amount_cents, r.max_amount_cents,
         r.set_payee, r.set_offset_account_id, oa.full_name AS set_offset_account_full_name,
         r.set_tag_id, t.name AS set_tag_name
       FROM categorization_rules r
       LEFT JOIN ledger_accounts a ON a.id = r.account_id
       LEFT JOIN ledger_accounts oa ON oa.id = r.set_offset_account_id
       LEFT JOIN tags t ON t.id = r.set_tag_id
       ${onlyEnabled ? 'WHERE r.enabled = 1' : ''}
       ORDER BY r.priority ASC, r.id ASC`,
    )
    .all() as Array<{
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
    set_offset_account_id: number | null;
    set_offset_account_full_name: string | null;
    set_tag_id: number | null;
    set_tag_name: string | null;
  }>;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    priority: r.priority,
    enabled: r.enabled === 1,
    matchField: r.match_field,
    matchType: r.match_type,
    matchValue: r.match_value,
    accountId: r.account_id,
    accountName: r.account_name,
    minAmountCents: r.min_amount_cents,
    maxAmountCents: r.max_amount_cents,
    setPayee: r.set_payee,
    setOffsetAccountId: r.set_offset_account_id,
    setOffsetAccountFullName: r.set_offset_account_full_name,
    setTagId: r.set_tag_id,
    setTagName: r.set_tag_name,
  }));
}

export function applyRulesToExisting(
  db: Database.Database,
  options: {
    ruleId?: number;
    onlyUncategorized?: boolean;
    onlyUnreviewed?: boolean;
    dryRun?: boolean;
  } = {},
): { matchedCount: number; updatedCount: number } {
  const rules = options.ruleId
    ? (db
        .prepare(
          `SELECT id, name, priority, enabled, match_field, match_type, match_value,
                  account_id, min_amount_cents, max_amount_cents,
                  set_payee, set_offset_account_id, set_tag_id
           FROM categorization_rules
           WHERE id = ?`,
        )
        .all(options.ruleId) as RuleRecord[])
    : getEnabledRules(db);

  if (rules.length === 0) {
    return { matchedCount: 0, updatedCount: 0 };
  }

  const sys = getSystemLedgerAccounts(db);
  const where: string[] = [
    `a.account_class IN ('asset', 'liability')`,
    `(SELECT COUNT(*) FROM splits sx WHERE sx.entry_id = e.id) = 2`,
  ];
  const params: unknown[] = [];

  if (options.onlyUnreviewed) {
    where.push(`e.is_reviewed = 0`);
  }
  if (options.onlyUncategorized) {
    where.push(`EXISTS (SELECT 1 FROM splits si WHERE si.entry_id = e.id AND si.account_id = ?)`);
    params.push(sys.imbalanceId);
  }

  const rows = db
    .prepare(
      `SELECT
         e.id AS entry_id,
         s.account_id,
         a.name AS account_name,
         e.description AS payee,
         e.original_description AS original_payee,
         e.notes,
         s.amount_cents
       FROM journal_entries e
       JOIN splits s ON s.entry_id = e.id
       JOIN ledger_accounts a ON a.id = s.account_id
       WHERE ${where.join(' AND ')}
       GROUP BY e.id`,
    )
    .all(...params) as Array<{
    entry_id: number;
    account_id: number;
    account_name: string;
    payee: string;
    original_payee: string;
    notes: string | null;
    amount_cents: number;
  }>;

  const updateDesc = db.prepare(
    `UPDATE journal_entries SET description = ?, updated_at = datetime('now') WHERE id = ?`,
  );
  const insertTag = db.prepare(`INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)`);

  let matchedCount = 0;
  let updatedCount = 0;

  const run = db.transaction(() => {
    for (const row of rows) {
      const applied = evaluateRules(rules, {
        accountId: row.account_id,
        accountName: row.account_name,
        payee: row.payee,
        originalPayee: row.original_payee,
        notes: row.notes,
        amountCents: row.amount_cents,
      });

      if (applied.matchedRuleIds.length === 0) continue;
      matchedCount++;

      if (options.dryRun) {
        updatedCount++;
        continue;
      }

      let changed = false;
      if (applied.payee && applied.payee !== row.payee) {
        updateDesc.run(applied.payee, row.entry_id);
        changed = true;
      }
      if (applied.offsetAccountId !== undefined) {
        if (reassignEntryOffsetAccount(db, row.entry_id, applied.offsetAccountId)) {
          changed = true;
        }
      }
      for (const tagId of applied.tagIds) {
        const res = insertTag.run(row.entry_id, tagId);
        if (res.changes > 0) changed = true;
      }

      if (changed) updatedCount++;
    }
  });

  run();
  return { matchedCount, updatedCount };
}

export function applyRulesToExistingTransactions(
  db: Database.Database,
  onlyRuleId?: number,
): { matchedCount: number; updatedCount: number } {
  return applyRulesToExisting(db, { ruleId: onlyRuleId, dryRun: false });
}
