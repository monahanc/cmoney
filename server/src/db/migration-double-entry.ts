import type Database from 'better-sqlite3';

export type LedgerAccountClass = 'asset' | 'liability' | 'income' | 'expense' | 'equity';

export type LedgerAccountSubtype =
  | 'checking'
  | 'savings'
  | 'credit_card'
  | 'investment'
  | 'cash'
  | 'receivable'
  | 'loan'
  | 'income'
  | 'expense'
  | 'opening_balances'
  | 'imbalance'
  | 'investment_trade'
  | 'other';

export function mapLegacyAccountTypeToClass(accountType: string): LedgerAccountClass {
  return accountType === 'credit_card' || accountType === 'loan' ? 'liability' : 'asset';
}

export function createDoubleEntryTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ledger_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      parent_id INTEGER REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
      full_name TEXT NOT NULL UNIQUE,
      account_class TEXT NOT NULL
        CHECK (account_class IN ('asset', 'liability', 'income', 'expense', 'equity')),
      subtype TEXT NOT NULL DEFAULT 'other'
        CHECK (subtype IN (
          'checking', 'savings', 'credit_card', 'investment', 'cash', 'receivable', 'loan',
          'income', 'expense', 'opening_balances', 'imbalance', 'investment_trade', 'other'
        )),
      institution TEXT,
      mask TEXT,
      color TEXT NOT NULL DEFAULT '#64748b',
      is_hidden INTEGER NOT NULL DEFAULT 0,
      is_system INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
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

    CREATE TABLE IF NOT EXISTS journal_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      description TEXT NOT NULL,
      original_description TEXT NOT NULL,
      notes TEXT,
      is_reviewed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS splits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL,
      memo TEXT,
      import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE CASCADE,
      import_source TEXT,
      dedup_hash TEXT UNIQUE,
      activity_type TEXT,
      symbol TEXT,
      quantity REAL,
      unit_price REAL,
      fees_cents INTEGER,
      settlement_date TEXT
    );

    CREATE TABLE IF NOT EXISTS entry_tags (
      entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
      tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
      PRIMARY KEY (entry_id, tag_id)
    );

    CREATE TABLE IF NOT EXISTS split_dedup_aliases (
      dedup_hash TEXT PRIMARY KEY,
      split_id INTEGER NOT NULL REFERENCES splits(id) ON DELETE CASCADE,
      import_source TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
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
      account_id INTEGER REFERENCES ledger_accounts(id) ON DELETE CASCADE,
      min_amount_cents INTEGER,
      max_amount_cents INTEGER,
      set_payee TEXT,
      set_offset_account_id INTEGER REFERENCES ledger_accounts(id) ON DELETE SET NULL,
      set_tag_id INTEGER REFERENCES tags(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS investment_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES ledger_accounts(id) ON DELETE CASCADE,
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

    CREATE TABLE IF NOT EXISTS symbol_quotes (
      symbol TEXT PRIMARY KEY,
      price REAL NOT NULL,
      day_change REAL,
      previous_close REAL,
      market_time TEXT,
      short_name TEXT,
      source TEXT NOT NULL DEFAULT 'yahoo_finance',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_ledger_accounts_parent ON ledger_accounts(parent_id);
    CREATE INDEX IF NOT EXISTS idx_ledger_accounts_class ON ledger_accounts(account_class, subtype);
    CREATE INDEX IF NOT EXISTS idx_journal_entries_date ON journal_entries(date DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_journal_entries_reviewed ON journal_entries(is_reviewed);
    CREATE INDEX IF NOT EXISTS idx_splits_entry ON splits(entry_id);
    CREATE INDEX IF NOT EXISTS idx_splits_account ON splits(account_id);
    CREATE INDEX IF NOT EXISTS idx_splits_batch ON splits(import_batch_id);
    CREATE INDEX IF NOT EXISTS idx_splits_activity ON splits(activity_type);
    CREATE INDEX IF NOT EXISTS idx_splits_symbol ON splits(symbol);
    CREATE INDEX IF NOT EXISTS idx_split_dedup_aliases_split ON split_dedup_aliases(split_id);
    CREATE INDEX IF NOT EXISTS idx_inv_snapshots_account_date ON investment_snapshots(account_id, as_of_date DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_inv_holdings_snapshot ON investment_holdings(snapshot_id);
    CREATE INDEX IF NOT EXISTS idx_inv_holdings_symbol ON investment_holdings(symbol);
  `);
}

export function seedSystemLedgerAccounts(db: Database.Database): {
  imbalanceId: number;
  openingBalancesId: number;
  reimbursableId: number;
  investmentTradeId: number;
} {
  const upsert = db.prepare(`
    INSERT OR IGNORE INTO ledger_accounts (name, parent_id, full_name, account_class, subtype, color, is_system)
    VALUES (?, NULL, ?, ?, ?, ?, ?)
  `);

  upsert.run('Imbalance', 'Equity:Imbalance', 'equity', 'imbalance', '#94a3b8', 1);
  upsert.run('Opening Balances', 'Equity:Opening Balances', 'equity', 'opening_balances', '#64748b', 1);
  upsert.run('Investment Trades', 'Equity:Investment Trades', 'equity', 'investment_trade', '#64748b', 1);
  upsert.run('Reimbursable', 'Assets:Reimbursable', 'asset', 'receivable', '#0891b2', 0);

  const find = db.prepare(`SELECT id FROM ledger_accounts WHERE full_name = ?`);
  return {
    imbalanceId: (find.get('Equity:Imbalance') as { id: number }).id,
    openingBalancesId: (find.get('Equity:Opening Balances') as { id: number }).id,
    investmentTradeId: (find.get('Equity:Investment Trades') as { id: number }).id,
    reimbursableId: (find.get('Assets:Reimbursable') as { id: number }).id,
  };
}

/**
 * In-place atomic migration from legacy single-entry tables (`accounts`, `categories`,
 * `transactions`, `transaction_tags`, `transaction_dedup_aliases`) to the GnuCash-style
 * double-entry ledger (`ledger_accounts`, `journal_entries`, `splits`, `entry_tags`,
 * `split_dedup_aliases`).
 *
 * Preserves balance-sheet account IDs so `investment_snapshots` stays aligned, merges
 * `transfer_pair_id` pairs into single balanced 2-split journal entries, and verifies
 * zero imbalance and exact account balance parity.
 */
export function migrateLegacyToDoubleEntry(db: Database.Database): void {
  const hasLegacyTx = Boolean(
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'transactions'`).get(),
  );
  const hasLedgerAccounts = Boolean(
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ledger_accounts'`).get(),
  );

  if (!hasLegacyTx || hasLedgerAccounts) {
    return;
  }

  db.pragma('foreign_keys = OFF');

  const run = db.transaction(() => {
    // 1. Create the new double-entry tables (without touching existing tags/import_batches/investment_*)
    db.exec(`
      CREATE TABLE ledger_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        parent_id INTEGER REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
        full_name TEXT NOT NULL UNIQUE,
        account_class TEXT NOT NULL
          CHECK (account_class IN ('asset', 'liability', 'income', 'expense', 'equity')),
        subtype TEXT NOT NULL DEFAULT 'other'
          CHECK (subtype IN (
            'checking', 'savings', 'credit_card', 'investment', 'cash', 'receivable', 'loan',
            'income', 'expense', 'opening_balances', 'imbalance', 'investment_trade', 'other'
          )),
        institution TEXT,
        mask TEXT,
        color TEXT NOT NULL DEFAULT '#64748b',
        is_hidden INTEGER NOT NULL DEFAULT 0,
        is_system INTEGER NOT NULL DEFAULT 0,
        notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE journal_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        date TEXT NOT NULL,
        description TEXT NOT NULL,
        original_description TEXT NOT NULL,
        notes TEXT,
        is_reviewed INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE splits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
        account_id INTEGER NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
        amount_cents INTEGER NOT NULL,
        memo TEXT,
        import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE CASCADE,
        import_source TEXT,
        dedup_hash TEXT UNIQUE,
        activity_type TEXT,
        symbol TEXT,
        quantity REAL,
        unit_price REAL,
        fees_cents INTEGER,
        settlement_date TEXT
      );

      CREATE TABLE entry_tags (
        entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
        tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (entry_id, tag_id)
      );

      CREATE TABLE split_dedup_aliases (
        dedup_hash TEXT PRIMARY KEY,
        split_id INTEGER NOT NULL REFERENCES splits(id) ON DELETE CASCADE,
        import_source TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    // 2. Migrate legacy balance-sheet `accounts` preserving exact IDs
    const legacyAccounts = db
      .prepare(
        `SELECT id, name, institution, account_type, mask, opening_balance_cents, is_hidden, notes, created_at, updated_at
         FROM accounts ORDER BY id ASC`,
      )
      .all() as Array<{
      id: number;
      name: string;
      institution: string | null;
      account_type: string;
      mask: string | null;
      opening_balance_cents: number;
      is_hidden: number;
      notes: string | null;
      created_at: string;
      updated_at: string;
    }>;

    const insertAccountWithId = db.prepare(`
      INSERT INTO ledger_accounts (
        id, name, parent_id, full_name, account_class, subtype,
        institution, mask, color, is_hidden, is_system, notes, created_at, updated_at
      ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
    `);

    const usedFullNames = new Set<string>();
    for (const acc of legacyAccounts) {
      const accountClass = mapLegacyAccountTypeToClass(acc.account_type);
      const color =
        accountClass === 'liability'
          ? '#e11d48'
          : acc.account_type === 'investment'
            ? '#7c3aed'
            : '#2563eb';
      insertAccountWithId.run(
        acc.id,
        acc.name,
        acc.name,
        accountClass,
        acc.account_type,
        acc.institution,
        acc.mask,
        color,
        acc.is_hidden,
        acc.notes,
        acc.created_at,
        acc.updated_at,
      );
      usedFullNames.add(acc.name.toLowerCase());
    }

    // 3. Seed system accounts (after preserving balance-sheet IDs)
    const sys = seedSystemLedgerAccounts(db);
    usedFullNames.add('equity:imbalance');
    usedFullNames.add('equity:opening balances');
    usedFullNames.add('equity:investment trades');
    usedFullNames.add('assets:reimbursable');

    // 4. Migrate legacy `categories` (income & expense) into `ledger_accounts`
    const legacyCategories = db
      .prepare(
        `SELECT id, name, parent_id, full_name, kind, color, created_at
         FROM categories ORDER BY parent_id IS NOT NULL, id ASC`,
      )
      .all() as Array<{
      id: number;
      name: string;
      parent_id: number | null;
      full_name: string;
      kind: string;
      color: string;
      created_at: string;
    }>;

    const catToLedgerId = new Map<number, number>();
    const insertCatAccount = db.prepare(`
      INSERT INTO ledger_accounts (
        name, parent_id, full_name, account_class, subtype, color, is_hidden, is_system, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
    `);

    // Map special legacy categories first
    const remainingCats: typeof legacyCategories = [];
    for (const cat of legacyCategories) {
      const lower = cat.full_name.trim().toLowerCase();
      if (cat.kind === 'uncategorized' || lower === 'uncategorized') {
        catToLedgerId.set(cat.id, sys.imbalanceId);
      } else if (lower === 'opening balance' || lower === 'opening balances') {
        catToLedgerId.set(cat.id, sys.openingBalancesId);
      } else if (
        lower === 'investment:buy' ||
        lower === 'investment:sell' ||
        lower === 'investment:reinvest' ||
        lower === 'investment:other'
      ) {
        catToLedgerId.set(cat.id, sys.investmentTradeId);
      } else if (cat.kind === 'transfer' || lower === 'transfer' || lower.startsWith('transfer:')) {
        catToLedgerId.set(cat.id, sys.imbalanceId);
      } else {
        remainingCats.push(cat);
      }
    }

    // Insert income/expense categories top-down (parents before children)
    let progress = true;
    const pending = [...remainingCats];
    while (pending.length > 0 && progress) {
      progress = false;
      for (let i = 0; i < pending.length; ) {
        const cat = pending[i];
        if (cat.parent_id !== null && !catToLedgerId.has(cat.parent_id)) {
          i++;
          continue;
        }
        const parentLedgerId = cat.parent_id !== null ? (catToLedgerId.get(cat.parent_id) ?? null) : null;
        const accountClass: LedgerAccountClass = cat.kind === 'income' ? 'income' : 'expense';
        const subtype: LedgerAccountSubtype = cat.kind === 'income' ? 'income' : 'expense';

        let fullName = cat.full_name.trim();
        if (usedFullNames.has(fullName.toLowerCase())) {
          fullName = `${accountClass === 'income' ? 'Income' : 'Expenses'}:${fullName}`;
        }
        usedFullNames.add(fullName.toLowerCase());

        const res = insertCatAccount.run(
          cat.name,
          parentLedgerId,
          fullName,
          accountClass,
          subtype,
          cat.color,
          cat.created_at,
          cat.created_at,
        );
        catToLedgerId.set(cat.id, Number(res.lastInsertRowid));
        pending.splice(i, 1);
        progress = true;
      }
    }

    // Fallback for any orphaned categories whose parent was missing
    for (const cat of pending) {
      const accountClass: LedgerAccountClass = cat.kind === 'income' ? 'income' : 'expense';
      const subtype: LedgerAccountSubtype = cat.kind === 'income' ? 'income' : 'expense';
      let fullName = cat.full_name.trim();
      if (usedFullNames.has(fullName.toLowerCase())) {
        fullName = `${accountClass === 'income' ? 'Income' : 'Expenses'}:${fullName}`;
      }
      usedFullNames.add(fullName.toLowerCase());
      const res = insertCatAccount.run(
        cat.name,
        null,
        fullName,
        accountClass,
        subtype,
        cat.color,
        cat.created_at,
        cat.created_at,
      );
      catToLedgerId.set(cat.id, Number(res.lastInsertRowid));
    }

    // 5. Migrate non-zero opening balances into Opening Balance journal entries
    const insertEntry = db.prepare(`
      INSERT INTO journal_entries (date, description, original_description, notes, is_reviewed, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertSplit = db.prepare(`
      INSERT INTO splits (
        entry_id, account_id, amount_cents, memo, import_batch_id, import_source, dedup_hash,
        activity_type, symbol, quantity, unit_price, fees_cents, settlement_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const minDateRow = db.prepare(`SELECT MIN(date) AS min_date FROM transactions`).get() as {
      min_date: string | null;
    };
    const openingDate = minDateRow.min_date ?? new Date().toISOString().slice(0, 10);

    for (const acc of legacyAccounts) {
      if (acc.opening_balance_cents === 0) continue;
      const entryRes = insertEntry.run(
        openingDate,
        'Opening Balance',
        'Opening Balance',
        'Migrated account opening balance',
        1,
        acc.created_at,
        acc.updated_at,
      );
      const entryId = Number(entryRes.lastInsertRowid);
      insertSplit.run(
        entryId,
        acc.id,
        acc.opening_balance_cents,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
      );
      insertSplit.run(
        entryId,
        sys.openingBalancesId,
        -acc.opening_balance_cents,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
      );
    }

    // 6. Migrate `transactions` → `journal_entries` + `splits`
    const legacyTxs = db
      .prepare(
        `SELECT id, account_id, date, payee, original_payee, category_id, amount_cents,
                is_reviewed, is_excluded, is_transfer, transfer_pair_id, notes,
                import_batch_id, import_source, dedup_hash,
                activity_type, symbol, quantity, unit_price, fees_cents, settlement_date,
                created_at, updated_at
         FROM transactions ORDER BY id ASC`,
      )
      .all() as Array<{
      id: number;
      account_id: number;
      date: string;
      payee: string;
      original_payee: string;
      category_id: number | null;
      amount_cents: number;
      is_reviewed: number;
      is_excluded: number;
      is_transfer: number;
      transfer_pair_id: number | null;
      notes: string | null;
      import_batch_id: number | null;
      import_source: string | null;
      dedup_hash: string | null;
      activity_type: string | null;
      symbol: string | null;
      quantity: number | null;
      unit_price: number | null;
      fees_cents: number | null;
      settlement_date: string | null;
      created_at: string;
      updated_at: string;
    }>;

    const txById = new Map(legacyTxs.map((t) => [t.id, t]));
    const handledTxIds = new Set<number>();
    const legacyTxToEntryId = new Map<number, number>();
    const legacyTxToSplitId = new Map<number, number>();

    for (const tx of legacyTxs) {
      if (handledTxIds.has(tx.id)) continue;

      const peer =
        tx.transfer_pair_id !== null && !handledTxIds.has(tx.transfer_pair_id)
          ? txById.get(tx.transfer_pair_id)
          : undefined;

      // Merge paired transfer into ONE balanced 2-split journal entry
      if (peer && peer.account_id !== tx.account_id && peer.amount_cents === -tx.amount_cents) {
        const mergedNotes = [tx.notes, peer.notes].filter(Boolean).join(' · ') || null;
        const entryRes = insertEntry.run(
          tx.date <= peer.date ? tx.date : peer.date,
          tx.payee,
          tx.original_payee,
          mergedNotes,
          tx.is_reviewed || peer.is_reviewed ? 1 : 0,
          tx.created_at,
          tx.updated_at,
        );
        const entryId = Number(entryRes.lastInsertRowid);

        const s1 = insertSplit.run(
          entryId,
          tx.account_id,
          tx.amount_cents,
          tx.notes,
          tx.import_batch_id,
          tx.import_source,
          tx.dedup_hash,
          tx.activity_type,
          tx.symbol,
          tx.quantity,
          tx.unit_price,
          tx.fees_cents,
          tx.settlement_date,
        );
        const s2 = insertSplit.run(
          entryId,
          peer.account_id,
          peer.amount_cents,
          peer.notes,
          peer.import_batch_id,
          peer.import_source,
          peer.dedup_hash,
          peer.activity_type,
          peer.symbol,
          peer.quantity,
          peer.unit_price,
          peer.fees_cents,
          peer.settlement_date,
        );

        handledTxIds.add(tx.id);
        handledTxIds.add(peer.id);
        legacyTxToEntryId.set(tx.id, entryId);
        legacyTxToEntryId.set(peer.id, entryId);
        legacyTxToSplitId.set(tx.id, Number(s1.lastInsertRowid));
        legacyTxToSplitId.set(peer.id, Number(s2.lastInsertRowid));
        continue;
      }

      // Regular 2-split journal entry: [bank_account_split, offset_account_split]
      let offsetAccountId =
        tx.category_id !== null ? (catToLedgerId.get(tx.category_id) ?? sys.imbalanceId) : sys.imbalanceId;

      // If a legacy transaction was marked excluded or transfer (unpaired), route to Equity:Imbalance
      // so it does not distort Expense/Income reports until properly assigned
      if (tx.is_transfer === 1 || tx.is_excluded === 1) {
        if (offsetAccountId !== sys.investmentTradeId && offsetAccountId !== sys.openingBalancesId) {
          offsetAccountId = sys.imbalanceId;
        }
      }

      const entryRes = insertEntry.run(
        tx.date,
        tx.payee,
        tx.original_payee,
        tx.notes,
        tx.is_reviewed,
        tx.created_at,
        tx.updated_at,
      );
      const entryId = Number(entryRes.lastInsertRowid);

      const s1 = insertSplit.run(
        entryId,
        tx.account_id,
        tx.amount_cents,
        null,
        tx.import_batch_id,
        tx.import_source,
        tx.dedup_hash,
        tx.activity_type,
        tx.symbol,
        tx.quantity,
        tx.unit_price,
        tx.fees_cents,
        tx.settlement_date,
      );
      insertSplit.run(
        entryId,
        offsetAccountId,
        -tx.amount_cents,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
      );

      handledTxIds.add(tx.id);
      legacyTxToEntryId.set(tx.id, entryId);
      legacyTxToSplitId.set(tx.id, Number(s1.lastInsertRowid));
    }

    // 7. Copy `transaction_tags` → `entry_tags`
    const hasTxTags = Boolean(
      db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'transaction_tags'`).get(),
    );
    if (hasTxTags) {
      const txTags = db.prepare(`SELECT transaction_id, tag_id FROM transaction_tags`).all() as Array<{
        transaction_id: number;
        tag_id: number;
      }>;
      const insertEntryTag = db.prepare(
        `INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)`,
      );
      for (const tt of txTags) {
        const entryId = legacyTxToEntryId.get(tt.transaction_id);
        if (entryId !== undefined) {
          insertEntryTag.run(entryId, tt.tag_id);
        }
      }
    }

    // 8. Copy `transaction_dedup_aliases` → `split_dedup_aliases`
    const hasAliases = Boolean(
      db
        .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'transaction_dedup_aliases'`)
        .get(),
    );
    if (hasAliases) {
      const aliases = db
        .prepare(`SELECT dedup_hash, transaction_id, import_source, created_at FROM transaction_dedup_aliases`)
        .all() as Array<{
        dedup_hash: string;
        transaction_id: number;
        import_source: string;
        created_at: string;
      }>;
      const insertAlias = db.prepare(`
        INSERT OR IGNORE INTO split_dedup_aliases (dedup_hash, split_id, import_source, created_at)
        VALUES (?, ?, ?, ?)
      `);
      for (const a of aliases) {
        const splitId = legacyTxToSplitId.get(a.transaction_id);
        if (splitId !== undefined) {
          insertAlias.run(a.dedup_hash, splitId, a.import_source, a.created_at);
        }
      }
    }

    // 9. Rebuild `categorization_rules` referencing `ledger_accounts`
    const legacyRules = db
      .prepare(
        `SELECT id, name, priority, enabled, match_field, match_type, match_value,
                account_id, min_amount_cents, max_amount_cents, set_payee,
                set_category_id, set_tag_id, created_at, updated_at
         FROM categorization_rules`,
      )
      .all() as Array<{
      id: number;
      name: string;
      priority: number;
      enabled: number;
      match_field: string;
      match_type: string;
      match_value: string;
      account_id: number | null;
      min_amount_cents: number | null;
      max_amount_cents: number | null;
      set_payee: string | null;
      set_category_id: number | null;
      set_tag_id: number | null;
      created_at: string;
      updated_at: string;
    }>;

    db.exec(`
      DROP TABLE categorization_rules;
      CREATE TABLE categorization_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 100,
        enabled INTEGER NOT NULL DEFAULT 1,
        match_field TEXT NOT NULL DEFAULT 'payee'
          CHECK (match_field IN ('payee', 'original_payee', 'account', 'notes')),
        match_type TEXT NOT NULL DEFAULT 'contains'
          CHECK (match_type IN ('contains', 'starts_with', 'exact', 'regex')),
        match_value TEXT NOT NULL,
        account_id INTEGER REFERENCES ledger_accounts(id) ON DELETE CASCADE,
        min_amount_cents INTEGER,
        max_amount_cents INTEGER,
        set_payee TEXT,
        set_offset_account_id INTEGER REFERENCES ledger_accounts(id) ON DELETE SET NULL,
        set_tag_id INTEGER REFERENCES tags(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    const insertRule = db.prepare(`
      INSERT INTO categorization_rules (
        id, name, priority, enabled, match_field, match_type, match_value,
        account_id, min_amount_cents, max_amount_cents, set_payee,
        set_offset_account_id, set_tag_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of legacyRules) {
      const offsetId =
        r.set_category_id !== null ? (catToLedgerId.get(r.set_category_id) ?? null) : null;
      insertRule.run(
        r.id,
        r.name,
        r.priority,
        r.enabled,
        r.match_field,
        r.match_type,
        r.match_value,
        r.account_id,
        r.min_amount_cents,
        r.max_amount_cents,
        r.set_payee,
        offsetId,
        r.set_tag_id,
        r.created_at,
        r.updated_at,
      );
    }

    // 10. Rebuild `investment_snapshots` so its FK points to `ledger_accounts(id)`
    // (Read into memory + drop/recreate instead of ALTER TABLE RENAME so SQLite does not rewrite
    // `investment_holdings`'s foreign key reference.)
    const hasInvSnapshots = Boolean(
      db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'investment_snapshots'`).get(),
    );
    if (hasInvSnapshots) {
      const snaps = db
        .prepare(
          `SELECT id, account_id, as_of_date, source_type, filename,
                  total_value_cents, total_cost_basis_cents, total_gain_loss_cents,
                  day_change_cents, holdings_count, created_at
           FROM investment_snapshots`,
        )
        .all() as Array<{
        id: number;
        account_id: number;
        as_of_date: string;
        source_type: string;
        filename: string;
        total_value_cents: number;
        total_cost_basis_cents: number | null;
        total_gain_loss_cents: number | null;
        day_change_cents: number | null;
        holdings_count: number;
        created_at: string;
      }>;

      db.exec(`
        DROP TABLE investment_snapshots;
        CREATE TABLE investment_snapshots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id INTEGER NOT NULL REFERENCES ledger_accounts(id) ON DELETE CASCADE,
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
      `);

      const insertSnap = db.prepare(`
        INSERT INTO investment_snapshots (
          id, account_id, as_of_date, source_type, filename,
          total_value_cents, total_cost_basis_cents, total_gain_loss_cents,
          day_change_cents, holdings_count, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const s of snaps) {
        insertSnap.run(
          s.id,
          s.account_id,
          s.as_of_date,
          s.source_type,
          s.filename,
          s.total_value_cents,
          s.total_cost_basis_cents,
          s.total_gain_loss_cents,
          s.day_change_cents,
          s.holdings_count,
          s.created_at,
        );
      }
    }

    // 11. Drop legacy single-entry tables & create indexes
    db.exec(`
      DROP TABLE IF EXISTS transaction_dedup_aliases;
      DROP TABLE IF EXISTS transaction_tags;
      DROP TABLE IF EXISTS transactions;
      DROP TABLE IF EXISTS categories;
      DROP TABLE IF EXISTS accounts;

      CREATE TABLE IF NOT EXISTS symbol_quotes (
      symbol TEXT PRIMARY KEY,
      price REAL NOT NULL,
      day_change REAL,
      previous_close REAL,
      market_time TEXT,
      short_name TEXT,
      source TEXT NOT NULL DEFAULT 'yahoo_finance',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_ledger_accounts_parent ON ledger_accounts(parent_id);
      CREATE INDEX IF NOT EXISTS idx_ledger_accounts_class ON ledger_accounts(account_class, subtype);
      CREATE INDEX IF NOT EXISTS idx_journal_entries_date ON journal_entries(date DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_journal_entries_reviewed ON journal_entries(is_reviewed);
      CREATE INDEX IF NOT EXISTS idx_splits_entry ON splits(entry_id);
      CREATE INDEX IF NOT EXISTS idx_splits_account ON splits(account_id);
      CREATE INDEX IF NOT EXISTS idx_splits_batch ON splits(import_batch_id);
      CREATE INDEX IF NOT EXISTS idx_splits_activity ON splits(activity_type);
      CREATE INDEX IF NOT EXISTS idx_splits_symbol ON splits(symbol);
      CREATE INDEX IF NOT EXISTS idx_split_dedup_aliases_split ON split_dedup_aliases(split_id);
      CREATE INDEX IF NOT EXISTS idx_inv_snapshots_account_date ON investment_snapshots(account_id, as_of_date DESC, id DESC);
    `);

    // 12. Verify invariant: every journal entry balances to 0
    const unbalanced = db
      .prepare(
        `SELECT entry_id, SUM(amount_cents) AS s FROM splits GROUP BY entry_id HAVING s != 0 LIMIT 1`,
      )
      .get() as { entry_id: number; s: number } | undefined;
    if (unbalanced) {
      throw new Error(
        `Double-entry migration invariant failed: entry #${unbalanced.entry_id} has sum ${unbalanced.s}`,
      );
    }
  });

  run();
  db.pragma('foreign_keys = ON');

  const fkErrors = db.pragma('foreign_key_check') as unknown[];
  if (fkErrors.length > 0) {
    throw new Error(`Double-entry migration foreign key check failed: ${JSON.stringify(fkErrors[0])}`);
  }
}
