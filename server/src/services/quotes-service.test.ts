import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { getInvestmentsOverview } from './investments-service.js';
import { listLedgerAccounts } from './ledger.js';
import {
  applyQuotes,
  previewQuoteRefresh,
  type QuoteFetcher,
  type RawFetchedQuote,
} from './quotes-service.js';

describe('quotes-service preview, sanity checks, and live valuation', () => {
  it('sorts quotes by largest swing, flags anomalies, skips cash/CITs, and updates live portfolio & net worth', async () => {
    const db = openDatabase(':memory:');

    const accId = Number(
      db
        .prepare(
          `INSERT INTO ledger_accounts (name, full_name, account_class, subtype)
           VALUES ('Test Brokerage', 'Test Brokerage', 'asset', 'investment')`,
        )
        .run().lastInsertRowid,
    );
    const snapId = Number(
      db
        .prepare(
          `INSERT INTO investment_snapshots (account_id, as_of_date, source_type, filename, total_value_cents, holdings_count)
           VALUES (?, '2026-12-15', 'schwab_positions', 'test.csv', 1500000, 4)`,
        )
        .run(accId).lastInsertRowid,
    );

    const insertHolding = db.prepare(`
      INSERT INTO investment_holdings (
        snapshot_id, symbol, description, asset_class, quantity, unit_price, market_value_cents, cost_basis_cents
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertHolding.run(snapId, 'ACME', 'ACME Corp', 'equity', 10, 100.0, 100000, 80000);
    insertHolding.run(snapId, 'WILD', 'Wild Ticker', 'equity', 10, 100.0, 100000, 100000);
    insertHolding.run(snapId, 'CASH', 'Cash', 'cash', 1000, 1.0, 100000, null);
    insertHolding.run(snapId, 'NON401234', 'Private 401k CIT', 'mutual_fund', 50, 20.0, 100000, null);

    const mockFetcher: QuoteFetcher = async (symbols) => {
      expect(symbols.sort()).toEqual(['ACME', 'WILD']);
      const map = new Map<string, RawFetchedQuote>();
      map.set('ACME', {
        symbol: 'ACME',
        price: 105.0,
        dayChange: 2.5,
        previousClose: 102.5,
        marketTime: '2026-12-19T21:00:00.000Z',
        shortName: 'ACME Corporation',
        currency: 'USD',
      });
      map.set('WILD', {
        symbol: 'WILD',
        price: 145.0, // +45% swing -> flagged!
        dayChange: 10.0,
        previousClose: 135.0,
        marketTime: '2026-12-19T21:00:00.000Z',
        shortName: 'Wild Corp',
        currency: 'USD',
      });
      return map;
    };

    const preview = await previewQuoteRefresh(db, mockFetcher);
    expect(preview.skippedSymbols.map((s) => s.symbol).sort()).toEqual(['CASH', 'NON401234']);
    expect(preview.items).toHaveLength(2);
    // Sorted by largest % swing descending: WILD (+45%) before ACME (+5%)
    expect(preview.items[0].symbol).toBe('WILD');
    expect(preview.items[0].flagged).toBe(true);
    expect(preview.items[0].deltaPercent).toBe(45);
    expect(preview.items[1].symbol).toBe('ACME');
    expect(preview.items[1].flagged).toBe(false);
    expect(preview.items[1].deltaPercent).toBe(5);
    expect(preview.items[1].valueImpactCents).toBe(5000);

    // User unchecks WILD and applies only ACME
    const applied = applyQuotes(db, [
      {
        symbol: 'ACME',
        price: 105.0,
        dayChange: 2.5,
        previousClose: 102.5,
        marketTime: '2026-12-19T21:00:00.000Z',
        shortName: 'ACME Corporation',
      },
    ]);
    expect(applied.appliedCount).toBe(1);

    // Investments overview reflects live quote for ACME, snapshot price for WILD, and sets quotesUpdatedAt
    const overview = getInvestmentsOverview(db);
    expect(overview.totals.quotesUpdatedAt).not.toBeNull();
    expect(overview.totals.quotedSymbolCount).toBe(1);
    const acmePos = overview.positions.find((p) => p.symbol === 'ACME')!;
    expect(acmePos.unitPrice).toBe(105);
    expect(acmePos.marketValueCents).toBe(105000);
    expect(acmePos.priceSource).toBe('live');
    expect(acmePos.gainLossCents).toBe(25000);

    const wildPos = overview.positions.find((p) => p.symbol === 'WILD')!;
    expect(wildPos.unitPrice).toBe(100);
    expect(wildPos.priceSource).toBe('snapshot');

    // Ledger account balance (used by Overview Net Worth & Chart of Accounts) also reflects the +$50 gain!
    const accBalance = listLedgerAccounts(db).find((a) => a.id === accId)!.balanceCents;
    expect(accBalance).toBe(405000); // 1050 + 1000 + 1000 + 1000 = $4,050.00

    db.close();
  });
});
