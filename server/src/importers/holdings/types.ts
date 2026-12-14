import { parseAmountToCents } from '../../../../shared/format.js';
import type { AssetClass, HoldingLotType, ImporterInfo } from '../../../../shared/types.js';

export interface ParsedHolding {
  symbol: string;
  description: string;
  assetClass: AssetClass;
  quantity: number;
  unitPrice: number | null;
  marketValueCents: number;
  costBasisCents: number | null;
  gainLossCents: number | null;
  dayChangeCents: number | null;
  lotType: HoldingLotType | null;
  acquiredDate: string | null;
  grantNumber: string | null;
  grantedQty: number | null;
  vestedQty: number | null;
  unvestedQty: number | null;
}

export interface ParsedAccountSnapshot {
  accountName: string;
  institution: string | null;
  mask: string | null;
  asOfDate: string; // YYYY-MM-DD
  holdings: ParsedHolding[];
}

export interface HoldingsParseResult {
  accounts: ParsedAccountSnapshot[];
  warnings: string[];
}

export interface HoldingsImporter {
  info: ImporterInfo;
  detect(content: string, filename?: string): boolean;
  parse(content: string, filename?: string): HoldingsParseResult;
}

const MONTH_MAP: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

export function isBlankMarker(raw: string | undefined): boolean {
  if (!raw) return true;
  const s = raw.trim();
  return !s || s === '--' || s === '-' || s === '–' || s === '—' || s.toUpperCase() === 'N/A';
}

export function parseOptionalCents(raw: string | undefined): number | null {
  if (isBlankMarker(raw)) return null;
  try {
    return parseAmountToCents(raw!.trim());
  } catch {
    return null;
  }
}

export function parseOptionalFloat(raw: string | undefined): number | null {
  if (isBlankMarker(raw)) return null;
  const cleaned = raw!.trim().replace(/[$,%\s,]/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

/**
 * Parses common brokerage date formats:
 * - 2026/12/13 or 2026-12-13
 * - 20261214 (YYYYMMDD)
 * - Dec-13-2026 or Dec 13, 2026
 * - 31-AUG-2026
 * - 12/13/2026
 */
export function parseFlexibleDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();

  const ymdSlash = /(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(s);
  if (ymdSlash) {
    return `${ymdSlash[1]}-${ymdSlash[2].padStart(2, '0')}-${ymdSlash[3].padStart(2, '0')}`;
  }

  const dMonY = /(\d{1,2})[-/\s]([A-Za-z]{3,9})[-/\s](\d{4})/.exec(s);
  if (dMonY) {
    const mon = MONTH_MAP[dMonY[2].slice(0, 3).toLowerCase()];
    if (mon) {
      return `${dMonY[3]}-${mon}-${dMonY[1].padStart(2, '0')}`;
    }
  }

  const monDY = /([A-Za-z]{3,9})[-/\s]+(\d{1,2}),?[-/\s]+(\d{4})/.exec(s);
  if (monDY) {
    const mon = MONTH_MAP[monDY[1].slice(0, 3).toLowerCase()];
    if (mon) {
      return `${monDY[3]}-${mon}-${monDY[2].padStart(2, '0')}`;
    }
  }

  const ymdCompact = /(?:^|[^0-9])(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:[^0-9]|$)/.exec(s);
  if (ymdCompact) {
    return `${ymdCompact[1]}-${ymdCompact[2]}-${ymdCompact[3]}`;
  }

  const mdy = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  if (mdy) {
    return `${mdy[3]}-${mdy[1].padStart(2, '0')}-${mdy[2].padStart(2, '0')}`;
  }

  return null;
}

export function inferAssetClass(
  symbol: string,
  description: string,
  brokerAssetType?: string,
): AssetClass {
  const sym = symbol.trim().toUpperCase();
  const desc = description.trim().toUpperCase();
  const broker = (brokerAssetType ?? '').trim().toUpperCase();

  if (
    broker.includes('CASH') ||
    broker.includes('MONEY MARKET') ||
    sym === 'CASH' ||
    sym === 'SPAXX' ||
    sym === 'FDRXX' ||
    sym === 'SWVXX' ||
    sym === 'VMFXX' ||
    sym === 'FGZXX' ||
    (sym.length === 5 && sym.endsWith('XX')) ||
    desc.includes('MONEY MARKET') ||
    desc.includes('OBLIGATIONS FUND') ||
    desc.includes('CASH & CASH')
  ) {
    return 'cash';
  }

  if (
    broker.includes('ETF') ||
    broker.includes('CLOSED END') ||
    desc.includes(' ETF') ||
    desc.endsWith('ETF') ||
    desc.includes('SPDR S&P 500') ||
    desc.includes('INVESCO QQQ')
  ) {
    return 'etf';
  }

  if (
    broker.includes('FIXED INCOME') ||
    broker.includes('BOND') ||
    desc.includes('TREASURY') ||
    desc.includes('BOND FUND')
  ) {
    return 'fixed_income';
  }

  if (
    broker.includes('MUTUAL FUND') ||
    desc.includes('TARGET DATE') ||
    desc.includes('RET BLND') ||
    desc.includes('INDEX PL') ||
    desc.includes('CONTRA POOL') ||
    desc.includes('INDEX FUND') ||
    desc.includes('IDX INST') ||
    desc.includes(' K6') ||
    /^[0-9][A-Z0-9]{8}$/.test(sym) || // CUSIP-style CITs in 401k plans
    sym.startsWith('NON40') ||
    (sym.length === 5 && sym.endsWith('X'))
  ) {
    return 'mutual_fund';
  }

  if (broker.includes('CRYPTO') || sym === 'BTC' || sym === 'ETH') {
    return 'crypto';
  }

  if (broker.includes('EQUITY') || broker.includes('STOCK')) {
    return 'equity';
  }

  return 'equity';
}

export function extractAccountMask(text: string): string | null {
  const m = /(?:\.{2,}|x{2,}|-\s*)(\d{3,4})(?=\D|$)/i.exec(text.trim());
  if (m) return m[1];
  const digits = /\b(\d{4,5})$/.exec(text.trim());
  return digits ? digits[1].slice(-4) : null;
}

export function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}
