import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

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
  if (lower.includes('uncategorized')) return '#94a3b8';
  if (lower.includes('transfer') || lower.includes('credit card payment')) return '#64748b';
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
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      institution TEXT,
      account_type TEXT NOT NULL DEFAULT 'checking'
        CHECK (account_type IN ('checking', 'savings', 'credit_card', 'investment', 'cash', 'loan', 'other')),
      mask TEXT,
      opening_balance_cents INTEGER NOT NULL DEFAULT 0,
      is_hidden INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      parent_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
      full_name TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL DEFAULT 'expense'
        CHECK (kind IN ('expense', 'income', 'transfer', 'uncategorized')),
      color TEXT NOT NULL DEFAULT '#64748b',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      color TEXT NOT NULL DEFAULT '#3b82f6'
    );

    CREATE TABLE IF NOT EXISTS import_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_type TEXT NOT NULL,
      filename TEXT NOT NULL,
      rows_total INTEGER NOT NULL DEFAULT 0,
      rows_imported INTEGER NOT NULL DEFAULT 0,
      rows_skipped INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      payee TEXT NOT NULL,
      original_payee TEXT NOT NULL,
      category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      amount_cents INTEGER NOT NULL,
      is_reviewed INTEGER NOT NULL DEFAULT 0,
      is_excluded INTEGER NOT NULL DEFAULT 0,
      is_transfer INTEGER NOT NULL DEFAULT 0,
      transfer_pair_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
      notes TEXT,
      import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE CASCADE,
      import_source TEXT,
      dedup_hash TEXT UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS transaction_tags (
      transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
      PRIMARY KEY (transaction_id, tag_id)
    );

    CREATE TABLE IF NOT EXISTS categorization_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 100,
      enabled INTEGER NOT NULL DEFAULT 1,
      match_field TEXT NOT NULL DEFAULT 'payee'
        CHECK (match_field IN ('payee', 'original_payee', 'account', 'notes')),
      match_type TEXT NOT NULL DEFAULT 'contains'
        CHECK (match_type IN ('contains', 'starts_with', 'exact', 'regex')),
      match_value TEXT NOT NULL,
      account_id INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
      min_amount_cents INTEGER,
      max_amount_cents INTEGER,
      set_payee TEXT,
      set_category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      set_excluded INTEGER,
      set_tag_id INTEGER REFERENCES tags(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS investment_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      as_of_date TEXT NOT NULL,
      source_type TEXT NOT NULL,
      filename TEXT NOT NULL,
      total_value_cents INTEGER NOT NULL DEFAULT 0,
      total_cost_basis_cents INTEGER,
      total_gain_loss_cents INTEGER,
      day_change_cents INTEGER,
      holdings_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(account_id, as_of_date, source_type)
    );

    CREATE TABLE IF NOT EXISTS investment_holdings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_id INTEGER NOT NULL REFERENCES investment_snapshots(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      description TEXT NOT NULL,
      asset_class TEXT NOT NULL DEFAULT 'equity'
        CHECK (asset_class IN ('equity', 'etf', 'mutual_fund', 'cash', 'fixed_income', 'crypto', 'other')),
      quantity REAL NOT NULL DEFAULT 0,
      unit_price REAL,
      market_value_cents INTEGER NOT NULL,
      cost_basis_cents INTEGER,
      gain_loss_cents INTEGER,
      day_change_cents INTEGER,
      lot_type TEXT,
      acquired_date TEXT,
      grant_number TEXT,
      granted_qty REAL,
      vested_qty REAL,
      unvested_qty REAL
    );

    CREATE TABLE IF NOT EXISTS transaction_dedup_aliases (
      dedup_hash TEXT PRIMARY KEY,
      transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
      import_source TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_tx_dedup_aliases_tx ON transaction_dedup_aliases(transaction_id);
    CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date DESC);
    CREATE INDEX IF NOT EXISTS idx_transactions_account_date ON transactions(account_id, date DESC);
    CREATE INDEX IF NOT EXISTS idx_transactions_category ON transactions(category_id);
    CREATE INDEX IF NOT EXISTS idx_transactions_reviewed ON transactions(is_reviewed);
    CREATE INDEX IF NOT EXISTS idx_transactions_transfer ON transactions(is_transfer, transfer_pair_id);
    CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories(parent_id);
    CREATE INDEX IF NOT EXISTS idx_inv_snapshots_account_date ON investment_snapshots(account_id, as_of_date DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_inv_holdings_snapshot ON investment_holdings(snapshot_id);
    CREATE INDEX IF NOT EXISTS idx_inv_holdings_symbol ON investment_holdings(symbol);
  `);

  // Safe additive migrations for unified banking + investment transactions ledger
  const existingTxCols = new Set(
    (db.prepare(`PRAGMA table_info(transactions)`).all() as Array<{ name: string }>).map(
      (c) => c.name,
    ),
  );
  const txMigrations: Array<[string, string]> = [
    ['activity_type', 'TEXT'],
    ['symbol', 'TEXT'],
    ['quantity', 'REAL'],
    ['unit_price', 'REAL'],
    ['fees_cents', 'INTEGER'],
    ['settlement_date', 'TEXT'],
  ];
  for (const [col, colType] of txMigrations) {
    if (!existingTxCols.has(col)) {
      db.exec(`ALTER TABLE transactions ADD COLUMN ${col} ${colType}`);
    }
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_transactions_activity ON transactions(activity_type, date DESC);
    CREATE INDEX IF NOT EXISTS idx_transactions_symbol ON transactions(symbol);
  `);

  // Seed core system categories if absent
  const upsertSystemCat = db.prepare(`
    INSERT OR IGNORE INTO categories (name, parent_id, full_name, kind, color)
    VALUES (?, NULL, ?, ?, ?)
  `);
  upsertSystemCat.run('Uncategorized', 'Uncategorized', 'uncategorized', '#94a3b8');
  upsertSystemCat.run('Transfer', 'Transfer', 'transfer', '#64748b');

  const transferRow = db
    .prepare(`SELECT id FROM categories WHERE full_name = 'Transfer'`)
    .get() as { id: number } | undefined;

  if (transferRow) {
    db.prepare(`
      INSERT OR IGNORE INTO categories (name, parent_id, full_name, kind, color)
      VALUES ('Credit Card Payment', ?, 'Transfer:Credit Card Payment', 'transfer', '#64748b')
    `).run(transferRow.id);
    db.prepare(`
      INSERT OR IGNORE INTO categories (name, parent_id, full_name, kind, color)
      VALUES ('Investment Transfer', ?, 'Transfer:Investment Transfer', 'transfer', '#64748b')
    `).run(transferRow.id);
  }
}

export function ensureCategoryByFullName(
  db: Database.Database,
  fullNameRaw: string,
  hintKind?: 'expense' | 'income' | 'transfer' | 'uncategorized',
): { id: number; created: boolean } {
  const cleaned = fullNameRaw.trim() || 'Uncategorized';
  const existing = db
    .prepare('SELECT id FROM categories WHERE full_name = ?')
    .get(cleaned) as { id: number } | undefined;
  if (existing) {
    return { id: existing.id, created: false };
  }

  const inferredKind = inferCategoryKind(cleaned, hintKind);
  const parts = cleaned
    .split(':')
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length <= 1) {
    const color = pickCategoryColor(cleaned);
    const info = db
      .prepare(
        'INSERT INTO categories (name, parent_id, full_name, kind, color) VALUES (?, NULL, ?, ?, ?)',
      )
      .run(cleaned, cleaned, inferredKind, color);
    return { id: Number(info.lastInsertRowid), created: true };
  }

  const parentName = parts[0];
  const parent = ensureCategoryByFullName(db, parentName, inferredKind);
  const parentRow = db
    .prepare('SELECT color, kind FROM categories WHERE id = ?')
    .get(parent.id) as { color: string; kind: string };

  const childName = parts.slice(1).join(':');
  const fullNormalized = `${parentName}:${childName}`;
  const existingNorm = db
    .prepare('SELECT id FROM categories WHERE full_name = ?')
    .get(fullNormalized) as { id: number } | undefined;
  if (existingNorm) {
    return { id: existingNorm.id, created: false };
  }

  const info = db
    .prepare(
      'INSERT INTO categories (name, parent_id, full_name, kind, color) VALUES (?, ?, ?, ?, ?)',
    )
    .run(childName, parent.id, fullNormalized, parentRow.kind || inferredKind, parentRow.color);
  return { id: Number(info.lastInsertRowid), created: true };
}

export function inferCategoryKind(
  fullName: string,
  hintKind?: 'expense' | 'income' | 'transfer' | 'uncategorized',
): 'expense' | 'income' | 'transfer' | 'uncategorized' {
  if (hintKind) return hintKind;
  const lower = fullName.toLowerCase();
  if (lower === 'uncategorized') return 'uncategorized';
  if (
    lower === 'transfer' ||
    lower.startsWith('transfer:') ||
    lower === 'credit card payment' ||
    lower.includes('credit card payment')
  ) {
    return 'transfer';
  }
  if (
    lower.includes('income') ||
    lower.includes('paycheck') ||
    lower.includes('salary') ||
    lower.includes('interest earned') ||
    lower.includes('dividend') ||
    lower.includes('bonus')
  ) {
    return 'income';
  }
  return 'expense';
}
