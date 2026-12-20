import type {
  AssetAllocationItem,
  AssetClass,
  ConsolidatedPositionDto,
  HoldingLotType,
  HoldingsImportPreview,
  HoldingsImportResult,
  InvestmentAccountSummaryDto,
  InvestmentActivityType,
  InvestmentHoldingDto,
  InvestmentSnapshotDto,
  InvestmentsOverviewDto,
  PortfolioHistoryPoint,
  TaxSummaryDividendItem,
  TaxSummarySaleItem,
  TaxYearSummaryDto,
} from '../../../shared/types.js';
import type { DbInstance } from '../db/database.js';
import {
  detectHoldingsImporter,
  getHoldingsImporter,
} from '../importers/holdings/registry.js';
import { inferAssetClass, type HoldingsImporter, type ParsedAccountSnapshot } from '../importers/holdings/types.js';
import { isXlsxBuffer, xlsxToCsv } from '../importers/xlsx.js';

function normalizeHoldingsContent(
  content: string,
  filename: string,
  encoding?: 'utf8' | 'base64',
): string {
  if (encoding === 'base64') {
    const buf = Buffer.from(content, 'base64');
    if (isXlsxBuffer(buf) || filename.toLowerCase().endsWith('.xlsx')) {
      return xlsxToCsv(buf);
    }
    return buf.toString('utf8');
  }
  return content;
}

const ASSET_CLASS_META: Record<AssetClass, { label: string; color: string }> = {
  equity: { label: 'Individual Equities', color: '#2563eb' },
  etf: { label: 'ETFs & Index Funds', color: '#0d9488' },
  mutual_fund: { label: 'Mutual Funds & 401(k)', color: '#7c3aed' },
  cash: { label: 'Cash & Money Market', color: '#059669' },
  fixed_income: { label: 'Fixed Income & Bonds', color: '#d97706' },
  crypto: { label: 'Crypto', color: '#ea580c' },
  other: { label: 'Other', color: '#64748b' },
};

function resolveHoldingsImporter(
  content: string,
  importerId?: string,
  filename?: string,
): HoldingsImporter {
  if (importerId) {
    const found = getHoldingsImporter(importerId);
    if (!found) {
      throw new Error(`Unknown holdings importer "${importerId}".`);
    }
    return found;
  }
  const detected = detectHoldingsImporter(content, filename);
  if (!detected) {
    throw new Error(
      'Could not automatically detect the brokerage holdings format. Please select an importer explicitly.',
    );
  }
  return detected;
}

function summarizeSnapshotTotals(account: ParsedAccountSnapshot) {
  let totalValueCents = 0;
  let totalCostBasisCents = 0;
  let hasCostBasis = false;
  let totalGainLossCents = 0;
  let hasGainLoss = false;
  let dayChangeCents = 0;
  let hasDayChange = false;

  for (const h of account.holdings) {
    totalValueCents += h.marketValueCents;
    if (h.costBasisCents !== null) {
      totalCostBasisCents += h.costBasisCents;
      hasCostBasis = true;
    }
    if (h.gainLossCents !== null) {
      totalGainLossCents += h.gainLossCents;
      hasGainLoss = true;
    }
    if (h.dayChangeCents !== null) {
      dayChangeCents += h.dayChangeCents;
      hasDayChange = true;
    }
  }

  return {
    totalValueCents,
    totalCostBasisCents: hasCostBasis ? totalCostBasisCents : null,
    totalGainLossCents: hasGainLoss ? totalGainLossCents : null,
    dayChangeCents: hasDayChange ? dayChangeCents : null,
  };
}

export function previewHoldingsImport(
  db: DbInstance,
  input: {
    content: string;
    filename: string;
    importerId?: string;
    asOfDate?: string;
    encoding?: 'utf8' | 'base64';
  },
): HoldingsImportPreview {
  const normalizedContent = normalizeHoldingsContent(input.content, input.filename, input.encoding);
  const importer = resolveHoldingsImporter(normalizedContent, input.importerId, input.filename);
  const parsed = importer.parse(normalizedContent, input.filename);

  const findAccount = db.prepare('SELECT id FROM ledger_accounts WHERE name = ?');
  const findSnapshot = db.prepare(
    'SELECT id FROM investment_snapshots WHERE account_id = ? AND as_of_date = ? AND source_type = ?',
  );

  let totalValueCents = 0;
  let totalHoldings = 0;

  const accounts = parsed.accounts.map((acc) => {
    const effectiveDate = input.asOfDate || acc.asOfDate;
    const totals = summarizeSnapshotTotals(acc);
    totalValueCents += totals.totalValueCents;
    totalHoldings += acc.holdings.length;

    const existingAcc = findAccount.get(acc.accountName) as { id: number } | undefined;
    const replacesExistingSnapshot = Boolean(
      existingAcc && findSnapshot.get(existingAcc.id, effectiveDate, importer.info.id),
    );

    return {
      accountName: acc.accountName,
      institution: acc.institution,
      mask: acc.mask,
      asOfDate: effectiveDate,
      holdingsCount: acc.holdings.length,
      totalValueCents: totals.totalValueCents,
      totalCostBasisCents: totals.totalCostBasisCents,
      totalGainLossCents: totals.totalGainLossCents,
      replacesExistingSnapshot,
      sampleHoldings: acc.holdings.slice(0, 20).map((h) => ({
        symbol: h.symbol,
        description: h.description,
        assetClass: h.assetClass,
        quantity: h.quantity,
        marketValueCents: h.marketValueCents,
        costBasisCents: h.costBasisCents,
        gainLossCents: h.gainLossCents,
        lotType: h.lotType,
      })),
    };
  });

  return {
    importerId: importer.info.id,
    importerLabel: importer.info.label,
    accounts,
    totalValueCents,
    totalHoldings,
    warnings: parsed.warnings.slice(0, 25),
  };
}

export function commitHoldingsImport(
  db: DbInstance,
  input: {
    content: string;
    filename: string;
    importerId?: string;
    asOfDate?: string;
    encoding?: 'utf8' | 'base64';
  },
): HoldingsImportResult {
  const normalizedContent = normalizeHoldingsContent(input.content, input.filename, input.encoding);
  const importer = resolveHoldingsImporter(normalizedContent, input.importerId, input.filename);
  const parsed = importer.parse(normalizedContent, input.filename);

  const findAccount = db.prepare('SELECT id FROM ledger_accounts WHERE name = ?');
  const insertAccount = db.prepare(`
    INSERT INTO ledger_accounts (name, parent_id, full_name, account_class, subtype, institution, mask, color)
    VALUES (?, NULL, ?, 'asset', 'investment', ?, ?, '#7c3aed')
  `);
  const deleteSameDaySnapshot = db.prepare(`
    DELETE FROM investment_snapshots
    WHERE account_id = ? AND as_of_date = ? AND source_type = ?
  `);
  const insertSnapshot = db.prepare(`
    INSERT INTO investment_snapshots (
      account_id, as_of_date, source_type, filename,
      total_value_cents, total_cost_basis_cents, total_gain_loss_cents,
      day_change_cents, holdings_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertHolding = db.prepare(`
    INSERT INTO investment_holdings (
      snapshot_id, symbol, description, asset_class,
      quantity, unit_price, market_value_cents,
      cost_basis_cents, gain_loss_cents, day_change_cents,
      lot_type, acquired_date, grant_number,
      granted_qty, vested_qty, unvested_qty
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let accountsCreated = 0;
  let snapshotsReplaced = 0;
  let totalHoldingsImported = 0;
  let totalValueCents = 0;
  const createdSnapshotIds: number[] = [];

  const run = db.transaction(() => {
    for (const acc of parsed.accounts) {
      const effectiveDate = input.asOfDate || acc.asOfDate;
      let accountRow = findAccount.get(acc.accountName) as { id: number } | undefined;
      if (!accountRow) {
        const info = insertAccount.run(acc.accountName, acc.accountName, acc.institution, acc.mask);
        accountRow = { id: Number(info.lastInsertRowid) };
        accountsCreated++;
      }

      const deleted = deleteSameDaySnapshot.run(accountRow.id, effectiveDate, importer.info.id);
      if (deleted.changes > 0) snapshotsReplaced++;

      const totals = summarizeSnapshotTotals(acc);
      totalValueCents += totals.totalValueCents;

      const snapInfo = insertSnapshot.run(
        accountRow.id,
        effectiveDate,
        importer.info.id,
        input.filename,
        totals.totalValueCents,
        totals.totalCostBasisCents,
        totals.totalGainLossCents,
        totals.dayChangeCents,
        acc.holdings.length,
      );
      const snapshotId = Number(snapInfo.lastInsertRowid);
      createdSnapshotIds.push(snapshotId);

      for (const h of acc.holdings) {
        insertHolding.run(
          snapshotId,
          h.symbol,
          h.description,
          h.assetClass,
          h.quantity,
          h.unitPrice,
          h.marketValueCents,
          h.costBasisCents,
          h.gainLossCents,
          h.dayChangeCents,
          h.lotType,
          h.acquiredDate,
          h.grantNumber,
          h.grantedQty,
          h.vestedQty,
          h.unvestedQty,
        );
        totalHoldingsImported++;
      }
    }
  });

  run();

  const snapshots = listInvestmentSnapshots(db).filter((s) => createdSnapshotIds.includes(s.id));

  return {
    importerId: importer.info.id,
    snapshots,
    accountsCreated,
    snapshotsReplaced,
    totalHoldingsImported,
    totalValueCents,
    warnings: parsed.warnings.slice(0, 25),
  };
}

export function listInvestmentSnapshots(db: DbInstance): InvestmentSnapshotDto[] {
  const rows = db
    .prepare(
      `SELECT
         s.id,
         s.account_id,
         a.name AS account_name,
         a.institution,
         s.as_of_date,
         s.source_type,
         s.filename,
         s.total_value_cents,
         s.total_cost_basis_cents,
         s.total_gain_loss_cents,
         s.day_change_cents,
         s.holdings_count,
         s.created_at
       FROM investment_snapshots s
       JOIN ledger_accounts a ON a.id = s.account_id
       ORDER BY s.as_of_date DESC, s.id DESC
       LIMIT 100`,
    )
    .all() as Array<{
    id: number;
    account_id: number;
    account_name: string;
    institution: string | null;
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

  return rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    accountName: r.account_name,
    institution: r.institution,
    asOfDate: r.as_of_date,
    sourceType: r.source_type,
    filename: r.filename,
    totalValueCents: r.total_value_cents,
    totalCostBasisCents: r.total_cost_basis_cents,
    totalGainLossCents: r.total_gain_loss_cents,
    dayChangeCents: r.day_change_cents,
    holdingsCount: r.holdings_count,
    createdAt: r.created_at,
  }));
}

export function deleteInvestmentSnapshot(db: DbInstance, snapshotId: number): boolean {
  const info = db.prepare('DELETE FROM investment_snapshots WHERE id = ?').run(snapshotId);
  return info.changes > 0;
}

export function getInvestmentsOverview(db: DbInstance): InvestmentsOverviewDto {
  // Latest snapshot per non-hidden account
  const latestSnapshots = db
    .prepare(
      `SELECT
         s.id AS snapshot_id,
         s.account_id,
         a.name AS account_name,
         a.institution,
         a.mask,
         s.as_of_date,
         s.source_type,
         s.total_value_cents,
         s.total_cost_basis_cents,
         s.total_gain_loss_cents,
         s.day_change_cents,
         s.holdings_count
       FROM investment_snapshots s
       JOIN ledger_accounts a ON a.id = s.account_id
       WHERE a.is_hidden = 0
         AND s.id = (
           SELECT s2.id
           FROM investment_snapshots s2
           WHERE s2.account_id = s.account_id
           ORDER BY s2.as_of_date DESC, s2.id DESC
           LIMIT 1
         )
       ORDER BY s.total_value_cents DESC, a.name ASC`,
    )
    .all() as Array<{
    snapshot_id: number;
    account_id: number;
    account_name: string;
    institution: string | null;
    mask: string | null;
    as_of_date: string;
    source_type: string;
    total_value_cents: number;
    total_cost_basis_cents: number | null;
    total_gain_loss_cents: number | null;
    day_change_cents: number | null;
    holdings_count: number;
  }>;

  const totalValueCents = latestSnapshots.reduce((s, r) => s + r.total_value_cents, 0);

  const accounts: InvestmentAccountSummaryDto[] = latestSnapshots.map((r) => ({
    accountId: r.account_id,
    accountName: r.account_name,
    institution: r.institution,
    mask: r.mask,
    snapshotId: r.snapshot_id,
    asOfDate: r.as_of_date,
    sourceType: r.source_type,
    totalValueCents: r.total_value_cents,
    totalCostBasisCents: r.total_cost_basis_cents,
    totalGainLossCents: r.total_gain_loss_cents,
    gainLossPercent:
      r.total_cost_basis_cents && r.total_cost_basis_cents > 0 && r.total_gain_loss_cents !== null
        ? Math.round((r.total_gain_loss_cents / r.total_cost_basis_cents) * 10000) / 100
        : null,
    dayChangeCents: r.day_change_cents,
    holdingsCount: r.holdings_count,
    weightPercent:
      totalValueCents > 0
        ? Math.round((r.total_value_cents / totalValueCents) * 10000) / 100
        : 0,
  }));

  const snapshotIds = latestSnapshots.map((s) => s.snapshot_id);
  let holdings: InvestmentHoldingDto[] = [];

  if (snapshotIds.length > 0) {
    const placeholders = snapshotIds.map(() => '?').join(',');
    const holdingRows = db
      .prepare(
        `SELECT
           h.*,
           s.account_id,
           a.name AS account_name,
           a.institution,
           s.as_of_date
         FROM investment_holdings h
         JOIN investment_snapshots s ON s.id = h.snapshot_id
         JOIN ledger_accounts a ON a.id = s.account_id
         WHERE h.snapshot_id IN (${placeholders})
         ORDER BY h.market_value_cents DESC, h.symbol ASC`,
      )
      .all(...snapshotIds) as Array<{
      id: number;
      snapshot_id: number;
      account_id: number;
      account_name: string;
      institution: string | null;
      as_of_date: string;
      symbol: string;
      description: string;
      asset_class: AssetClass;
      quantity: number;
      unit_price: number | null;
      market_value_cents: number;
      cost_basis_cents: number | null;
      gain_loss_cents: number | null;
      day_change_cents: number | null;
      lot_type: HoldingLotType | null;
      acquired_date: string | null;
      grant_number: string | null;
      granted_qty: number | null;
      vested_qty: number | null;
      unvested_qty: number | null;
    }>;

    holdings = holdingRows.map((h) => ({
      id: h.id,
      snapshotId: h.snapshot_id,
      accountId: h.account_id,
      accountName: h.account_name,
      institution: h.institution,
      asOfDate: h.as_of_date,
      symbol: h.symbol,
      description: h.description,
      assetClass: h.asset_class,
      quantity: h.quantity,
      unitPrice: h.unit_price,
      marketValueCents: h.market_value_cents,
      costBasisCents: h.cost_basis_cents,
      gainLossCents: h.gain_loss_cents,
      dayChangeCents: h.day_change_cents,
      lotType: h.lot_type,
      acquiredDate: h.acquired_date,
      grantNumber: h.grant_number,
      grantedQty: h.granted_qty,
      vestedQty: h.vested_qty,
      unvestedQty: h.unvested_qty,
    }));

    // Roll forward any unified ledger splits dated AFTER each account's checkpoint snapshot
    const postTxStmt = db.prepare(`
      SELECT s.id, e.date, s.activity_type, s.symbol, e.description AS payee,
             s.quantity, s.unit_price, s.amount_cents
      FROM splits s
      JOIN journal_entries e ON e.id = s.entry_id
      WHERE s.account_id = ? AND e.date > ?
      ORDER BY e.date ASC, s.id ASC
    `);

    let syntheticId = -1;
    for (const acc of accounts) {
      const postTxs = postTxStmt.all(acc.accountId, acc.asOfDate) as Array<{
        id: number;
        date: string;
        activity_type: InvestmentActivityType | null;
        symbol: string | null;
        payee: string;
        quantity: number | null;
        unit_price: number | null;
        amount_cents: number;
      }>;
      if (postTxs.length === 0) continue;

      const accHoldings = holdings.filter((h) => h.accountId === acc.accountId);
      const is401k = acc.accountName.toLowerCase().includes('401');

      for (const tx of postTxs) {
        if (tx.symbol && tx.quantity && tx.quantity !== 0) {
          const symLower = tx.symbol.toLowerCase();
          const target = accHoldings.find(
            (h) =>
              h.symbol.toLowerCase() === symLower ||
              h.description.toLowerCase() === symLower,
          );
          if (target) {
            const nextQty = Math.round((target.quantity + tx.quantity) * 10000) / 10000;
            const nextPrice = tx.unit_price ?? target.unitPrice;
            target.quantity = nextQty;
            target.unitPrice = nextPrice;
            if (nextPrice !== null) {
              target.marketValueCents = Math.round(nextQty * nextPrice * 100);
            }
            if (
              target.costBasisCents !== null &&
              tx.quantity > 0 &&
              tx.amount_cents !== 0 &&
              (tx.activity_type === 'buy' ||
                tx.activity_type === 'reinvest' ||
                tx.activity_type === 'contribution_employee' ||
                tx.activity_type === 'contribution_employer')
            ) {
              target.costBasisCents += Math.abs(tx.amount_cents);
            }
            if (target.costBasisCents !== null) {
              target.gainLossCents = target.marketValueCents - target.costBasisCents;
            }
          } else if (tx.quantity > 0) {
            const unitPrice =
              tx.unit_price ??
              (tx.amount_cents !== 0 ? Math.abs(tx.amount_cents) / 100 / tx.quantity : null);
            const mktVal =
              unitPrice !== null
                ? Math.round(tx.quantity * unitPrice * 100)
                : Math.abs(tx.amount_cents);
            const created: InvestmentHoldingDto = {
              id: syntheticId--,
              snapshotId: acc.snapshotId,
              accountId: acc.accountId,
              accountName: acc.accountName,
              institution: acc.institution,
              asOfDate: tx.date,
              symbol: tx.symbol,
              description: tx.payee,
              assetClass: inferAssetClass(tx.symbol, tx.payee),
              quantity: tx.quantity,
              unitPrice,
              marketValueCents: mktVal,
              costBasisCents: Math.abs(tx.amount_cents) || mktVal,
              gainLossCents: 0,
              dayChangeCents: null,
              lotType: 'position',
              acquiredDate: tx.date,
              grantNumber: null,
              grantedQty: null,
              vestedQty: null,
              unvestedQty: null,
            };
            holdings.push(created);
            accHoldings.push(created);
          }
        }

        // Update cash sweep position for cash-settled brokerage accounts (skip 401k auto-invested rows)
        if (!is401k && tx.amount_cents !== 0) {
          const cashPos = accHoldings.find((h) => h.symbol === 'CASH' || h.assetClass === 'cash');
          if (cashPos && (!tx.symbol || tx.symbol.toUpperCase() !== cashPos.symbol.toUpperCase())) {
            cashPos.marketValueCents += tx.amount_cents;
            cashPos.quantity = cashPos.marketValueCents / 100;
            if (cashPos.costBasisCents !== null) {
              cashPos.costBasisCents = cashPos.marketValueCents;
            }
          }
        }

        if (tx.date > acc.asOfDate) {
          acc.asOfDate = tx.date;
        }
      }

      // Drop fully liquidated zero-share positions and refresh account totals
      const activeAccHoldings = holdings.filter(
        (h) => h.accountId === acc.accountId && (Math.abs(h.quantity) > 0.0001 || Math.abs(h.marketValueCents) > 0),
      );
      acc.totalValueCents = activeAccHoldings.reduce((s, h) => s + h.marketValueCents, 0);
      acc.holdingsCount = activeAccHoldings.length;
    }

    holdings = holdings.filter(
      (h) => Math.abs(h.quantity) > 0.0001 || Math.abs(h.marketValueCents) > 0,
    );
  }

  // Apply cached live quotes (when quote date >= holding snapshot asOfDate)
  const liveQuotes = new Map<
    string,
    { price: number; dayChange: number | null; marketTime: string | null; updatedAt: string }
  >();
  let quotesUpdatedAt: string | null = null;
  const hasQuotesTable = Boolean(
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'symbol_quotes'`).get(),
  );
  if (hasQuotesTable) {
    const qRows = db
      .prepare(`SELECT symbol, price, day_change, market_time, updated_at FROM symbol_quotes`)
      .all() as Array<{
      symbol: string;
      price: number;
      day_change: number | null;
      market_time: string | null;
      updated_at: string;
    }>;
    for (const qr of qRows) {
      liveQuotes.set(qr.symbol.toUpperCase(), {
        price: qr.price,
        dayChange: qr.day_change,
        marketTime: qr.market_time,
        updatedAt: qr.updated_at,
      });
      if (!quotesUpdatedAt || qr.updated_at > quotesUpdatedAt) {
        quotesUpdatedAt = qr.updated_at;
      }
    }
  }

  const liveQuotedSymbols = new Set<string>();
  if (liveQuotes.size > 0) {
    for (const h of holdings) {
      if (h.assetClass === 'cash' || h.quantity <= 0) continue;
      const q = liveQuotes.get(h.symbol.toUpperCase());
      if (!q) continue;
      const quoteDate = (q.marketTime ?? q.updatedAt).slice(0, 10);
      if (quoteDate < h.asOfDate) continue;

      h.unitPrice = q.price;
      h.marketValueCents = Math.round(h.quantity * q.price * 100);
      if (h.costBasisCents !== null) {
        h.gainLossCents = h.marketValueCents - h.costBasisCents;
      }
      if (q.dayChange !== null) {
        h.dayChangeCents = Math.round(h.quantity * q.dayChange * 100);
      }
      liveQuotedSymbols.add(h.symbol.toUpperCase());
    }

    // Recompute per-account totals from updated holdings
    for (const acc of accounts) {
      const accHoldings = holdings.filter((h) => h.accountId === acc.accountId);
      acc.totalValueCents = accHoldings.reduce((s, h) => s + h.marketValueCents, 0);
      const hasGain = accHoldings.some((h) => h.gainLossCents !== null);
      if (hasGain) {
        acc.totalGainLossCents = accHoldings.reduce((s, h) => s + (h.gainLossCents ?? 0), 0);
      }
      const hasDay = accHoldings.some((h) => h.dayChangeCents !== null);
      if (hasDay) {
        acc.dayChangeCents = accHoldings.reduce((s, h) => s + (h.dayChangeCents ?? 0), 0);
      }
    }
  }

  const rolledTotalValueCents = accounts.reduce((s, a) => s + a.totalValueCents, 0);
  for (const acc of accounts) {
    acc.weightPercent =
      rolledTotalValueCents > 0
        ? Math.round((acc.totalValueCents / rolledTotalValueCents) * 10000) / 100
        : 0;
  }

  // Compute portfolio-level gain/loss & day change over covered holdings
  let costBasisSum = 0;
  let costBasisCoverageCents = 0;
  let gainLossSum = 0;
  let hasCostBasis = false;
  let dayChangeSum = 0;
  let hasDayChange = false;

  for (const h of holdings) {
    if (h.costBasisCents !== null) {
      costBasisSum += h.costBasisCents;
      costBasisCoverageCents += h.marketValueCents;
      gainLossSum += h.gainLossCents ?? h.marketValueCents - h.costBasisCents;
      hasCostBasis = true;
    }
    if (h.dayChangeCents !== null) {
      dayChangeSum += h.dayChangeCents;
      hasDayChange = true;
    }
  }

  // Allocation by asset class
  const allocMap = new Map<AssetClass, { valueCents: number; count: number }>();
  for (const h of holdings) {
    const cur = allocMap.get(h.assetClass) ?? { valueCents: 0, count: 0 };
    cur.valueCents += h.marketValueCents;
    cur.count += 1;
    allocMap.set(h.assetClass, cur);
  }
  const effectiveTotalValueCents = rolledTotalValueCents || totalValueCents;
  const allocation: AssetAllocationItem[] = Array.from(allocMap.entries())
    .map(([assetClass, stats]) => ({
      assetClass,
      label: ASSET_CLASS_META[assetClass].label,
      color: ASSET_CLASS_META[assetClass].color,
      valueCents: stats.valueCents,
      percent:
        effectiveTotalValueCents > 0
          ? Math.round((stats.valueCents / effectiveTotalValueCents) * 10000) / 100
          : 0,
      holdingsCount: stats.count,
    }))
    .sort((a, b) => b.valueCents - a.valueCents);

  // Consolidate positions by symbol across all accounts
  const posMap = new Map<
    string,
    {
      symbol: string;
      description: string;
      assetClass: AssetClass;
      quantity: number;
      unitPrice: number | null;
      marketValueCents: number;
      costBasisCents: number;
      hasCostBasis: boolean;
      gainLossCents: number;
      hasGainLoss: boolean;
      dayChangeCents: number;
      hasDayChange: boolean;
      accountMap: Map<
        number,
        {
          accountId: number;
          accountName: string;
          institution: string | null;
          quantity: number;
          marketValueCents: number;
          costBasisCents: number;
          hasCostBasis: boolean;
          gainLossCents: number;
          hasGainLoss: boolean;
          lotCount: number;
        }
      >;
    }
  >();

  for (const h of holdings) {
    let entry = posMap.get(h.symbol);
    if (!entry) {
      // Clean up lot-specific descriptions like "TSLA ESPP Lot (2026-08-31)" -> "TSLA"
      const cleanDesc =
        h.lotType === 'espp' || h.lotType === 'rsu' ? `${h.symbol} (Stock Plan)` : h.description;
      entry = {
        symbol: h.symbol,
        description: cleanDesc,
        assetClass: h.assetClass,
        quantity: 0,
        unitPrice: h.unitPrice,
        marketValueCents: 0,
        costBasisCents: 0,
        hasCostBasis: false,
        gainLossCents: 0,
        hasGainLoss: false,
        dayChangeCents: 0,
        hasDayChange: false,
        accountMap: new Map(),
      };
      posMap.set(h.symbol, entry);
    }

    entry.quantity += h.quantity;
    entry.marketValueCents += h.marketValueCents;
    if (entry.unitPrice === null && h.unitPrice !== null) entry.unitPrice = h.unitPrice;
    if (h.costBasisCents !== null) {
      entry.costBasisCents += h.costBasisCents;
      entry.hasCostBasis = true;
    }
    if (h.gainLossCents !== null) {
      entry.gainLossCents += h.gainLossCents;
      entry.hasGainLoss = true;
    }
    if (h.dayChangeCents !== null) {
      entry.dayChangeCents += h.dayChangeCents;
      entry.hasDayChange = true;
    }

    let accEntry = entry.accountMap.get(h.accountId);
    if (!accEntry) {
      accEntry = {
        accountId: h.accountId,
        accountName: h.accountName,
        institution: h.institution,
        quantity: 0,
        marketValueCents: 0,
        costBasisCents: 0,
        hasCostBasis: false,
        gainLossCents: 0,
        hasGainLoss: false,
        lotCount: 0,
      };
      entry.accountMap.set(h.accountId, accEntry);
    }
    accEntry.quantity += h.quantity;
    accEntry.marketValueCents += h.marketValueCents;
    accEntry.lotCount += 1;
    if (h.costBasisCents !== null) {
      accEntry.costBasisCents += h.costBasisCents;
      accEntry.hasCostBasis = true;
    }
    if (h.gainLossCents !== null) {
      accEntry.gainLossCents += h.gainLossCents;
      accEntry.hasGainLoss = true;
    }
  }

  const positions: ConsolidatedPositionDto[] = Array.from(posMap.values())
    .map((p) => {
      const unitPrice =
        p.quantity > 0 ? Math.round((p.marketValueCents / 100 / p.quantity) * 10000) / 10000 : p.unitPrice;
      const costBasis = p.hasCostBasis ? p.costBasisCents : null;
      const gainLoss = p.hasGainLoss ? p.gainLossCents : null;
      const liveQuote = liveQuotedSymbols.has(p.symbol.toUpperCase())
        ? liveQuotes.get(p.symbol.toUpperCase())
        : undefined;
      return {
        symbol: p.symbol,
        description: p.description,
        assetClass: p.assetClass,
        quantity: Math.round(p.quantity * 10000) / 10000,
        unitPrice,
        priceSource: liveQuote ? ('live' as const) : ('snapshot' as const),
        priceUpdatedAt: liveQuote ? (liveQuote.marketTime ?? liveQuote.updatedAt) : null,
        marketValueCents: p.marketValueCents,
        costBasisCents: costBasis,
        gainLossCents: gainLoss,
        gainLossPercent:
          costBasis && costBasis > 0 && gainLoss !== null
            ? Math.round((gainLoss / costBasis) * 10000) / 100
            : null,
        dayChangeCents: p.hasDayChange ? p.dayChangeCents : null,
        weightPercent:
          effectiveTotalValueCents > 0
            ? Math.round((p.marketValueCents / effectiveTotalValueCents) * 10000) / 100
            : 0,
        accountCount: p.accountMap.size,
        accounts: Array.from(p.accountMap.values())
          .map((a) => ({
            accountId: a.accountId,
            accountName: a.accountName,
            institution: a.institution,
            quantity: Math.round(a.quantity * 10000) / 10000,
            marketValueCents: a.marketValueCents,
            costBasisCents: a.hasCostBasis ? a.costBasisCents : null,
            gainLossCents: a.hasGainLoss ? a.gainLossCents : null,
            lotCount: a.lotCount,
          }))
          .sort((a, b) => b.marketValueCents - a.marketValueCents),
      };
    })
    .sort((a, b) => b.marketValueCents - a.marketValueCents);

  // Portfolio value history (carry forward each account's latest snapshot on or before each date)
  const allSnapRows = db
    .prepare(
      `SELECT s.account_id, s.as_of_date, s.total_value_cents, s.id
       FROM investment_snapshots s
       JOIN ledger_accounts a ON a.id = s.account_id
       WHERE a.is_hidden = 0
       ORDER BY s.as_of_date ASC, s.id ASC`,
    )
    .all() as Array<{
    account_id: number;
    as_of_date: string;
    total_value_cents: number;
    id: number;
  }>;

  const uniqueDates = Array.from(new Set(allSnapRows.map((r) => r.as_of_date))).sort();
  const history: PortfolioHistoryPoint[] = [];
  const latestByAcc = new Map<number, number>();
  let cursor = 0;

  for (const dt of uniqueDates) {
    while (cursor < allSnapRows.length && allSnapRows[cursor].as_of_date <= dt) {
      latestByAcc.set(allSnapRows[cursor].account_id, allSnapRows[cursor].total_value_cents);
      cursor++;
    }
    let sum = 0;
    for (const v of latestByAcc.values()) sum += v;
    history.push({
      date: dt,
      totalValueCents: sum,
      accountsCount: latestByAcc.size,
    });
  }

  const latestAsOfDate =
    latestSnapshots.length > 0
      ? latestSnapshots.map((s) => s.as_of_date).sort().at(-1) ?? null
      : null;

  return {
    totals: {
      totalValueCents: effectiveTotalValueCents,
      totalCostBasisCents: hasCostBasis ? costBasisSum : null,
      costBasisCoverageCents,
      totalGainLossCents: hasCostBasis ? gainLossSum : null,
      gainLossPercent:
        hasCostBasis && costBasisSum > 0
          ? Math.round((gainLossSum / costBasisSum) * 10000) / 100
          : null,
      dayChangeCents: hasDayChange ? dayChangeSum : null,
      accountsCount: accounts.length,
      uniqueSymbolsCount: positions.length,
      latestAsOfDate,
      quotesUpdatedAt,
      quotedSymbolCount: liveQuotedSymbols.size,
    },
    accounts,
    allocation,
    positions,
    holdings,
    history,
  };
}

function isRetirementAccount(accountName: string): boolean {
  const lower = accountName.toLowerCase();
  return lower.includes('401(k)') || lower.includes('401k') || /\bira\b/.test(lower) || lower.includes('roth');
}

export function getTaxYearSummary(db: DbInstance, requestedYear?: number): TaxYearSummaryDto {
  const yearRows = db
    .prepare(
      `SELECT DISTINCT CAST(substr(e.date, 1, 4) AS INTEGER) AS yr
       FROM splits s
       JOIN journal_entries e ON e.id = s.entry_id
       LEFT JOIN ledger_accounts a ON a.id = s.account_id
       WHERE s.activity_type IS NOT NULL
          OR a.full_name LIKE '%Interest Earned%'
       ORDER BY yr DESC`,
    )
    .all() as Array<{ yr: number }>;

  const availableYears = yearRows.map((r) => r.yr).filter((y) => y >= 2000);
  const year = requestedYear ?? availableYears[0] ?? new Date().getUTCFullYear();
  const yearPrefix = `${year}-`;

  const rows = db
    .prepare(
      `SELECT
         s.id, e.date, s.settlement_date, e.description AS payee, e.notes, s.amount_cents,
         s.activity_type, s.symbol, s.quantity, s.unit_price, s.fees_cents,
         a.name AS account_name, a.subtype AS account_type, a.institution,
         ao.full_name AS category_full_name
       FROM splits s
       JOIN journal_entries e ON e.id = s.entry_id
       JOIN ledger_accounts a ON a.id = s.account_id
       LEFT JOIN splits so ON so.entry_id = e.id AND so.id != s.id
       LEFT JOIN ledger_accounts ao ON ao.id = so.account_id
       WHERE a.account_class IN ('asset', 'liability')
         AND e.date LIKE ?
         AND (s.activity_type IS NOT NULL OR ao.full_name LIKE '%Interest Earned%')
       GROUP BY s.id
       ORDER BY e.date DESC, s.id DESC`,
    )
    .all(`${yearPrefix}%`) as Array<{
    id: number;
    date: string;
    settlement_date: string | null;
    payee: string;
    notes: string | null;
    amount_cents: number;
    activity_type: InvestmentActivityType | null;
    symbol: string | null;
    quantity: number | null;
    unit_price: number | null;
    fees_cents: number | null;
    account_name: string;
    account_type: string;
    institution: string | null;
    category_full_name: string | null;
  }>;

  let qualifiedCents = 0;
  let ordinaryCents = 0;
  let foreignTaxPaidCents = 0;
  const divMap = new Map<string, TaxSummaryDividendItem>();

  let brokerageInterestCents = 0;
  let bankingInterestCents = 0;
  const interestByAccount = new Map<string, number>();

  const sales: TaxSummarySaleItem[] = [];
  let totalSalesProceedsCents = 0;
  let totalSalesFeesCents = 0;

  let employeeDeferralCents = 0;
  let employerMatchCents = 0;
  let retirementDividendsCents = 0;
  let retirementFeesCents = 0;
  const planMap = new Map<
    string,
    {
      accountName: string;
      employeeDeferralCents: number;
      employerMatchCents: number;
      dividendsCents: number;
      feesCents: number;
    }
  >();

  let equityCompTaxWithholdingCents = 0;
  let equityCompSalesProceedsCents = 0;
  let equityCompSalesCount = 0;

  for (const r of rows) {
    const isRetirement = isRetirementAccount(r.account_name);
    const isStockPlan = (r.institution ?? '').toLowerCase() === 'stock plan';

    if (isRetirement) {
      let plan = planMap.get(r.account_name);
      if (!plan) {
        plan = {
          accountName: r.account_name,
          employeeDeferralCents: 0,
          employerMatchCents: 0,
          dividendsCents: 0,
          feesCents: 0,
        };
        planMap.set(r.account_name, plan);
      }
      if (r.activity_type === 'contribution_employee') {
        employeeDeferralCents += Math.abs(r.amount_cents);
        plan.employeeDeferralCents += Math.abs(r.amount_cents);
      } else if (r.activity_type === 'contribution_employer') {
        employerMatchCents += Math.abs(r.amount_cents);
        plan.employerMatchCents += Math.abs(r.amount_cents);
      } else if (r.activity_type === 'dividend' || r.activity_type === 'qualified_dividend') {
        retirementDividendsCents += Math.abs(r.amount_cents);
        plan.dividendsCents += Math.abs(r.amount_cents);
      } else if (r.activity_type === 'fee') {
        const feeVal = Math.abs(r.fees_cents ?? r.amount_cents);
        retirementFeesCents += feeVal;
        plan.feesCents += feeVal;
      }
      continue;
    }

    // Taxable accounts (brokerage + bank interest)
    if (
      r.activity_type === 'qualified_dividend' ||
      r.activity_type === 'dividend' ||
      r.activity_type === 'foreign_tax'
    ) {
      const sym = r.symbol || 'OTHER';
      const key = `${r.account_name}|${sym}`;
      let item = divMap.get(key);
      if (!item) {
        item = {
          accountName: r.account_name,
          symbol: sym,
          qualifiedCents: 0,
          ordinaryCents: 0,
          foreignTaxCents: 0,
          totalCents: 0,
        };
        divMap.set(key, item);
      }
      if (r.activity_type === 'qualified_dividend') {
        qualifiedCents += r.amount_cents;
        item.qualifiedCents += r.amount_cents;
        item.totalCents += r.amount_cents;
      } else if (r.activity_type === 'dividend') {
        ordinaryCents += r.amount_cents;
        item.ordinaryCents += r.amount_cents;
        item.totalCents += r.amount_cents;
      } else if (r.activity_type === 'foreign_tax') {
        const taxAbs = Math.abs(r.amount_cents);
        foreignTaxPaidCents += taxAbs;
        item.foreignTaxCents += taxAbs;
      }
    } else if (r.activity_type === 'interest') {
      brokerageInterestCents += r.amount_cents;
      interestByAccount.set(
        r.account_name,
        (interestByAccount.get(r.account_name) ?? 0) + r.amount_cents,
      );
    } else if (r.activity_type === null && r.category_full_name?.includes('Interest Earned')) {
      bankingInterestCents += r.amount_cents;
      interestByAccount.set(
        r.account_name,
        (interestByAccount.get(r.account_name) ?? 0) + r.amount_cents,
      );
    } else if (r.activity_type === 'sell') {
      // Skip $1 money market redemptions (SWVXX) from 1099-B equity sales list
      const isMoneyMarket = r.symbol?.endsWith('XX') && r.symbol.length === 5;
      if (!isMoneyMarket) {
        const fees = Math.abs(r.fees_cents ?? 0);
        sales.push({
          id: r.id,
          date: r.date,
          settlementDate: r.settlement_date,
          accountName: r.account_name,
          symbol: r.symbol ?? '—',
          description: r.notes || r.payee,
          quantity: Math.abs(r.quantity ?? 0),
          unitPrice: r.unit_price,
          feesCents: fees,
          proceedsCents: r.amount_cents,
        });
        totalSalesProceedsCents += r.amount_cents;
        totalSalesFeesCents += fees;
        if (isStockPlan) {
          equityCompSalesProceedsCents += r.amount_cents;
          equityCompSalesCount += 1;
        }
      }
    } else if (r.activity_type === 'tax_withholding') {
      equityCompTaxWithholdingCents += Math.abs(r.amount_cents);
    }
  }

  return {
    year,
    availableYears: availableYears.length > 0 ? availableYears : [year],
    taxableDividends: {
      qualifiedCents,
      ordinaryCents,
      totalCents: qualifiedCents + ordinaryCents,
      foreignTaxPaidCents,
      byHolding: Array.from(divMap.values()).sort((a, b) => b.totalCents - a.totalCents),
    },
    taxableInterest: {
      brokerageCents: brokerageInterestCents,
      bankingCents: bankingInterestCents,
      totalCents: brokerageInterestCents + bankingInterestCents,
      byAccount: Array.from(interestByAccount.entries())
        .map(([accountName, amountCents]) => ({ accountName, amountCents }))
        .sort((a, b) => b.amountCents - a.amountCents),
    },
    taxableSales: {
      count: sales.length,
      totalProceedsCents: totalSalesProceedsCents,
      totalFeesCents: totalSalesFeesCents,
      items: sales,
    },
    retirement401k: {
      employeeDeferralCents,
      employerMatchCents,
      dividendsCents: retirementDividendsCents,
      feesCents: retirementFeesCents,
      byPlan: Array.from(planMap.values()),
    },
    equityComp: {
      taxWithholdingCents: equityCompTaxWithholdingCents,
      salesProceedsCents: equityCompSalesProceedsCents,
      salesCount: equityCompSalesCount,
    },
  };
}
