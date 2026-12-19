import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  createDoubleEntryTables,
  migrateLegacyToDoubleEntry,
  seedSystemLedgerAccounts,
  type LedgerAccountClass,
  type LedgerAccountSubtype,
} from './migration-double-entry.js';

export type DbInstance = Database.Database;

let dbInstance: Database.Database | null = null;

export const CATEGORY_PALETTE = [
  '#2563eb', // blue
  '#0d9488', // teal
  '#7c3aed', // violet
  '#d97706', // amber
  '#e11d48', // rose
  '#059669', // emerald
  '#ea580c', // orange
  '#4f46e5', // indigo
  '#0891b2', // cyan
  '#db2777', // pink
  '#65a30d', // lime
  '#64748b', // slate
];

export function pickCategoryColor(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('uncategorized') || lower.includes('imbalance')) return '#94a3b8';
  if (lower.includes('transfer') || lower.includes('credit card payment') || lower.includes('equity')) {
    return '#64748b';
  }
  if (lower.includes('income') || lower.includes('salary') || lower.includes('interest')) return '#059669';
  let hash = 0;
  for (let i = 0; i < lower.length; i++) {
    hash = (hash * 31 + lower.charCodeAt(i)) >>> 0;
  }
  return CATEGORY_PALETTE[hash % CATEGORY_PALETTE.length];
}

export function getDefaultDbPath(): string {
  return process.env.DATABASE_PATH || path.resolve(process.cwd(), 'data', 'cmoney.db');
}

export function openDatabase(dbPath: string = getDefaultDbPath()): Database.Database {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  initializeSchema(db);
  return db;
}

export function getDb(): Database.Database {
  if (!dbInstance) {
    dbInstance = openDatabase();
  }
  return dbInstance;
}

export function setDbForTesting(db: Database.Database | null): void {
  dbInstance = db;
}

export function initializeSchema(db: Database.Database): void {
  // Run atomic in-place migration if this is an existing legacy single-entry DB
  migrateLegacyToDoubleEntry(db);
  // Ensure all double-entry tables & indexes exist on fresh DBs
  createDoubleEntryTables(db);
  // Seed core system accounts (Equity:Imbalance, Equity:Opening Balances, Equity:Investment Trades, Assets:Reimbursable)
  seedSystemLedgerAccounts(db);
}

export function getSystemLedgerAccounts(db: Database.Database): {
  imbalanceId: number;
  openingBalancesId: number;
  reimbursableId: number;
  investmentTradeId: number;
} {
  return seedSystemLedgerAccounts(db);
}

/**
 * Resolves or creates an income/expense/equity offset account by hierarchical `full_name`
 * (e.g. "Dining & Drinks", "Auto & Transport:Gas & Fuel", "Personal Income:Interest Earned").
 * Legacy pseudo-categories ("Uncategorized", "Transfer*") map to `Equity:Imbalance`.
 */
export function ensureLedgerOffsetAccount(
  db: Database.Database,
  fullNameRaw: string,
  hintKind?: 'expense' | 'income' | 'transfer' | 'uncategorized',
): { id: number; createdCount: number } {
  const sys = seedSystemLedgerAccounts(db);
  const cleaned = fullNameRaw.trim();
  const lower = cleaned.toLowerCase();

  if (!cleaned || lower === 'uncategorized' || lower === 'equity:imbalance' || hintKind === 'uncategorized') {
    return { id: sys.imbalanceId, createdCount: 0 };
  }
  if (lower === 'opening balance' || lower === 'opening balances' || lower === 'equity:opening balances') {
    return { id: sys.openingBalancesId, createdCount: 0 };
  }
  if (
    lower === 'investment:buy' ||
    lower === 'investment:sell' ||
    lower === 'investment:reinvest' ||
    lower === 'investment:other' ||
    lower === 'equity:investment trades'
  ) {
    return { id: sys.investmentTradeId, createdCount: 0 };
  }
  if (
    hintKind === 'transfer' ||
    lower === 'transfer' ||
    lower.startsWith('transfer:') ||
    lower.includes('credit card payment')
  ) {
    return { id: sys.imbalanceId, createdCount: 0 };
  }

  const existing = db
    .prepare(`SELECT id FROM ledger_accounts WHERE full_name = ?`)
    .get(cleaned) as { id: number } | undefined;
  if (existing) {
    return { id: existing.id, createdCount: 0 };
  }

  const inferredClass: LedgerAccountClass =
    hintKind === 'income' ||
    lower.includes('income') ||
    lower.includes('paycheck') ||
    lower.includes('salary') ||
    lower.includes('interest earned') ||
    lower.includes('dividend') ||
    lower.includes('bonus')
      ? 'income'
      : 'expense';
  const inferredSubtype: LedgerAccountSubtype = inferredClass === 'income' ? 'income' : 'expense';

  const parts = cleaned
    .split(':')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    return { id: sys.imbalanceId, createdCount: 0 };
  }

  let parentId: number | null = null;
  let runningFullName = '';
  let createdCount = 0;
  let lastId = sys.imbalanceId;

  const find = db.prepare(`SELECT id FROM ledger_accounts WHERE full_name = ?`);
  const insert = db.prepare(`
    INSERT INTO ledger_accounts (name, parent_id, full_name, account_class, subtype, color)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    runningFullName = i === 0 ? part : `${runningFullName}:${part}`;
    const found = find.get(runningFullName) as { id: number } | undefined;
    if (found) {
      parentId = found.id;
      lastId = found.id;
    } else {
      const color = pickCategoryColor(parts[0]);
      const res = insert.run(part, parentId, runningFullName, inferredClass, inferredSubtype, color);
      lastId = Number(res.lastInsertRowid);
      parentId = lastId;
      createdCount++;
    }
  }

  return { id: lastId, createdCount };
}
