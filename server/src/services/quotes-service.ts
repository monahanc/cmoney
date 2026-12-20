import YahooFinance from 'yahoo-finance2';
import type {
  AssetClass,
  QuoteApplyItemDto,
  QuoteApplyResultDto,
  QuotePreviewItemDto,
  QuoteRefreshPreviewDto,
} from '../../../shared/types.js';
import type { DbInstance } from '../db/database.js';
import { getInvestmentsOverview } from './investments-service.js';

export interface RawFetchedQuote {
  symbol: string;
  price: number;
  dayChange: number | null;
  previousClose: number | null;
  marketTime: string | null;
  shortName: string | null;
  currency: string | null;
}

export type QuoteFetcher = (yahooSymbols: string[]) => Promise<Map<string, RawFetchedQuote>>;

export interface CachedSymbolQuote {
  symbol: string;
  price: number;
  dayChange: number | null;
  previousClose: number | null;
  marketTime: string | null;
  shortName: string | null;
  source: string;
  updatedAt: string;
}

const SWING_FLAG_THRESHOLD_PCT = 20;

export function isQuotableSymbol(symbol: string, assetClass: AssetClass): { ok: boolean; reason?: string } {
  const sym = symbol.trim().toUpperCase();
  if (!sym) return { ok: false, reason: 'Empty symbol' };
  if (assetClass === 'cash' || sym === 'CASH') {
    return { ok: false, reason: 'Cash / money market' };
  }
  if (sym.length === 5 && sym.endsWith('XX')) {
    return { ok: false, reason: 'Money market fund' };
  }
  if (/^[0-9][A-Z0-9]{8}$/.test(sym) || sym.startsWith('NON40') || /\s/.test(sym)) {
    return { ok: false, reason: 'Private 401(k) / non-public fund' };
  }
  return { ok: true };
}

export function toYahooSymbol(symbol: string): string {
  // Yahoo Finance uses hyphens instead of dots for share classes (e.g. BRK.B -> BRK-B)
  return symbol.trim().toUpperCase().replace(/\./g, '-');
}

function normalizeMarketTime(raw: unknown): string | null {
  if (!raw) return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString();
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof raw === 'string') {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

function extractRawQuote(q: Record<string, unknown>): RawFetchedQuote | null {
  const symbol = typeof q.symbol === 'string' ? q.symbol.toUpperCase() : '';
  const price = typeof q.regularMarketPrice === 'number' ? q.regularMarketPrice : null;
  if (!symbol || price === null || !Number.isFinite(price) || price <= 0) {
    return null;
  }
  const dayChange =
    typeof q.regularMarketChange === 'number' && Number.isFinite(q.regularMarketChange)
      ? q.regularMarketChange
      : null;
  const previousClose =
    typeof q.regularMarketPreviousClose === 'number' &&
    Number.isFinite(q.regularMarketPreviousClose)
      ? q.regularMarketPreviousClose
      : null;
  const shortName =
    typeof q.shortName === 'string'
      ? q.shortName.trim()
      : typeof q.longName === 'string'
        ? q.longName.trim()
        : null;
  const currency = typeof q.currency === 'string' ? q.currency.toUpperCase() : null;
  return {
    symbol,
    price,
    dayChange,
    previousClose,
    marketTime: normalizeMarketTime(q.regularMarketTime),
    shortName,
    currency,
  };
}

export const defaultYahooQuoteFetcher: QuoteFetcher = async (yahooSymbols: string[]) => {
  const yf = new YahooFinance({ suppressNotices: ['yahooSurvey'] });
  const results = new Map<string, RawFetchedQuote>();
  const chunkSize = 40;

  for (let i = 0; i < yahooSymbols.length; i += chunkSize) {
    const chunk = yahooSymbols.slice(i, i + chunkSize);
    try {
      const quotes = await yf.quote(chunk, undefined, { validateResult: false });
      const arr = Array.isArray(quotes) ? quotes : [quotes];
      for (const item of arr) {
        if (!item || typeof item !== 'object') continue;
        const parsed = extractRawQuote(item as Record<string, unknown>);
        if (parsed) {
          results.set(parsed.symbol, parsed);
        }
      }
    } catch {
      // Fallback: fetch individually so one bad symbol does not fail the batch
      for (const sym of chunk) {
        try {
          const single = await yf.quote(sym, undefined, { validateResult: false });
          if (single && typeof single === 'object') {
            const parsed = extractRawQuote(single as Record<string, unknown>);
            if (parsed) {
              results.set(parsed.symbol, parsed);
            }
          }
        } catch {
          // Skip unquotable symbol
        }
      }
    }
  }

  return results;
};

export function loadCachedQuotes(db: DbInstance): Map<string, CachedSymbolQuote> {
  const hasTable = Boolean(
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'symbol_quotes'`).get(),
  );
  if (!hasTable) return new Map();

  const rows = db
    .prepare(
      `SELECT symbol, price, day_change, previous_close, market_time, short_name, source, updated_at
       FROM symbol_quotes`,
    )
    .all() as Array<{
    symbol: string;
    price: number;
    day_change: number | null;
    previous_close: number | null;
    market_time: string | null;
    short_name: string | null;
    source: string;
    updated_at: string;
  }>;

  const map = new Map<string, CachedSymbolQuote>();
  for (const r of rows) {
    map.set(r.symbol.toUpperCase(), {
      symbol: r.symbol.toUpperCase(),
      price: r.price,
      dayChange: r.day_change,
      previousClose: r.previous_close,
      marketTime: r.market_time,
      shortName: r.short_name,
      source: r.source,
      updatedAt: r.updated_at,
    });
  }
  return map;
}

export async function previewQuoteRefresh(
  db: DbInstance,
  fetcher: QuoteFetcher = defaultYahooQuoteFetcher,
): Promise<QuoteRefreshPreviewDto> {
  const overview = getInvestmentsOverview(db);
  const fetchedAt = new Date().toISOString();
  const skippedSymbols: Array<{ symbol: string; reason: string }> = [];
  const warnings: string[] = [];

  const quotablePositions: Array<{
    symbol: string;
    yahooSymbol: string;
    description: string;
    assetClass: AssetClass;
    totalQuantity: number;
    previousPrice: number | null;
  }> = [];

  for (const pos of overview.positions) {
    if (pos.quantity <= 0) continue;
    const check = isQuotableSymbol(pos.symbol, pos.assetClass);
    if (!check.ok) {
      skippedSymbols.push({ symbol: pos.symbol, reason: check.reason ?? 'Not quotable' });
      continue;
    }
    quotablePositions.push({
      symbol: pos.symbol,
      yahooSymbol: toYahooSymbol(pos.symbol),
      description: pos.description,
      assetClass: pos.assetClass,
      totalQuantity: pos.quantity,
      previousPrice: pos.unitPrice,
    });
  }

  if (quotablePositions.length === 0) {
    return { fetchedAt, items: [], skippedSymbols, warnings };
  }

  const yahooSymbols = Array.from(new Set(quotablePositions.map((p) => p.yahooSymbol)));
  const fetchedMap = await fetcher(yahooSymbols);

  const items: QuotePreviewItemDto[] = [];

  for (const pos of quotablePositions) {
    const raw = fetchedMap.get(pos.yahooSymbol);
    if (!raw) {
      skippedSymbols.push({ symbol: pos.symbol, reason: 'No quote returned by Yahoo Finance' });
      continue;
    }

    const previousPrice = pos.previousPrice;
    let deltaPercent: number | null = null;
    let valueImpactCents: number | null = null;

    if (previousPrice !== null && previousPrice > 0) {
      deltaPercent = Math.round(((raw.price - previousPrice) / previousPrice) * 10000) / 100;
      valueImpactCents = Math.round((raw.price - previousPrice) * pos.totalQuantity * 100);
    }

    let flagged = false;
    let flagReason: string | null = null;

    if (raw.currency && raw.currency !== 'USD') {
      flagged = true;
      flagReason = `Non-USD currency (${raw.currency})`;
    } else if (deltaPercent !== null && Math.abs(deltaPercent) >= SWING_FLAG_THRESHOLD_PCT) {
      flagged = true;
      const sign = deltaPercent >= 0 ? '+' : '';
      flagReason = `Large swing (${sign}${deltaPercent.toFixed(1)}%)`;
    } else if (previousPrice === null) {
      flagged = true;
      flagReason = 'No prior price to compare';
    }

    items.push({
      symbol: pos.symbol,
      description: pos.description,
      yahooName: raw.shortName,
      assetClass: pos.assetClass,
      totalQuantity: pos.totalQuantity,
      previousPrice,
      newPrice: raw.price,
      dayChange: raw.dayChange,
      previousClose: raw.previousClose,
      deltaPercent,
      valueImpactCents,
      marketTime: raw.marketTime,
      flagged,
      flagReason,
    });
  }

  // Sort by largest absolute % swing descending (flagged items without prior price at top)
  items.sort((a, b) => {
    const aAbs = a.deltaPercent !== null ? Math.abs(a.deltaPercent) : Infinity;
    const bAbs = b.deltaPercent !== null ? Math.abs(b.deltaPercent) : Infinity;
    if (bAbs !== aAbs) return bAbs - aAbs;
    return Math.abs(b.valueImpactCents ?? 0) - Math.abs(a.valueImpactCents ?? 0);
  });

  const flaggedCount = items.filter((i) => i.flagged).length;
  if (flaggedCount > 0) {
    warnings.push(
      `${flaggedCount} ${flaggedCount === 1 ? 'quote was' : 'quotes were'} flagged for sanity review and unchecked by default.`,
    );
  }

  return { fetchedAt, items, skippedSymbols, warnings };
}

export function applyQuotes(
  db: DbInstance,
  quotes: QuoteApplyItemDto[],
): QuoteApplyResultDto {
  const updatedAt = new Date().toISOString();
  if (quotes.length === 0) {
    return { appliedCount: 0, updatedAt };
  }

  db.exec(`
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
  `);

  const upsert = db.prepare(`
    INSERT INTO symbol_quotes (symbol, price, day_change, previous_close, market_time, short_name, source, updated_at)
    VALUES (@symbol, @price, @dayChange, @previousClose, @marketTime, @shortName, 'yahoo_finance', @updatedAt)
    ON CONFLICT(symbol) DO UPDATE SET
      price = excluded.price,
      day_change = excluded.day_change,
      previous_close = excluded.previous_close,
      market_time = excluded.market_time,
      short_name = excluded.short_name,
      source = excluded.source,
      updated_at = excluded.updated_at
  `);

  const run = db.transaction(() => {
    for (const q of quotes) {
      if (!Number.isFinite(q.price) || q.price <= 0) continue;
      upsert.run({
        symbol: q.symbol.trim().toUpperCase(),
        price: q.price,
        dayChange: q.dayChange ?? null,
        previousClose: q.previousClose ?? null,
        marketTime: q.marketTime ?? null,
        shortName: q.shortName ?? null,
        updatedAt,
      });
    }
  });
  run();

  return { appliedCount: quotes.length, updatedAt };
}
